// 90 天回補：商周 /indep/、天下、今周刊依編號往回讀，補齊帳本，讓總覽的「近 90 天」是真的 90 天。
//
// 守規矩的做法（2026-12-21 Stephen：放慢、拉長並錯開間隔、分散時段、每次量小）：
// - 只在 settings.backfill.hours 的時段跑（避開每日掃描與日報），每一步讀幾篇，步與步之間隨機隔 2–5 分鐘；
//   同站請求間隔拉長到 backfill.minIntervalMs。
// - 不改請求方式、不偽裝；遇到 403、429、挑戰頁立刻停止這家當天的回補並記下被擋的網址與回應碼，
//   隔天同一時段再試；累計 maxBlocks 次就整個停止，等管理員決定。
// - 每一步開始時記 inflight，結束才清掉；下一步或每日檢查發現 inflight 沒清，代表上一步被平台中斷
//   （CPU、請求數或時間上限），記進 interrupts 當作是否升級 Workers Paid 的證據。
// 回補的文章 first_seen 記成文章日期，不會被當成「今日新發現」推進日報。
import SETTINGS from '../config/settings.json' with { type: 'json' };
import { makeRuntime, build, save, today } from './pipeline.js';
import { SOURCES } from './sources/index.js';
import { browserAvailable, monthKey } from './net/browser.js';
import { existingPids, recordProbes } from './probes.js';
import { inHours, secondsToWindow, stepDelay, btPostId, prevDay, olderThan, DAY } from './core/probes.js';

export const BACKFILL_SOURCES = ['bw', 'cw', 'bt'];
const KEY = (s) => `backfill:${s}`;
const cap = (arr, n = 20) => arr.slice(-n);
const twDay = (ms = Date.now()) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

/** 起點：商周、天下從游標往回；今周刊從系統最早收錄的那一天往回（之後的 sitemap 已全收） */
async function initState(rt, source) {
  const bf = rt.settings.backfill;
  const now = Date.now();
  const cutoff = twDay(now - bf.days * DAY);
  const st = { status: 'running', cutoff, startedAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), wakeAt: now, oldStreak: 0, walked: 0, counts: { day: '', n: 0 }, totals: { checked: 0, skipped: 0, found: 0, kept: 0, requests: 0, browserSeconds: 0 }, blocks: [], interrupts: [] };
  if (source === 'bt') {
    const r = await rt.db.d1.prepare("SELECT MIN(date) AS d FROM articles WHERE source = 'bt' AND date IS NOT NULL").first();
    st.next = { day: r?.d ? twDay(Date.parse(r.d)) : twDay(now), seq: 1, miss: 0 };
  } else {
    const key = source === 'bw' ? 'cursor:bw-indep' : 'cursor:cw';
    const s = rt.settings.sources[source];
    st.next = (await rt.db.getState(key))?.id || (source === 'bw' ? s.indepSeedId : s.seedId);
  }
  return st;
}

async function schedule(env, db, source, st, seconds) {
  const delay = Math.max(1, Math.min(43200, Math.round(seconds)));
  st.wakeAt = Date.now() + delay * 1000;
  st.updatedAt = new Date().toISOString();
  // 每次排程換一個 token：鏈被接上後，晚到的舊訊息不會變成第二條鏈、加倍請求
  st.token = crypto.randomUUID();
  await db.setState(KEY(source), st);
  await env.QUEUE.send({ type: 'backfill', source, token: st.token }, { delaySeconds: delay });
}

/** 下一個允許時段（明天或之後）的秒數，加 0–10 分鐘隨機 */
function nextDayWindow(now, hours) {
  const tomorrow = Date.parse(`${twDay(now + DAY)}T00:00:00+08:00`);
  return (tomorrow - now) / 1000 + secondsToWindow(tomorrow, hours) + Math.floor(Math.random() * 600);
}

/**
 * 管理員啟動、停止、續跑；每日掃描的 cron 也會呼叫 ensure，接上斷掉的鏈、到期的暫停自動續跑。
 * action：start（已完成的不重來，加 force 才重來）、stop、resume、ensure
 */
