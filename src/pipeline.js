// 掃描流程：cron → 每家一則 discover 訊息 → 新網址切塊成 fetch 訊息 → 逐塊抓取、判定、寫入 D1。
// 用佇列切塊，是為了讓每次執行都壓在免費方案「50 個外部請求、10 ms CPU」之內。
import SETTINGS from '../config/settings.json' with { type: 'json' };
import { DB } from './db.js';
import { SOURCES } from './sources/index.js';
import { classify, shouldKeep, gate, inWindow, idOf, isZoneArchive } from './core/classify.js';
import { advertisersOf, clientIndex } from './core/advertisers.js';
import { applyOverride, overrideAdvertisers } from './core/overrides.js';
import { recordProbes } from './probes.js';

export const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 台北日期

export async function makeRuntime(env, source) {
  const db = new DB(env.DB);
  const overrides = (await db.getState('settings')) || {};
  const settings = deepMerge(SETTINGS, overrides);
  const warnings = [];
  const rt = {
    env,
    db,
    settings,
    stats: {},
    source,
    warnings,
    warn: (m) => warnings.length < 20 && warnings.push(m),
  };
  // 只在本機開發時把對外請求導到測試用的假網站；正式環境沒有這個變數
  if (env.DEV_FETCH_ORIGIN && env.DEV === '1') {
    rt.rewrite = (u) => {
      const x = new URL(u);
      return `${env.DEV_FETCH_ORIGIN}/${x.hostname}${x.pathname}${x.search}`;
    };
  }
  return rt;
}

export function deepMerge(a, b) {
  if (Array.isArray(a) || Array.isArray(b) || typeof a !== 'object' || typeof b !== 'object' || !a || !b) return b ?? a;
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = deepMerge(a[k], b[k]);
  return out;
}

/** cron：每家送一則 discover */
export async function startScan(env, only) {
  const ids = Object.keys(SETTINGS.sources).filter((s) => SETTINGS.sources[s].enabled && (!only || only.includes(s)));
  await env.QUEUE.sendBatch(ids.map((source) => ({ body: { type: 'discover', source, day: today() } })));
  return ids;
}

export async function handleDiscover(env, { source, day }) {
  const rt = await makeRuntime(env, source);
  const src = SOURCES[source];
  let items = [];
  try {
    items = await src.discover(rt);
  } catch (e) {
    rt.warn(e.blocked ? `被擋（${e.status}），今天停止此來源` : `discover 失敗：${e.message}`);
    if (e.blocked) await rt.db.setState(`blocked:${source}:${day}`, { at: Date.now(), status: e.status });
  }
  const listed = items.length;
  items = items.filter((i) => inWindow(i.date, rt.settings.windowDays));
  const ids = items.map((i) => idOf(i.url));
  const exist = await rt.db.existingIds(ids);
  let fresh = items.filter((i, k) => !exist.has(ids[k]));
  const max = rt.settings.sources[source].dailyMax;
  if (fresh.length > max) {
    rt.warn(`新網址 ${fresh.length} 篇超過每日上限 ${max}，只處理前 ${max} 篇`);
    fresh = fresh.slice(0, max);
  }
  // 已收錄但還沒讀過出資者欄的廣編，排在新網址後面補讀（每日上限 sponsorBackfill）
  const bfMax = rt.settings.sources[source].sponsorBackfill || 0;
  if (bfMax) {
    const since = new Date(Date.now() - rt.settings.windowDays * 86400e3).toISOString();
    const back = (await rt.db.sponsorBackfill(source, since, bfMax)).filter((i) => !fresh.some((f) => f.url === i.url));
    fresh = fresh.concat(back);
    rt.stats.backfill = back.length;
  }
  const size = src.chunkSize || rt.settings.chunkSize;
  const msgs = [];
  // 走 Browser Run 的來源要錯開送出：免費方案每 20 秒才能開一個新瀏覽器
  const gap = src.useFetchAll?.(rt) ? src.chunkDelaySeconds || 0 : 0;
  for (let i = 0; i < fresh.length; i += size) {
    const m = { body: { type: 'fetch', source, day, items: fresh.slice(i, i + size) } };
    if (gap) m.delaySeconds = gap * (msgs.length + 1);
    msgs.push(m);
  }
  for (let i = 0; i < msgs.length; i += 100) await env.QUEUE.sendBatch(msgs.slice(i, i + 100));
  Object.assign(rt.stats, { listed, fresh: fresh.length, chunks: msgs.length });
  await rt.db.logRun(day, source, 'discover', rt.stats, rt.warnings);
  return rt.stats;
}

