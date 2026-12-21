// 編號探測的待補清單（D1 probes 表，migration 0009）。
// 商周 /indep/ 與天下文章編號連續：游標只記確認存在的最大編號，游標以下沒抓到的編號留在這裡，
// 依 settings.probe.retryDays 回頭重探；抓取失敗（逾時、被擋、額度用完）不算落空，隔天照排。
import { retryAt, gapIds, DAY } from './core/probes.js';

import SETTINGS from '../config/settings.json' with { type: 'json' };

const BW_CH = SETTINGS.sources.bw.indepChannels;
export const PROBE = {
  // ids：這個編號可能的文章主鍵（用主鍵查，不用 LIKE 掃整張表，省 D1 每日讀取列數）
  bw: { cursor: 'cursor:bw-indep', ids: (pid) => BW_CH.map((ch) => `www.businessweekly.com.tw/${ch}/indep/${pid}`), pidOf: (u) => Number(u.match(/\/indep\/(\d+)/)?.[1] || 0) },
  cw: { cursor: 'cursor:cw', ids: (pid) => [`www.cw.com.tw/article/${pid}`], pidOf: (u) => Number(u.match(/\/article\/(\d+)/)?.[1] || 0) },
  // 今周刊網址含分類代碼，主鍵猜不到：改用日期範圍（走 kept, date 索引）找當天已收錄的編號
  bt: { pidOf: (u) => Number(u.match(/\/post\/(\d{12})/)?.[1] || 0) },
};

const iso = (ms) => new Date(ms).toISOString();
const inList = (n) => Array(n).fill('?').join(',');

