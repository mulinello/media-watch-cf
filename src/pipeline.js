// 掃描流程：cron → 每家一則 discover 訊息 → 新網址切塊成 fetch 訊息 → 逐塊抓取、判定、寫入 D1。
// 用佇列切塊，是為了讓每次執行都壓在免費方案「50 個外部請求、10 ms CPU」之內。
import SETTINGS from '../config/settings.json' with { type: 'json' };
import { DB } from './db.js';
import { SOURCES } from './sources/index.js';
import { classify, shouldKeep, gate, inWindow, idOf } from './core/classify.js';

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
  const size = src.chunkSize || rt.settings.chunkSize;
  const msgs = [];
  for (let i = 0; i < fresh.length; i += size) msgs.push({ body: { type: 'fetch', source, day, items: fresh.slice(i, i + size) } });
  for (let i = 0; i < msgs.length; i += 100) await env.QUEUE.sendBatch(msgs.slice(i, i + 100));
  Object.assign(rt.stats, { listed, fresh: fresh.length, chunks: msgs.length });
  await rt.db.logRun(day, source, 'discover', rt.stats, rt.warnings);
  return rt.stats;
}

export async function handleFetch(env, { source, day, items }) {
  const rt = await makeRuntime(env, source);
  if (await rt.db.getState(`blocked:${source}:${day}`)) {
    await rt.db.logRun(day, source, 'fetch', { skipped: items.length, reason: 'blocked-today' }, []);
    return;
  }
  rt.ctx = await rt.db.loadContext();
  const src = SOURCES[source];
  const rows = [];
  const pendingBlocked = [];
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
      const row = build(rt, item, art);
      if (row) rows.push(row);
    }
    rt.stats.rescued = rescued.length;
    if (!rescued.length) await rt.db.setState(`blocked:${source}:${day}`, { at: Date.now() });
  }
  await rt.db.upsertMany(rows);
  Object.assign(rt.stats, { items: items.length, stored: rows.length, kept: rows.filter((r) => r.kept).length });
  await rt.db.logRun(day, source, 'fetch', rt.stats, rt.warnings);
}

function build(rt, item, art) {
  const merged = { ...item, ...Object.fromEntries(Object.entries(art).filter(([, v]) => v !== '' && v != null)) };
  merged.source = item.source;
  if (item.source === 'bw') merged.zone = false; // 商周 /indep/ 不一定是廣編，只信 gtm_isAD
  if (gate(merged)) return null;
  if (!inWindow(merged.date, rt.settings.windowDays)) return null;
  const c = classify(merged, rt.ctx);
  return {
    ...merged,
    id: idOf(merged.url),
    ...c,
    kept: shouldKeep(c, rt.settings),
  };
}

/** 作者歸類後重判他的既有文章 */
export async function reclassifyAuthor(env, name) {
  const rt = await makeRuntime(env);
  rt.ctx = await rt.db.loadContext();
  const rows = await rt.db.articlesByAuthor(name);
  const out = rows.map((r) => {
    const c = classify(r, rt.ctx);
    return { ...r, ...c, kept: shouldKeep(c, rt.settings) };
  });
  await rt.db.upsertMany(out);
  return out.length;
}