export async function handleFetch(env, { source, day, items, attempt = 0, pageRetry = 0 }) {
  const rt = await makeRuntime(env, source);
  if (await rt.db.getState(`blocked:${source}:${day}`)) {
    await rt.db.logRun(day, source, 'fetch', { skipped: items.length, reason: 'blocked-today' }, []);
    return;
  }
  rt.ctx = await rt.db.loadContext();
  const src = SOURCES[source];
  if (src.fetchAll && src.useFetchAll?.(rt)) return fetchAllChunk(env, rt, src, { source, day, items, attempt, pageRetry });
  const rows = [];
  const pendingBlocked = [];
  const outcomes = []; // 編號探測的結果：找到或落空（例外、被擋不算，隔天再排）
  let blocked = false;
  for (const item of items) {
    if (blocked) {
      pendingBlocked.push(item);
      continue;
    }
    let art = null;
    try {
      art = item.prefetched ? {} : await src.fetch(rt, item);
    } catch (e) {
      if (e.blocked) {
        blocked = true;
        rt.warn(`被擋（${e.status}）：${item.url}`);
        pendingBlocked.push(item);
        continue;
      }
      rt.stats.errors = (rt.stats.errors || 0) + 1;
      rt.warn(`${item.url}：${e.message}`);
      continue;
    }
    if (art?.robots) {
      rt.stats.robots = (rt.stats.robots || 0) + 1;
      continue;
    }
    if (item.pid) outcomes.push({ pid: item.pid, found: Boolean(art) });
    if (!art) {
      rt.stats.miss = (rt.stats.miss || 0) + 1;
      continue;
    }
    const row = build(rt, item, art);
    if (row) rows.push(row);
  }
  if (blocked) {
    // 被擋：不重試；有替代管道（Browser Run）才補，否則今天停止這家
    let rescued = [];
    if (src.fetchBlocked) {
      try {
        rescued = await src.fetchBlocked(rt, pendingBlocked);
      } catch (e) {
        rt.warn(`替代管道失敗：${e.message}`);
      }
    }
    for (const { item, art } of rescued) {
      if (item?.pid) outcomes.push({ pid: item.pid, found: Boolean(art?.title) });
      const row = build(rt, item, art);
      if (row) rows.push(row);
    }
    rt.stats.rescued = rescued.length;
    if (!rescued.length) await rt.db.setState(`blocked:${source}:${day}`, { at: Date.now() });
  }
  await save(rt, rows);
  await recordProbes(rt, source, outcomes);
  Object.assign(rt.stats, { items: items.length, stored: rows.length, kept: rows.filter((r) => r.kept).length });
  await rt.db.logRun(day, source, 'fetch', rt.stats, rt.warnings);
}

export function build(rt, item, art) {
  const merged = { ...item, ...Object.fromEntries(Object.entries(art).filter(([, v]) => v !== '' && v != null)) };
  merged.source = item.source;
  if (item.source === 'bw') merged.zone = false; // 商周 /indep/ 不一定是廣編，只信 gtm_isAD
  if (gate(merged)) return null;
  // 回補的文章放寬到回補天數（加 3 天緩衝），其餘照收錄期間
  const days = item.backfill ? (rt.settings.backfill?.days || 90) + 3 : rt.settings.windowDays;
  if (!inWindow(merged.date, days)) return null;
  return judge(rt, { ...merged, id: idOf(merged.url) });
}

/** 判定＋收錄＋廣告主歸戶；抓取與重判共用。人工更正優先於規則 */
export function judge(rt, item) {
  const ov = rt.ctx.overrides?.get(item.id);
  const c = applyOverride(classify(item, rt.ctx), ov);
  const out = { ...item, ...c, manual: !!c.manual, kept: shouldKeep(c, rt.settings) };
  rt.idx ||= clientIndex(rt.ctx.clients);
  out.advertisers = overrideAdvertisers(out, ov, rt.idx, rt.ctx) || advertisersOf(out, rt.ctx, rt.idx);
  // 品牌專輯歷年存檔不算統計期間的廣編（人工更正過的照人工）
  out.archive = !ov && isZoneArchive(out, rt.settings?.sources?.[out.source]?.campaignBaseline);
  if (out.archive) out.advertisers = [];
  return out;
}

/**
 * 寫回前再讀一次這批文章的人工更正：判定是拿這次執行開頭讀到的快照算的，
 * 若中間有人剛更正或取消，以最新的為準重判，避免舊快照蓋掉。
 */
