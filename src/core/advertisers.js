// 廣告主歸戶：把一篇確定廣編／高層專訪對應到「哪家企業出的錢」。純函式，Workers 與測試共用。
// 來源有兩種：命中客戶名單的企業（is_client=1），以及作者欄的機構名（名單外，列為潛在客戶）。
import { authorKind, norm } from './classify.js';

const LEDGER_VERDICTS = new Set(['sponsored', 'exec']);
// 歸戶時去掉公司型態字尾，「台灣電力股份有限公司」與「台灣電力」算同一家
const SUFFIX = /(?:股份有限公司|有限公司|（股）公司|\(股\)公司|股份公司|公司)$/;
export const canonical = (s) => norm(s).replace(/^powered by\s*/i, '').replace(SUFFIX, '').trim();

/** 客戶名稱 → 產業 */
export function clientIndex(clients) {
  const m = new Map();
  for (const ind of clients?.industries || []) for (const c of ind.clients) m.set(c.name, ind.name);
  return m;
}

/**
 * @param row  已判定的文章（verdict、clients、author、date、firstSeen…）
 * @returns [{ advertiser, isClient, industry }]，同一篇不重複
 */
export function advertisersOf(row, ctx, idx = clientIndex(ctx.clients)) {
  if (!LEDGER_VERDICTS.has(row.verdict)) return [];
  const out = new Map();
  // 名單外企業沒有登記產業，用標題摘要比對到的產業主題代替
  const topic = (row.industries || [])[0] || null;
  for (const c of row.clients || []) out.set(c, { advertiser: c, isClient: true, industry: idx.get(c) || null });
  if (row.author) {
    const ak = authorKind(row.author, ctx);
    // 只收作者欄明確是機構的；廣編名冊（媒體自家的整合傳播部）不是廣告主
    if (ak.kind === 'org-strong' || ak.kind === 'org-weak') {
      const name = canonical(ak.part);
      const known = [...out.keys()].some((k) => name.includes(k) || k.includes(name));
      if (name.length >= 2 && !known) out.set(name, { advertiser: name, isClient: false, industry: topic });
    }
  }
  // 認不出廣告主的廣編也記一筆（advertiser 為空字串），統計各家廣編總數才不會漏；廣告主清單會略過它
  if (!out.size) out.set('', { advertiser: '', isClient: false, industry: topic });
  return [...out.values()];
}

export const monthOf = (row) => String(row.date || row.firstSeen || new Date().toISOString()).slice(0, 7);

/**
 * 把帳本列彙總成廣告主清單並標出訊號。
 * rows: [{ advertiser, is_client, industry, source, month, n, first, last }]（依 advertiser+source+month 分組後的結果）
 */
export function summarizeAdvertisers(rows, { now = Date.now(), newDays = 30, stopDays = 60, switchDays = 30 } = {}) {
  const day = (d) => Date.parse(String(d).length === 7 ? `${d}-01` : d);
  const by = new Map();
  for (const r of rows) {
    if (!r.advertiser) continue; // 未辨識廣告主的廣編只進統計
    let a = by.get(r.advertiser);
    if (!a) {
      a = { name: r.advertiser, isClient: false, industry: null, total: 0, bySource: {}, byMonth: {}, first: null, last: null, recentSources: new Set(), olderSources: new Set() };
      by.set(r.advertiser, a);
    }
    a.isClient = a.isClient || !!r.is_client;
    a.industry = a.industry || r.industry || null;
    a.total += r.n;
    a.bySource[r.source] = (a.bySource[r.source] || 0) + r.n;
    a.byMonth[r.month] = (a.byMonth[r.month] || 0) + r.n;
    if (!a.first || r.first < a.first) a.first = r.first;
    if (!a.last || r.last > a.last) a.last = r.last;
    // 近 30 天有出現的媒體 vs. 30 天以前就出現過的媒體；前者多出來的就是新換的媒體
    if (now - day(r.last) <= switchDays * 86400e3) a.recentSources.add(r.source);
    if (now - day(r.first) > switchDays * 86400e3) a.olderSources.add(r.source);
  }
  return [...by.values()]
    .map((a) => {
      const flags = [];
      if (now - day(a.first) <= newDays * 86400e3) flags.push('new');
      if (a.olderSources.size && [...a.recentSources].some((s) => !a.olderSources.has(s))) flags.push('switch');
      if (a.total >= 2 && now - day(a.last) > stopDays * 86400e3) flags.push('stopped');
      if (!a.isClient) flags.push('candidate');
      const rest = { ...a };
      delete rest.recentSources;
      delete rest.olderSources;
      return { ...rest, flags };
    })
    .sort((x, y) => (y.last || '').localeCompare(x.last || '') || y.total - x.total);
}
