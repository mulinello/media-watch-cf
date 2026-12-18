// 產業雷達流程：cron → 每個來源一則 radar-discover → 新網址切塊成 radar-fetch → 讀文章頁、規則判定、AI 摘要、寫入 D1。
// 與競媒掃描共用同一條佇列與 politeFetch（白名單、robots.txt、同站間隔、被擋即停），每塊壓在免費方案 50 個外部請求內。
import RADAR from '../../config/radar.json' with { type: 'json' };
import { DB } from '../db.js';
import { RadarDB } from './db.js';
import { politeFetch } from '../net/http.js';
import { idOf } from '../core/classify.js';
import { deepMerge, today } from '../pipeline.js';
import { parseFeed, parseList, parseDetail, canonical, BAD_DATE } from './parse.js';
import { matchClients, industryOf, typeOf, importanceOf, relevant, verdictOf } from './match.js';
import { summarize, fallbackSummary } from './ai.js';

const FETCH_MAX_TRIES = 3;
// 下次蒐集可以再抓的狀態：retry（抓取暫時失敗）、recheck（日期不合理，之後重查）
const RETRYABLE = ['retry', 'recheck'];
/** 文章頁只抓來源自己的網域（config 可用 articleHosts 補列），列表裡指到別站的連結一律略過 */
export const articleHosts = (src) => [...new Set([new URL(src.url).hostname, ...(src.articleHosts || [])].map((h) => h.toLowerCase()))];
const onArticleHost = (src, url) => {
  try {
    return articleHosts(src).includes(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
};

/** 設定：config/radar.json，D1 state「radar:settings」可覆寫（陣列整個取代） */
export async function radarConfig(db) {
  const o = (await db.getState('radar:settings')) || {};
  return deepMerge(RADAR, o);
}

async function runtime(env, sourceId) {
  const db = new DB(env.DB);
  const cfg = await radarConfig(db);
  // 全域白名單＝所有來源的列表網域與 articleHosts；每次請求另用 hosts 限定在該來源自己的網域
  const hosts = [...new Set(cfg.sources.flatMap((s) => articleHosts(s)))];
  const warnings = [];
  const rt = {
    env,
    db,
    rdb: new RadarDB(env.DB),
    cfg,
    source: sourceId,
    // politeFetch 讀的設定：白名單只放雷達來源的網域，UA 如實表明身分
    settings: { allowedHosts: hosts, userAgent: cfg.userAgent, minIntervalMs: cfg.minIntervalMs, timeoutMs: cfg.timeoutMs, maxBytes: cfg.maxBytes },
    stats: {},
    warnings,
    warn: (m) => warnings.length < 20 && warnings.push(m),
  };
  if (env.DEV_FETCH_ORIGIN && env.DEV === '1') {
    rt.rewrite = (u) => {
      const x = new URL(u);
      return `${env.DEV_FETCH_ORIGIN}/${x.hostname}${x.pathname}${x.search}`;
    };
  }
  return rt;
}

const inWindow = (date, days, now = Date.now()) => !date || now - Date.parse(`${date}T00:00:00+08:00`) <= days * 86400e3;

/** cron：每個啟用的來源送一則 discover，並清掉過期資料 */
export async function startRadar(env, only) {
  const db = new DB(env.DB);
  const cfg = await radarConfig(db);
  const ids = cfg.sources.filter((s) => s.enabled && (!only || only.includes(s.id))).map((s) => s.id);
  const day = today();
  if (ids.length) await env.QUEUE.sendBatch(ids.map((sourceId) => ({ body: { type: 'radar-discover', sourceId, day } })));
  // 補摘要：一小時後再跑，讓當天新文章先用額度；之前失敗、略過或額度用完的在剩餘額度內補做
  if (cfg.ai.enabled && env.AI) await env.QUEUE.send({ type: 'radar-ai', day }, { delaySeconds: 3600 });
  const purged = await new RadarDB(env.DB).purge(cfg.retentionDays);
  await db.setState('radar:lastStart', { at: new Date().toISOString(), sources: ids, purged });
  return ids;
}

export async function handleRadar(env, body) {
  if (body.type === 'radar-discover') return discover(env, body);
  if (body.type === 'radar-fetch') return fetchChunk(env, body);
  if (body.type === 'radar-ai') return backfillAi(env, body);
}

async function discover(env, { sourceId, day }) {
  const rt = await runtime(env, sourceId);
  const src = rt.cfg.sources.find((s) => s.id === sourceId);
  if (!src) return;
  let items = [];
  try {
    const r = await politeFetch(rt, src.url, { hosts: articleHosts(src), accept: src.format === 'rss' ? 'application/rss+xml,application/xml;q=0.9,*/*;q=0.5' : undefined });
    if (r.robots) rt.warn('robots.txt 不允許，略過');
    else if (r.status !== 200) rt.warn(`列表頁 HTTP ${r.status}`);
    else items = src.format === 'rss' ? parseFeed(r.text).map((i) => ({ ...i, url: canonical(i.url, src.keepParams) })) : parseList(r.text, src.url, src.itemPattern, src.keepParams);
  } catch (e) {
    rt.warn(e.blocked ? `被擋（${e.status}），今天停止此來源` : `列表失敗：${e.message}`);
    if (e.blocked) await rt.db.setState(`radar:blocked:${sourceId}:${day}`, { at: Date.now(), status: e.status });
  }
  const listed = items.length;
  items = items.filter((i) => inWindow(i.date, rt.cfg.windowDays) && onArticleHost(src, i.url));
  // RSS 有標題與摘要，先過濾不相關的，省下讀文章頁的請求
  if (src.format === 'rss') items = items.filter((i) => relevant(`${i.title} ${i.summary || ''}`, src, rt.cfg));
  // 同一列表重複出現的網址只留一則
  const seen = new Set();
  items = items.filter((i) => !seen.has(idOf(i.url)) && seen.add(idOf(i.url)));
  const ids = items.map((i) => idOf(i.url));
  // 已收錄（含終止狀態）的不再抓；上次暫時失敗（retry）且未滿 3 次的再排一次。次數以資料庫為準，不放進訊息
  const exist = await rt.rdb.fetchState(ids);
  let fresh = items.filter((_, k) => {
    const known = exist.get(ids[k]);
    return !known || (RETRYABLE.includes(known.fetch_status) && known.fetch_tries < FETCH_MAX_TRIES);
  });
  if (fresh.length > rt.cfg.perSourceMax) {
    rt.warn(`新網址 ${fresh.length} 篇，只處理最新 ${rt.cfg.perSourceMax} 篇`);
    fresh = fresh.slice(0, rt.cfg.perSourceMax);
  }
  const msgs = [];
  for (let i = 0; i < fresh.length; i += rt.cfg.chunkSize) msgs.push({ body: { type: 'radar-fetch', sourceId, day, items: fresh.slice(i, i + rt.cfg.chunkSize) } });
  if (msgs.length) await env.QUEUE.sendBatch(msgs);
  Object.assign(rt.stats, { listed, fresh: fresh.length, chunks: msgs.length });
  await rt.db.logRun(day, `radar:${sourceId}`, 'discover', rt.stats, rt.warnings);
  return rt.stats;
}

async function fetchChunk(env, { sourceId, day, items }) {
  const rt = await runtime(env, sourceId);
  const src = rt.cfg.sources.find((s) => s.id === sourceId);
  if (!src) return;
  if (await rt.db.getState(`radar:blocked:${sourceId}:${day}`)) {
    await rt.db.logRun(day, `radar:${sourceId}`, 'fetch', { skipped: items.length, reason: 'blocked-today' }, []);
    return;
  }
  // 佇列重試時整塊重送：已寫入且不需重抓的跳過，不重抓、不重扣 AI 額度
  const done = await rt.rdb.fetchState(items.map((i) => idOf(i.url)));
  const seen = new Set();
  let stored = 0;
  let summarized = 0;
  for (const item of items) {
    const id = idOf(item.url);
    if (seen.has(id)) continue;
    seen.add(id);
    const prev = done.get(id);
    // 次數從資料庫讀；終止狀態或 retry 已達上限的直接跳過
    if (prev && (!RETRYABLE.includes(prev.fetch_status) || prev.fetch_tries >= FETCH_MAX_TRIES)) {
      rt.stats.dup = (rt.stats.dup || 0) + 1;
      continue;
    }
    if (!onArticleHost(src, item.url)) continue;
    let d = { title: '', date: null, text: '', description: '' };
    let fetchStatus = 'ok';
    let stop = false;
    try {
      const r = await politeFetch(rt, item.url, { hosts: articleHosts(src) });
      if (r.robots) {
        rt.stats.robots = (rt.stats.robots || 0) + 1;
        // 網站明確禁止：只留列表標題，之後不再抓；暫時取不到 robots.txt：下次再試
        fetchStatus = r.robotsUnknown ? 'retry' : 'robots';
      } else if (r.status === 200) d = parseDetail(r.text, rt.cfg.ai.maxInputChars);
      else {
        // 5xx 下次再試；4xx 視為永久失敗，只留列表標題
        fetchStatus = r.status >= 500 ? 'retry' : 'failed';
        rt.warn(`HTTP ${r.status}：${item.url}`);
      }
    } catch (e) {
      if (e.blocked) {
        rt.warn(`被擋（${e.status}），今天停止此來源`);
        await rt.db.setState(`radar:blocked:${sourceId}:${day}`, { at: Date.now(), status: e.status });
        fetchStatus = 'blocked'; // 這一則記成終止狀態，不會隔天重新發現；同塊其餘的明天再排
        stop = true;
      } else {
        fetchStatus = /白名單|https|轉址|443|帳密/.test(e.message) ? 'failed' : 'retry';
        rt.warn(`${item.url}：${e.message}`);
      }
    }
    const tries = (prev?.fetch_tries || 0) + (fetchStatus === 'ok' ? 0 : 1);
    if (fetchStatus === 'retry' && tries >= FETCH_MAX_TRIES) fetchStatus = 'failed';
    // AI 呼叫前先把這一列（含 ai_tries + 1）寫入，萬一中途中斷，重送時不會再呼叫一次
    rt.skipReason = '';
    const row = await buildItem(rt, src, item, d, fetchStatus, { aiTries: prev?.ai_tries || 0, beforeAi: (r) => rt.rdb.upsert([{ ...r, fetch_tries: tries }]) });
    // 沒收的留標記（畫面不顯示）：無關、太舊永久略過；日期不合理（含遠未來）標 recheck，之後重查，最多 3 次
    let out = row;
    let outTries = tries;
    if (!row) {
      const recheck = rt.skipReason === 'baddate' && (prev?.fetch_tries || 0) + 1 < FETCH_MAX_TRIES;
      out = tombstone(src, item, id, recheck ? 'recheck' : 'skip', rt.skipReason || 'irrelevant');
      outTries = (prev?.fetch_tries || 0) + 1;
    }
    out.fetch_tries = outTries;
    // 逐則寫入：中途失敗重送時，已完成的不會重做
    await rt.rdb.upsert([out]);
    if (row) stored += 1;
    if (row?.ai_status === 'done') summarized += 1;
    if (stop) break;
  }
  Object.assign(rt.stats, { items: items.length, stored, summarized });
  await rt.db.logRun(day, `radar:${sourceId}`, 'fetch', rt.stats, rt.warnings);
}

const tombstone = (src, item, id, status, reason) => ({
  id,
  source_id: src.id,
  source_name: src.name,
  source_kind: src.kind,
  url: item.url,
  title: (item.title || item.url).slice(0, 200),
  date: null,
  type: '官方消息',
  verdict: '待確認',
  importance: '一般',
  clients: [],
  questions: [],
  ai_status: 'skipped',
  fetch_status: status,
  note: reason, // irrelevant／old／baddate
});

/** 規則判定＋摘要，回傳要寫入的一列；與來源無關則回 null */
export async function buildItem(rt, src, item, d, fetchStatus = 'ok', { aiTries = 0, beforeAi } = {}) {
  const cfg = rt.cfg;
  const title = (d.title && d.title.length >= 6 ? d.title : item.title || d.title || '').trim();
  if (!title) return null;
  const text = `${title} ${d.description || ''} ${d.text || item.summary || ''}`;
  if (!relevant(text, src, cfg)) {
    rt.stats.irrelevant = (rt.stats.irrelevant || 0) + 1;
    rt.skipReason = 'irrelevant';
    return null;
  }
  const date = item.date || d.date || null;
  if (date === BAD_DATE) {
    rt.stats.badDate = (rt.stats.badDate || 0) + 1;
    rt.skipReason = 'baddate';
    return null;
  }
  if (!inWindow(date, cfg.windowDays)) {
    rt.stats.old = (rt.stats.old || 0) + 1;
    rt.skipReason = 'old';
    return null;
  }
  const clients = [...new Set([...(src.clients || []), ...matchClients(`${title} ${d.text || ''}`, cfg.clients)])];
  const row = {
    id: idOf(item.url),
    source_id: src.id,
    source_name: src.name,
    source_kind: src.kind,
    url: item.url,
    title,
    date,
    industry: industryOf(text, cfg, { sourceIndustry: src.industry, clientNames: clients }),
    type: typeOf(src, text, cfg),
    // 沒讀到文章頁只有列表標題，不能標已確認
    verdict: fetchStatus === 'ok' ? verdictOf(src) : '待確認',
    fetch_status: fetchStatus,
    // 標題直接點名客戶，或有法說、營收、政策、MOU 等字樣才列為「高」
    importance: importanceOf(title, matchClients(title, cfg.clients), cfg),
    clients,
    excerpt: d.text || item.summary || '',
    description: d.description || item.summary || '',
  };
  const kindLabel = { official: '官方新聞', gov: '政府新聞稿', news: '媒體報導' }[src.kind] || '公開資料';
  const baseEvidence = `原始來源為${src.name}${kindLabel}${date ? `，發布於 ${date}` : ''}。`;
  let s = null;
  row.ai_tries = aiTries;
  // 只有讀到文章頁（ok）且還沒試滿次數的才送 AI；列表摘要或抓取失敗的不送
  const aiOk = cfg.ai.enabled && rt.env.AI && fetchStatus === 'ok' && aiTries < (cfg.ai.maxTries || 2) && row.excerpt.length >= 40;
  if (aiOk && (await takeAiQuota(rt, row))) {
    row.ai_tries = aiTries + 1;
    row.ai_status = 'pending';
    if (beforeAi) await beforeAi({ ...row, topic: '', facts: '', evidence: '', inference: '', angle: '', questions: [], event_date: null, description: undefined });
    try {
      const r = await summarize(rt.env, row, cfg.ai);
      s = r.result;
      row.ai_status = 'done';
      row.ai_model = r.model;
    } catch (e) {
      rt.warn(`摘要失敗：${e.message}`);
      row.ai_status = 'failed';
    }
  } else row.ai_status = cfg.ai.enabled && rt.env.AI && fetchStatus === 'ok' ? 'skipped' : 'pending';
  s ||= fallbackSummary(row);
  Object.assign(row, {
    topic: s.topic,
    facts: s.facts,
    evidence: s.evidence ? `${baseEvidence}${s.evidence}` : baseEvidence,
    inference: s.inference,
    angle: s.angle,
    questions: s.questions,
    event_date: s.event_date || null,
  });
  if (row.ai_status === 'done') row.excerpt = ''; // 摘要完成就不留內文，省空間也不累積他站全文
  delete row.description;
  return row;
}

/** 每日 AI 則數上限；用到七成後只摘要有客戶或重要性高的 */
async function takeAiQuota(rt, row) {
  const key = `radar:ai:${today()}`;
  const st = (await rt.db.getState(key)) || { n: 0 };
  const max = rt.cfg.ai.dailyMax;
  if (st.n >= max) return false;
  if (st.n >= max * 0.7 && !row.clients.length && row.importance !== '高') return false;
  st.n += 1;
  await rt.db.setState(key, st);
  return true;
}

/**
 * 補摘要：之前失敗、略過或額度用完、還留著原文節錄的，在當日剩餘額度內補做；每則最多試 ai.maxTries 次。
 * 每則一個 AI 呼叫，每次最多 backfillPerRun 則，還有剩且額度夠就再排一則接著做。
 */
export async function backfillAi(env, { day, round = 0 }) {
  const rt = await runtime(env, 'ai');
  const cfg = rt.cfg;
  if (!cfg.ai.enabled || !env.AI) return;
  const todo = await rt.rdb.needsAi(cfg.ai.backfillPerRun, cfg.ai.maxTries, cfg.windowDays);
  let done = 0;
  let quotaOut = false;
  for (const it of todo) {
    if (!(await takeAiQuota(rt, it))) {
      quotaOut = true;
      break;
    }
    const kindLabel = { official: '官方新聞', gov: '政府新聞稿', news: '媒體報導' }[it.source_kind] || '公開資料';
    const baseEvidence = `原始來源為${it.source_name}${kindLabel}${it.date ? `，發布於 ${it.date}` : ''}。`;
    await rt.rdb.bumpAiTries(it.id); // 呼叫前先記次數
    try {
      const r = await summarize(env, it, cfg.ai);
      const s = r.result;
      await rt.rdb.setAi(it.id, {
        ai_status: 'done',
        ai_model: r.model,
        topic: s.topic,
        facts: s.facts,
        evidence: s.evidence ? `${baseEvidence}${s.evidence}` : baseEvidence,
        inference: s.inference,
        angle: s.angle,
        questions: s.questions,
        event_date: s.event_date || null,
      });
      done += 1;
    } catch (e) {
      rt.warn(`補摘要失敗：${e.message}`);
      await rt.rdb.setAi(it.id, { ai_status: 'failed' });
    }
  }
  Object.assign(rt.stats, { candidates: todo.length, summarized: done, quotaOut });
  await rt.db.logRun(day, 'radar:ai', 'backfill', rt.stats, rt.warnings);
  if (!quotaOut && todo.length === cfg.ai.backfillPerRun && round < 10) await env.QUEUE.send({ type: 'radar-ai', day, round: round + 1 });
}