/** 已收錄的編號（商周同一編號可能以不同頻道收錄，逐一用主鍵比對） */
export async function existingPids(d1, source, pids) {
  const p = PROBE[source];
  const out = new Set();
  if (!pids.length) return out;
  if (source === 'bt') {
    // 編號前 8 碼是日期；前後各多查一天，涵蓋 UTC 與台北日期的差
    const days = [...new Set(pids.map((x) => String(x).slice(0, 8)))].sort();
    const d = (s, k) => new Date(Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00Z`) + k * 86400e3).toISOString().slice(0, 10);
    const { results } = await d1
      .prepare("SELECT url FROM articles WHERE kept IN (0, 1) AND date >= ? AND date < ? AND source = 'bt'")
      .bind(d(days[0], -1), d(days.at(-1), 2))
      .all();
    const want = new Set(pids);
    for (const r of results) {
      const pid = p.pidOf(r.url);
      if (want.has(pid)) out.add(pid);
    }
    return out;
  }
  const ids = pids.flatMap((pid) => p.ids(pid));
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await d1.prepare(`SELECT url FROM articles WHERE id IN (${inList(part.length)})`).bind(...part).all();
    for (const r of results) {
      const pid = p.pidOf(r.url);
      if (pid) out.add(pid);
    }
  }
  return out;
}

/**
 * 今天到期要重探的編號：已收錄的直接標為找到（不發請求），其餘借出一天（next_at 推到明天），
 * 抓取結果回來會改寫；工作中途失敗或被平台中斷，明天自然再排。借出超過 maxLeases 次就放棄。
 */
export async function dueRetries(rt, source, limit) {
  const cfg = rt.settings.probe || {};
  const d1 = rt.db.d1;
  const now = Date.now();
  if (!(limit > 0)) return [];
  // 找到或放棄超過 keepDays 的紀錄清掉
  await d1
    .prepare("DELETE FROM probes WHERE source = ? AND status <> 'pending' AND last_at < ?")
    .bind(source, iso(now - (cfg.keepDays || 60) * DAY))
    .run();
  const { results } = await d1
    .prepare("SELECT pid FROM probes WHERE source = ? AND status = 'pending' AND next_at <= ? ORDER BY pid DESC LIMIT ?")
    .bind(source, iso(now), limit)
    .all();
  const pids = results.map((r) => r.pid);
  if (!pids.length) return [];
  const have = await existingPids(d1, source, pids);
  const todo = pids.filter((p) => !have.has(p));
  const stmts = [];
  if (have.size) stmts.push(d1.prepare(`UPDATE probes SET status = 'found', last_at = ? WHERE source = ? AND pid IN (${inList(have.size)})`).bind(iso(now), source, ...have));
  if (todo.length) {
    stmts.push(
      d1
        .prepare(
          `UPDATE probes SET next_at = ?, leases = leases + 1, last_at = ?,
             status = CASE WHEN leases + 1 >= ? THEN 'gone' ELSE status END
           WHERE source = ? AND pid IN (${inList(todo.length)})`
        )
        .bind(iso(now + DAY - 3600e3), iso(now), cfg.maxLeases || 12, source, ...todo)
    );
  }
  if (stmts.length) await d1.batch(stmts);
  rt.stats.retries = todo.length;
  return todo;
}

/**
 * 記錄一塊探測的結果。outcomes：[{ pid, found }]，只放有結果的（例外、被擋、沒讀到的不放）。
 * - 找到：標記 found；編號大於游標就把游標推到這裡，跳過的編號登記為待補。
 * - 落空且在游標以下：依時程排下次重探；超過時程標 gone（之後列為「一直抓不到」）。
 * - 落空且在游標以上：是還沒上架的新編號，明天照常從游標往後探，不登記。
 */
export async function recordProbes(rt, source, outcomes) {
  const p = PROBE[source];
  if (!p?.cursor || !outcomes.length) return;
  const d1 = rt.db.d1;
  const cfg = rt.settings.probe || {};
  const now = Date.now();
  const found = outcomes.filter((o) => o.found).map((o) => o.pid);
  const known = new Set(outcomes.map((o) => o.pid));
  const before = (await rt.db.getState(p.cursor))?.id || 0;
  // 跳太遠的編號是另一個編號系列（例：商周 focus/indep/6025142），標記找到但不推游標，否則逐號探測整個停擺
  const jump = cfg.maxJump || 500;
  const near = found.filter((pid) => !before || pid <= before + jump);
  const maxFound = near.length ? Math.max(...near) : 0;
  const cursor = Math.max(before, maxFound);
  const stmts = [];
  if (maxFound > before) {
    for (const pid of gapIds(before, maxFound, known, cfg.gapMax || 400)) {
      stmts.push(d1.prepare("INSERT OR IGNORE INTO probes (source, pid, status, first_seen, next_at, last_at) VALUES (?, ?, 'pending', ?, ?, ?)").bind(source, pid, iso(now), iso(now), iso(now)));
    }
    rt.stats.gapQueued = stmts.length;
  }
  for (const pid of found) {
    stmts.push(
      d1
        .prepare("INSERT INTO probes (source, pid, status, first_seen, next_at, last_at) VALUES (?, ?, 'found', ?, ?, ?) ON CONFLICT(source, pid) DO UPDATE SET status = 'found', last_at = excluded.last_at")
        .bind(source, pid, iso(now), iso(now), iso(now))
    );
  }
  const misses = outcomes.filter((o) => !o.found && o.pid < cursor).map((o) => o.pid);
  if (misses.length) {
    const { results } = await d1.prepare(`SELECT pid, first_seen, tries FROM probes WHERE source = ? AND pid IN (${inList(misses.length)})`).bind(source, ...misses).all();
    const rows = new Map(results.map((r) => [r.pid, r]));
    let gone = 0;
    for (const pid of misses) {
      const row = rows.get(pid);
      const first = row ? Date.parse(row.first_seen) : now;
      const tries = (row?.tries || 0) + 1;
      const at = retryAt(first, tries, cfg.retryDays || [1, 2, 3, 5, 7, 10, 14, 21, 30], now);
      if (!at) gone++;
      stmts.push(
        d1
          .prepare(
            `INSERT INTO probes (source, pid, status, first_seen, next_at, tries, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(source, pid) DO UPDATE SET status = excluded.status, next_at = excluded.next_at, tries = excluded.tries, last_at = excluded.last_at
             WHERE probes.status = 'pending'`
          )
          .bind(source, pid, at ? 'pending' : 'gone', iso(first), iso(at || now), tries, iso(now))
      );
    }
    rt.stats.retryQueued = misses.length - gone;
    if (gone) rt.stats.probeGone = gone;
  }
  // 先寫待補與結果，最後才推游標：中途寫入失敗（例如 D1 每日寫入額度用完）時游標不會先前進、跳過的編號不會遺失
  for (let i = 0; i < stmts.length; i += 90) await d1.batch(stmts.slice(i, i + 90));
  if (maxFound > before) await rt.db.setState(p.cursor, { id: maxFound });
  rt.stats.probeWrites = (rt.stats.probeWrites || 0) + stmts.length + (maxFound > before ? 1 : 0);
}

/** 待補清單概況與「一直抓不到」的編號（管理員查看，人工核對用） */
export async function probeSummary(d1, limit = 200) {
  const { results: counts } = await d1.prepare('SELECT source, status, COUNT(*) AS n FROM probes GROUP BY source, status').all();
  const { results: gone } = await d1
    .prepare("SELECT source, pid, tries, leases, first_seen, last_at FROM probes WHERE status = 'gone' ORDER BY last_at DESC LIMIT ?")
    .bind(limit)
    .all();
  return { counts, gone };
}