export async function save(rt, rows) {
  if (!rows.length) return;
  const fresh = await rt.db.overridesFor(rows.map((r) => r.id));
  const map = (rt.ctx.overrides ||= new Map());
  const out = rows.map((r) => {
    const now = fresh.get(r.id);
    const was = map.get(r.id);
    if ((now?.at || '') === (was?.at || '')) return r;
    if (now) map.set(r.id, now);
    else map.delete(r.id);
    return judge(rt, r);
  });
  await rt.db.upsertMany(out);
  return out;
}

/** 作者歸類後重判他的既有文章 */
export async function reclassifyAuthor(env, name) {
  const rt = await makeRuntime(env);
  rt.ctx = await rt.db.loadContext();
  const rows = await rt.db.articlesByAuthor(name);
  await save(rt, rows.map((r) => judge(rt, r)));
  return rows.length;
}

/** 指定文章重判（人工更正後立即生效） */
export async function reclassifyIds(env, ids) {
  const rt = await makeRuntime(env);
  rt.ctx = await rt.db.loadContext();
  const rows = (await Promise.all(ids.map((id) => rt.db.articleById(id)))).filter(Boolean);
  await save(rt, rows.map((r) => judge(rt, r)));
  return rows.length;
}

// ---------- 全庫重判：改了客戶名單或判定規則後，用佇列分批重判所有文章 ----------
// 每批 25 篇，壓在免費方案每次 10 ms CPU 以內；一批做完再排下一批。
const RECLASSIFY_BATCH = 25;
export async function startReclassify(env, reason) {
  const db = new DB(env.DB);
  const st = await db.getState('reclassify');
  if (st?.status === 'running' && Date.now() - Date.parse(st.updatedAt) < 15 * 60e3) return { already: true, ...st };
  const total = await db.countArticles();
  const s = { status: 'running', reason, total, done: 0, changed: 0, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  await db.setState('reclassify', s);
  await env.QUEUE.send({ type: 'reclassify', after: '' });
  return s;
}

const PAGE_RETRY_MAX = 1;

// 整塊交給來源自己抓（例如一個 Browser Run 工作階段讀完整塊），省下每次開瀏覽器的額度
export async function fetchAllChunk(env, rt, src, { source, day, items, attempt, pageRetry = 0 }) {
  // 重試產生的紀錄不算一個新批次（健康檢查比對批次數時排除）
  if (attempt || pageRetry) rt.stats.retry = 1;
  let results = [];
  try {
    results = await src.fetchAll(rt, items);
  } catch (e) {
    if (e.rateLimited && attempt < 5) {
      // 加上隨機秒數，避免多塊同時重試又撞在一起
      const delay = 30 * (attempt + 1) + Math.floor(Math.random() * 30);
      rt.warn(`Browser Run 開新瀏覽器太頻繁，${delay} 秒後重試這一塊`);
      await env.QUEUE.send({ type: 'fetch', source, day, items, attempt: attempt + 1, pageRetry }, { delaySeconds: delay });
    } else {
      rt.warn(e.quota ? 'Browser Run 今日額度已用完，明天再補' : `抓取失敗：${e.message}`);
      rt.stats.errors = (rt.stats.errors || 0) + 1;
    }
    Object.assign(rt.stats, { items: items.length, stored: 0, kept: 0 });
    await rt.db.logRun(day, source, 'fetch', rt.stats, rt.warnings);
    return;
  }
  const rows = [];
  const failed = [];
  let blocked = false;
  const outcomes = [];
  for (const r of results) {
    if (r.blocked) {
      rt.warn(`被擋（${r.status}）：${r.item.url}，今天停止此來源`);
      await rt.db.setState(`blocked:${source}:${day}`, { at: Date.now(), status: r.status });
      blocked = true;
      break;
    }
    // 單頁逾時或出錯：不算落空（不記探測結果），同塊其他頁照常寫入，這幾頁另外重試
    if (r.error) {
      failed.push(r.item);
      rt.warn(`${r.item.url}：${r.error}`);
      continue;
    }
    if (r.item?.pid) outcomes.push({ pid: r.item.pid, found: Boolean(r.art) });
    if (!r.art) {
      rt.stats.miss = (rt.stats.miss || 0) + 1;
      continue;
    }
    const row = build(rt, r.item, r.art);
    if (row) rows.push(row);
  }
  await save(rt, rows);
  if (failed.length) {
    // 失敗頁重排一次（另開一個瀏覽器，間隔照開窗限制錯開）；再失敗就留在執行紀錄，不反覆請求
    if (!blocked && pageRetry < PAGE_RETRY_MAX) {
      await env.QUEUE.send({ type: 'fetch', source, day, items: failed, attempt: 0, pageRetry: pageRetry + 1 }, { delaySeconds: 60 + Math.floor(Math.random() * 60) });
      rt.stats.requeued = failed.length;
    } else {
      rt.stats.errors = (rt.stats.errors || 0) + failed.length;
      rt.stats.failedUrls = failed.map((i) => i.url).slice(0, 15);
    }
  }
  await recordProbes(rt, source, outcomes);
  Object.assign(rt.stats, { items: items.length, stored: rows.length, kept: rows.filter((r) => r.kept).length });
  await rt.db.logRun(day, source, 'fetch', rt.stats, rt.warnings);
}

export async function handleReclassify(env, { after }) {
  const rt = await makeRuntime(env);
  rt.ctx = await rt.db.loadContext();
  const rows = await rt.db.articlesAfter(after || '', RECLASSIFY_BATCH);
  const out = await save(rt, rows.map((r) => judge(rt, r))) || [];
  const changed = out.filter((r, i) => r.verdict !== rows[i].verdict || r.kept !== rows[i].kept).length;
  const st = (await rt.db.getState('reclassify')) || {};
  const done = rows.length < RECLASSIFY_BATCH;
  await rt.db.setState('reclassify', { ...st, done: (st.done || 0) + rows.length, changed: (st.changed || 0) + changed, status: done ? 'done' : 'running', updatedAt: new Date().toISOString() });
  if (!done) await env.QUEUE.send({ type: 'reclassify', after: rows[rows.length - 1].id });
  else {
    // 全庫重判會替每篇補上全文索引，做完即可搜尋
    await rt.db.setState('search:ready', { at: new Date().toISOString() });
    await rt.db.logRun(today(), '*', 'reclassify', { total: (st.done || 0) + rows.length, changed: (st.changed || 0) + changed, reason: st.reason }, []);
  }
}

// ---------- dead-letter queue：重試後仍失敗的佇列訊息 ----------
// 常見原因是被平台以 CPU、外部請求數上限中斷（免費方案每次 10 ms CPU、50 個請求），或程式例外。
// 只留底，不自動重跑：同一批網址不反覆請求。保留原訊息（最多 30 則）供日後人工重送。
export const DLQ = 'media-watch-dlq';
const TYPE_LABEL = { discover: '找新網址', fetch: '抓取判定', reclassify: '全庫重判', 'radar-discover': '產業雷達找新文章', 'radar-fetch': '產業雷達抓取', 'radar-ai': '產業雷達 AI 摘要' };

/** 一則失敗訊息轉成執行紀錄的一列。純函式，方便測試 */
export function deadLetterRun(body = {}, { attempts = 0, id = '' } = {}) {
  const type = String(body.type || '未知');
  const radar = type.startsWith('radar-');
  const source = radar ? (body.sourceId ? `radar:${body.sourceId}` : 'radar:ai') : body.source || '*';
  const items = Array.isArray(body.items) ? body.items : [];
  const stats = { type, attempts, failed: items.length || 1 };
  if (items.length) stats.failedUrls = items.map((i) => i?.url).filter(Boolean).slice(0, 15);
  if (body.after !== undefined) stats.after = String(body.after).slice(0, 40);
  const what = items.length ? `${items.length} 篇` : '1 則工作';
  return {
    day: /^\d{4}-\d{2}-\d{2}$/.test(body.day || '') ? body.day : today(),
    source,
    stage: 'dlq',
    stats,
    warnings: [`${TYPE_LABEL[type] || type}重試 ${attempts} 次仍失敗（${what}），可能是超過平台 CPU 或請求上限${id ? `｜訊息 ${String(id).slice(0, 36)}` : ''}`],
  };
}

export async function recordDeadLetters(env, messages) {
  const db = new DB(env.DB);
  const kept = (await db.getState('dlq:messages')) || [];
  for (const m of messages) {
    const r = deadLetterRun(m.body, { attempts: m.attempts, id: m.id });
    await db.logRun(r.day, r.source, r.stage, r.stats, r.warnings);
    kept.unshift({ at: new Date().toISOString(), id: m.id, body: m.body });
    console.error('dead-letter', r.source, r.stats.type, r.warnings[0]);
  }
  await db.setState('dlq:messages', kept.slice(0, 30));
}
