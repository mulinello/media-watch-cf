// 產業雷達流程：cron → 每個來源一則 radar-discover → 新網址切塊成 radar-fetch → 讀文章頁、規則判定、AI 摘要、寫入 D1。
// 與競媒掃描共用同一條佇列與 politeFetch（白名單、robots.txt、同站間隔、被擋即停），每塊壓在免費方案 50 個外部請求內。
import RADAR from '../../config/radar.json' with { type: 'json' };
import { DB } from '../db.js';
import { RadarDB } from './db.js';
import { politeFetch } from '../net/http.js';
import { idOf } from '../core/classify.js';
import { deepMerge, today } from '../pipeline.js';
import { parseFeed, parseList, parseDetail, canonical } from './parse.js';
import { matchClients, industryOf, typeOf, importanceOf, relevant, verdictOf } from './match.js';
import { summarize, fallbackSummary } from './ai.js';

/** 設定：config/radar.json，D1 state「radar:settings」可覆寫（陣列整個取代） */
export async function radarConfig(db) {
  const o = (await db.getState('radar:settings')) || {};
  return deepMerge(RADAR, o);
}

async function runtime(env, sourceId) {
  const db = new DB(env.DB);
  const cfg = await radarConfig(db);
  const hosts = [...new Set(cfg.sources.map((s) => new URL(s.url).hostname))];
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
  const purged = await new RadarDB(env.DB).purge(cfg.retentionDays);
  await db.setState('radar:lastStart', { at: new Date().toISOString(), sources: ids, purged });
  return ids;
}

export async function handleRadar(env, body) {
  if (body.type === 'radar-discover') return discover(env, body);
  if (body.type === 'radar-fetch') return fetchChunk(env, body);
}

async function discover(env, { sourceId, day }) {
  const rt = await runtime(env, sourceId);
  const src = rt.cfg.sources.find((s) => s.id === sourceId);
  if (!src) return;
  let items = [];
  try {
    const r = await politeFetch(rt, src.url, { accept: src.format === 'rss' ? 'application/rss+xml,application/xml;q=0.9,*/*;q=0.5' : undefined });
    if (r.robots) rt.warn('robots.txt 不允許，略過');
    else if (r.status !== 200) rt.warn(`列表頁 HTTP ${r.status}`);
    else items = src.format === 'rss' ? parseFeed(r.text).map((i) => ({ ...i, url: canonical(i.url, src.keepParams) })) : parseList(r.text, src.url, src.itemPattern, src.keepParams);
  } catch (e) {
    rt.warn(e.blocked ? `被擋（${e.status}），今天停止此來源` : `列表失敗：${e.message}`);
    if (e.blocked) await rt.db.setState(`radar:blocked:${sourceId}:${day}`, { at: Date.now(), status: e.status });
  }
  const listed = items.length;
  items = items.filter((i) => inWindow(i.date, rt.cfg.windowDays));
  // RSS 有標題與摘要，先過濾不相關的，省下讀文章頁的請求
  if (src.format === 'rss') items = items.filter((i) => relevant(`${i.title} ${i.summary || ''}`, src, rt.cfg));
  const ids = items.map((i) => idOf(i.url));
  const exist = await rt.rdb.existingIds(ids);
  let fresh = items.filter((_, k) => !exist.has(ids[k]));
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
  const rows = [];
  for (const item of items) {
    let d = { title: '', date: null, text: '', description: '' };
    try {
      const r = await politeFetch(rt, item.url);
      if (r.robots) {
        rt.stats.robots = (rt.stats.robots || 0) + 1;
        continue;
      }
      if (r.status === 200) d = parseDetail(r.text, rt.cfg.ai.maxInputChars);
      else rt.warn(`HTTP ${r.status}：${item.url}`);
    } catch (e) {
      if (e.blocked) {
        rt.warn(`被擋（${e.status}），今天停止此來源`);
        await rt.db.setState(`radar:blocked:${sourceId}:${day}`, { at: Date.now(), status: e.status });
        break;
      }
      rt.warn(`${item.url}：${e.message}`);
    }
    const row = await buildItem(rt, src, item, d);
    if (row) rows.push(row);
  }
  await rt.rdb.upsert(rows);
  Object.assign(rt.stats, { items: items.length, stored: rows.length, summarized: rows.filter((r) => r.ai_status === 'done').length });
  await rt.db.logRun(day, `radar:${sourceId}`, 'fetch', rt.stats, rt.warnings);
}

/** 規則判定＋摘要，回傳要寫入的一列；與來源無關則回 null */
export async function buildItem(rt, src, item, d) {
  const cfg = rt.cfg;
  const title = (d.title && d.title.length >= 6 ? d.title : item.title || d.title || '').trim();
  if (!title) return null;
  const text = `${title} ${d.description || ''} ${d.text || item.summary || ''}`;
  if (!relevant(text, src, cfg)) {
    rt.stats.irrelevant = (rt.stats.irrelevant || 0) + 1;
    return null;
  }
  const date = item.date || d.date || null;
  if (!inWindow(date, cfg.windowDays)) {
    rt.stats.old = (rt.stats.old || 0) + 1;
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
    verdict: verdictOf(src),
    // 標題直接點名客戶，或有法說、營收、政策、MOU 等字樣才列為「高」
    importance: importanceOf(title, matchClients(title, cfg.clients), cfg),
    clients,
    excerpt: d.text || item.summary || '',
    description: d.description || item.summary || '',
  };
  const kindLabel = { official: '官方新聞', gov: '政府新聞稿', news: '媒體報導' }[src.kind] || '公開資料';
  const baseEvidence = `原始來源為${src.name}${kindLabel}${date ? `，發布於 ${date}` : ''}。`;
  let s = null;
  if (cfg.ai.enabled && rt.env.AI && row.excerpt.length >= 40 && (await takeAiQuota(rt, row))) {
    try {
      const r = await summarize(rt.env, row, cfg.ai);
      s = r.result;
      row.ai_status = 'done';
      row.ai_model = r.model;
    } catch (e) {
      rt.warn(`摘要失敗：${e.message}`);
      row.ai_status = 'failed';
    }
  } else row.ai_status = cfg.ai.enabled && rt.env.AI ? 'skipped' : 'pending';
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