export async function controlBackfill(env, action, sources = BACKFILL_SOURCES, { force = false } = {}) {
  const rt = await makeRuntime(env);
  const bf = rt.settings.backfill;
  const out = {};
  if (!bf) return out;
  for (const source of sources.filter((s) => BACKFILL_SOURCES.includes(s) && bf.sources?.[s])) {
    let st = await rt.db.getState(KEY(source));
    const now = Date.now();
    if (action === 'stop') {
      if (st && st.status !== 'done') await rt.db.setState(KEY(source), { ...st, status: 'stopped', note: '管理員停止', updatedAt: new Date().toISOString() });
    } else if (action === 'start' && (!st || force || st.status === 'stopped')) {
      st = !st || force ? await initState(rt, source) : { ...st, status: 'running', blocks: [], note: '' };
      await schedule(env, rt.db, source, st, secondsToWindow(now, bf.hours) + 5);
    } else if (action === 'resume' && st && ['paused', 'stopped'].includes(st.status)) {
      await schedule(env, rt.db, source, { ...st, status: 'running', note: '' }, secondsToWindow(now, bf.hours) + 5);
    } else if (action === 'ensure') {
      if (!st && bf.enabled && bf.autoStart) {
        st = await initState(rt, source);
        await schedule(env, rt.db, source, st, secondsToWindow(now, bf.hours) + 60);
      } else if (st?.status === 'paused' && now >= (st.pausedUntil || 0)) {
        await schedule(env, rt.db, source, { ...st, status: 'running' }, secondsToWindow(now, bf.hours) + 60);
      } else if (st?.status === 'running' && now > (st.wakeAt || 0) + 3600e3) {
        // 預定的下一步過了一小時還沒跑：鏈斷了（訊息重試後仍失敗，多半是執行被平台中斷）
        st.interrupts = cap([...(st.interrupts || []), { at: new Date(now).toISOString(), what: 'chain', expected: new Date(st.wakeAt || 0).toISOString() }]);
        await schedule(env, rt.db, source, st, secondsToWindow(now, bf.hours) + 60);
      }
    }
    out[source] = (await rt.db.getState(KEY(source)))?.status || 'idle';
  }
  return out;
}

export async function backfillStatus(env) {
  const rt = await makeRuntime(env);
  const out = {};
  for (const s of BACKFILL_SOURCES) out[s] = (await rt.db.getState(KEY(s))) || { status: 'idle' };
  const b = rt.settings.browser || {};
  out.browser = {
    today: (await rt.db.getState(`browser:${new Date().toISOString().slice(0, 10)}`))?.seconds || 0,
    month: (await rt.db.getState(monthKey()))?.seconds || 0,
    dailyBudget: b.dailySecondsBudget ?? 480,
    monthlyBudget: b.monthlySecondsBudget ?? null,
  };
  return out;
}

/** D1 免費方案每日讀寫列數用完（UTC 午夜重置）時的錯誤 */
export const isD1Quota = (e) => /exceeded D1's free tier daily row (write|read) limit/i.test(String(e?.message || e));

/**
 * 佇列：回補一步。D1 每日額度用完時寫不進任何東西：不重試、不推進，
 * 只把同一則訊息（同一 token）延後到 UTC 午夜重置後的回補時段再送；游標與起點都留在原處。
 */
export async function handleBackfill(env, msg) {
  try {
    await step(env, msg);
  } catch (e) {
    if (!isD1Quota(e)) throw e;
    const now = Date.now();
    const reset = (Math.floor(now / DAY) + 1) * DAY;
    const hours = SETTINGS.backfill?.hours || [];
    const wait = (reset - now) / 1000 + secondsToWindow(reset, hours) + Math.floor(Math.random() * 600);
    console.warn(`回補 ${msg.source}：D1 每日額度用完，${Math.round(wait / 60)} 分鐘後再試`);
    // Queues 延遲上限 12 小時；提早醒來時不在時段內會再排一次（排程要寫 D1，額度仍滿就再走這裡）
    await env.QUEUE.send({ ...msg, quotaWaits: (msg.quotaWaits || 0) + 1 }, { delaySeconds: Math.min(43200, Math.max(60, Math.round(wait))) });
  }
}

