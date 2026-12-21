// 編號探測與回補的純函式：重探時程、探測範圍、回補時段。不碰網路與資料庫，方便測試。
//
// 規則（2026-12-21）：
// - 游標只記「確認存在的最大編號」，只在抓到文章後前進；探測落空、抓取失敗都不會推進游標。
// - 游標以下沒抓到的編號進待補清單（D1 probes 表），依 retryDays 回頭再查，30 天後仍沒有才放棄。
// - 商周、天下都會先建稿晚上架，所以落空不代表不存在。

export const DAY = 86400e3;
const HOUR = 3600e3;

/**
 * 第 tries 次落空後，下次重探時間（毫秒）。超過時程回傳 null（放棄）。
 * 以第一次登記的時間起算；至少隔 20 小時，讓每天一次的掃描剛好排到。
 */
export function retryAt(firstSeenMs, tries, retryDays, now = Date.now()) {
  const d = retryDays[tries - 1];
  if (d == null) return null;
  return Math.max(firstSeenMs + d * DAY, now + 20 * HOUR);
}

/**
 * 今天要探的新編號（游標之後）。
 * order 'asc'：由小到大（商周，從游標往後補，不跳號）；'desc'：由大到小（天下，額度不夠時先讀最新）。
 * 回傳的編號數不超過 cap。
 */
export function frontierIds({ cursor, top, cap, order = 'asc' }) {
  const ids = [];
  if (!(top > cursor) || !(cap > 0)) return ids;
  if (order === 'desc') for (let id = top; id > cursor && ids.length < cap; id--) ids.push(id);
  else for (let id = cursor + 1; id <= top && ids.length < cap; id++) ids.push(id);
  return ids;
}

/**
 * 游標從 from 前進到 to 時，中間沒有結果的編號要登記為待補（最多 gapMax 個，取靠近 to 的）。
 * known：這次已有結果的編號（找到或落空另外處理）。
 */
export function gapIds(from, to, known = new Set(), gapMax = 400) {
  const out = [];
  if (!(from > 0) || !(to > from + 1)) return out;
  for (let id = to - 1; id > from && out.length < gapMax; id--) if (!known.has(id)) out.push(id);
  return out;
}

/** 台北時間的小時（0–23） */
export const taipeiHour = (ms) => new Date(ms + 8 * HOUR).getUTCHours();

/** 是否在允許回補的時段內；hours 為 [[開始, 結束), ...]（台北時間，結束可小於開始表示跨午夜） */
export function inHours(ms, hours) {
  if (!hours?.length) return true;
  const h = taipeiHour(ms);
  return hours.some(([a, b]) => (a <= b ? h >= a && h < b : h >= a || h < b));
}

/** 距離下一個允許時段開始還有幾秒（已在時段內回 0） */
export function secondsToWindow(ms, hours) {
  if (inHours(ms, hours)) return 0;
  const start = Math.floor(ms / HOUR) * HOUR;
  for (let k = 1; k <= 24; k++) if (inHours(start + k * HOUR, hours)) return Math.ceil((start + k * HOUR - ms) / 1000);
  return 3600;
}

/** 回補下一步的延遲秒數：在 [min, max] 隨機，避免整齊的機器節奏；Queues 延遲上限 12 小時 */
export function stepDelay([min, max] = [120, 300], rand = Math.random) {
  return Math.min(43200, Math.round(min + (max - min) * rand()));
}

/** 今周刊文章編號：YYYYMMDD＋四位流水號 */
export const btPostId = (day, seq) => `${day.replaceAll('-', '')}${String(seq).padStart(4, '0')}`;
export const prevDay = (day) => new Date(Date.parse(`${day}T00:00:00Z`) - DAY).toISOString().slice(0, 10);

/** 文章日期是否早於回補起點（日期不詳視為不早於） */
export function olderThan(date, cutoffDay) {
  const t = Date.parse(date || '');
  if (Number.isNaN(t)) return false;
  return new Date(t + 8 * HOUR).toISOString().slice(0, 10) < cutoffDay;
}