async function step(env, { source, token, quotaWaits = 0 }) {
  const rt = await makeRuntime(env, source);
  const bf = rt.settings.backfill;
  const cfg = bf?.sources?.[source];
  const st = await rt.db.getState(KEY(source));
  const now = Date.now();
  if (!cfg || !st || (token && st.token && token !== st.token)) return;
  // 暫停（被擋）到期：由排好的下一步自己續跑
  if (st.status === 'paused' && now >= (st.pausedUntil || 0)) Object.assign(st, { status: 'running', note: '' });
  if (st.status !== 'running') return;
  // 回補天數改了（例如 90 天改 60 天）：終點依開始日與目前設定重算，已在跑的也照新範圍停
  if (st.startedAt && bf.days) st.cutoff = twDay(Date.parse(st.startedAt) - bf.days * DAY);
  const day = today();
  if (st.inflight) {
    st.interrupts = cap([...(st.interrupts || []), { at: st.inflight.at, what: 'step', from: st.inflight.from }]);
    st.inflight = null;
  }
  if (!inHours(now, bf.hours)) return schedule(env, rt.db, source, st, secondsToWindow(now, bf.hours) + Math.floor(Math.random() * 600));
  if (await rt.db.getState(`blocked:${source}:${day}`)) {
    const w = nextDayWindow(now, bf.hours);
    Object.assign(st, { status: 'paused', pausedUntil: now + (w - 60) * 1000, note: '今天這家已被擋，明天同一時段再試' });
    return schedule(env, rt.db, source, st, w);
  }
  if (quotaWaits) st.quotaStops = cap([...(st.quotaStops || []), { at: new Date(now).toISOString(), waits: quotaWaits }]);
  if (st.counts?.day !== day) st.counts = { day, n: 0, writes: 0 };
  // 每日上限：篇數與 D1 寫入列數（估算）。寫入額度要留給每日掃描、重判與部署
  if (st.counts.n >= cfg.perDay || (st.counts.writes || 0) >= (cfg.writeBudget || 4000)) {
    st.note = st.counts.n >= cfg.perDay ? '今日篇數已達上限' : '今日寫入額度（回補自訂上限）已用完';
    return schedule(env, rt.db, source, st, nextDayWindow(now, bf.hours));
  }

  // 這一步要讀的編號
  const n = Math.min(cfg.perStep, cfg.perDay - st.counts.n);
  const pids = [];
  if (source === 'bt') for (let k = 0; k < n; k++) pids.push(Number(btPostId(st.next.day, st.next.seq + k)));
  else for (let k = 0; k < n && st.next - k > 0; k++) pids.push(st.next - k);
  const have = await existingPids(rt.db.d1, source, pids);
  const todo = pids.filter((p) => !have.has(p));

  if (source === 'cw' && todo.length) {
    const used = (await rt.db.getState(`browser:${new Date().toISOString().slice(0, 10)}`))?.seconds || 0;
    const monthly = rt.settings.browser?.monthlySecondsBudget;
    const month = monthly ? (await rt.db.getState(monthKey()))?.seconds || 0 : 0;
    // 每月額度留 monthReserveSeconds 給每日掃描（財訊、天下），回補不吃掉
    const monthFull = monthly && month >= monthly - (cfg.monthReserveSeconds ?? 7200);
    if (!(await browserAvailable(rt)) || monthFull || used >= (rt.settings.browser?.dailySecondsBudget ?? 480) - (cfg.browserReserveSeconds ?? 30)) {
      st.note = monthFull ? 'Browser Run 本月回補額度已用完，留給每日掃描' : 'Browser Run 今日額度已用完，明天再補';
      return schedule(env, rt.db, source, st, nextDayWindow(now, bf.hours));
    }
  }

  st.note = '';
  st.inflight = { at: new Date(now).toISOString(), from: pids[0] };
  await rt.db.setState(KEY(source), st);
  rt.settings = { ...rt.settings, minIntervalMs: bf.minIntervalMs || rt.settings.minIntervalMs };
  rt.ctx = await rt.db.loadContext();

  // 逐一讀取；results 依 pids 順序，只放已處理的（被擋或例外就停在那裡，下一步從那裡接續）
  const results = new Map();
  for (const p of have) results.set(p, { skipped: true });
  let stop = null;
  try {
    if (source === 'cw') {
      if (todo.length) {
        const pages = await SOURCES.cw.byIds(rt, todo);
        for (const r of pages) {
          if (r.blocked) {
            stop = { status: r.status, url: r.item.url };
            break;
          }
          if (r.error) break; // 單頁逾時：停在這裡，下一步從這頁接續
          results.set(r.item.pid, r.art ? { art: r.art, url: r.item.url } : { miss: true });
        }
      }
    } else {
      for (const pid of todo) {
        const r = await SOURCES[source].byId(rt, pid);
        results.set(pid, r || { miss: true });
      }
    }
  } catch (e) {
    if (e.blocked) stop = { status: e.status, url: String(e.message).split(' ').pop() };
    else if (e.quota) st.note = 'Browser Run 今日額度已用完，明天再補';
    else if (e.rateLimited) st.note = 'Browser Run 開新瀏覽器太頻繁，稍後再試';
    else rt.warn(`回補失敗：${e.message}`);
  }

  // 依序前進：只跨過已有結果的編號
  const rows = [];
  const outcomes = [];
  let recent = false;
  let advanced = 0;
  for (const pid of pids) {
    const r = results.get(pid);
    if (!r) break;
    advanced++;
    st.totals.checked++;
    if (r.skipped) {
      st.totals.skipped++;
      if (source === 'bt') st.next.miss = 0;
      continue;
    }
    outcomes.push({ pid, found: !r.miss });
    if (r.miss) {
      if (source === 'bt') st.next.miss++;
      continue;
    }
    st.totals.found++;
    if (!olderThan(r.art.date, twDay(now - (rt.settings.windowDays || 30) * DAY))) recent = true;
    if (source === 'bt') st.next.miss = 0;
    const row = build(rt, { url: r.url, source, pid, backfill: true }, r.art);
    // 早於起點的連續篇數：商周、天下編號往回走到 回補起點（settings.backfill.days）就停
    if (olderThan(r.art.date, st.cutoff)) st.oldStreak = (st.oldStreak || 0) + 1;
    else st.oldStreak = 0;
    if (row?.kept) {
      const t = Date.parse(row.date || '');
      if (!Number.isNaN(t)) row.firstSeen = new Date(t).toISOString();
      rows.push(row);
    }
  }
  await save(rt, rows);
  // 走到近 30 天內的編號時，落空的可能是還沒上架的稿：交給待補清單回頭重探
  if (recent && source !== 'bt') await recordProbes(rt, source, outcomes);
  st.totals.kept += rows.length;
  st.totals.requests += rt.stats.requests || 0;
  st.totals.browserSeconds += rt.stats.browserSeconds || 0;
  st.counts.n += advanced;
  // 寫入列數估算：狀態 2 列＋執行紀錄 2 列（含索引）＋每篇收錄約 20 列（文章、索引、帳本、全文索引）＋待補清單
  const writes = 4 + rows.length * 20 + (rt.stats.probeWrites || 0);
  st.counts.writes = (st.counts.writes || 0) + writes;
  st.totals.writes = (st.totals.writes || 0) + writes;
  st.walked = (st.walked || 0) + advanced;
  if (source === 'bt') {
    st.next.seq += advanced;
    // 連續 missStop 號不存在（或流水號超過上限）就換前一天
    if (st.next.miss >= (cfg.missStop || 10) || st.next.seq > (cfg.maxSeq || 400)) st.next = { day: prevDay(st.next.day), seq: 1, miss: 0 };
  } else st.next -= advanced;
  st.inflight = null;

  const done =
    source === 'bt' ? st.next.day < st.cutoff : st.oldStreak >= (cfg.oldStop || 3) || st.next <= 0 || st.walked >= (cfg.maxWalk || 5000);
  Object.assign(rt.stats, { pids: pids.length, advanced, kept: rows.length, next: source === 'bt' ? `${st.next.day}#${st.next.seq}` : st.next });
  if (stop) {
    st.blocks = cap([...(st.blocks || []), { at: new Date(now).toISOString(), status: stop.status, url: stop.url }]);
    await rt.db.setState(`blocked:${source}:${day}`, { at: now, status: stop.status, by: 'backfill' });
    rt.warn(`回補被擋（${stop.status}）：${stop.url}，今天停止這家`);
    if (st.blocks.length >= (bf.maxBlocks || 3)) {
      st.status = 'stopped';
      st.note = `累計被擋 ${st.blocks.length} 次，已停止，等管理員決定`;
    } else {
      st.wait = nextDayWindow(now, bf.hours);
      Object.assign(st, { status: 'paused', pausedUntil: now + (st.wait - 60) * 1000, note: '被擋，明天同一時段再試' });
    }
  }
  await rt.db.logRun(day, source, 'backfill', rt.stats, rt.warnings);
  if (done) {
    st.status = 'done';
    st.finishedAt = new Date().toISOString();
    st.updatedAt = st.finishedAt;
    await rt.db.setState(KEY(source), st);
    await maybeCoverage(rt);
    return;
  }
  if (st.status === 'stopped') {
    st.updatedAt = new Date().toISOString();
    return rt.db.setState(KEY(source), st);
  }
  if (st.status === 'paused') {
    const w = st.wait;
    delete st.wait;
    return schedule(env, rt.db, source, st, w);
  }
  // 額度或開瀏覽器限流：額度明天、限流一分鐘後
  if (st.note?.includes('額度') && !advanced) return schedule(env, rt.db, source, st, nextDayWindow(now, bf.hours));
  return schedule(env, rt.db, source, st, st.note?.includes('太頻繁') && !advanced ? 60 : stepDelay(bf.stepGapSeconds));
}

/** 三家都補完，總覽的收錄起日改成回補起點（「收錄前」標示跟著往前） */
async function maybeCoverage(rt) {
  const states = await Promise.all(BACKFILL_SOURCES.filter((s) => rt.settings.backfill.sources?.[s]).map((s) => rt.db.getState(KEY(s))));
  if (!states.every((s) => s?.status === 'done')) return;
  const cutoff = states.map((s) => s.cutoff).sort()[0];
  const cur = (await rt.db.getState('coverage:start'))?.day;
  if (!cur || cutoff < cur) await rt.db.setState('coverage:start', { day: cutoff, by: 'backfill' });
}
