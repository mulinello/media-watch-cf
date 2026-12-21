// 廣告主歸戶：把一篇確定廣編／高層專訪對應到「哪家企業出的錢」。純函式，Workers 與測試共用。
// 來源有兩種：命中客戶名單的企業（is_client=1），以及作者欄的機構名（名單外，列為潛在客戶）。
import { authorKind, norm, termIn } from './classify.js';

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
// 「X攜手Y」「X聯手Y」：廣編標題常以出錢的企業開頭，X 就是廣告主，標題裡其他企業多半只是話題
const PARTNER = /(?:^|[\s，,、。：:；;｜|「」『』《》！？!?（）()])([\u4e00-\u9fffA-Za-z0-9&]{2,12}?)(?:攜手|聯手)/;
const NOT_ORG = new Set(['政府', '企業', '業者', '產官學', '民眾', '台灣', '臺灣', '雙方', '各界', '業界', '社區', '我們']);

/** 標題「X攜手」的 X；找不到或不像企業時回 null */
export function leadOrg(title) {
  const m = String(title || '').match(PARTNER);
  if (!m) return null;
  const x = m[1].trim();
  return NOT_ORG.has(x) ? null : x;
}

/** 文章裡「夠顯眼」的客戶：出現在標題或作者欄，或摘要提到兩次以上；摘要順帶一提不算出錢的廣告主 */
function prominentClients(row, ctx) {
  const title = row.title || '';
  const author = row.author || '';
  const summary = row.summary || '';
  const out = [];
  for (const ind of ctx.clients?.industries || []) {
    for (const c of ind.clients) {
      const names = [c.name, ...(c.aliases || [])];
      if (names.some((n) => termIn(title, n) || termIn(author, n) || summary.split(n).length - 1 >= 2)) out.push(c.name);
    }
  }
  return out;
}

/**
 * @param row  已判定的文章（verdict、clients、title、summary、author…）
 * @returns [{ advertiser, isClient, industry }]，同一篇不重複
 */
export function advertisersOf(row, ctx, idx = clientIndex(ctx.clients)) {
  if (!LEDGER_VERDICTS.has(row.verdict)) return [];
  // 高層專訪只有標題帶專訪線索詞（專訪、談、揭密…）才進帳本；
  // 人工更正為高層專訪（row.manual）時相信人工判斷。
  // 「職稱＋客戶名」那條規則會把「黃仁勳不該當輝達執行長」這類新聞也標成高層專訪，不能當成企業出錢的證據
  // 2026-12-21 起依「明確才算」：規則判出的高層專訪多為記者寫的新聞（例：記者採訪技術長談合作），一律不進帳本，
  // 只有人工更正為高層專訪的才算企業出錢
  if (row.verdict === 'exec' && !row.manual) return [];
  const out = new Map();
  // 名單外企業沒有登記產業，用標題摘要比對到的產業主題代替
  const topic = (row.industries || [])[0] || null;
  const matched = new Set(row.clients || []);
  const lead = leadOrg(row.title);
  if (lead) {
    const client = [...matched].find((c) => lead.includes(c)) || [...idx.keys()].find((c) => lead.includes(c));
    if (client) out.set(client, { advertiser: client, isClient: true, industry: idx.get(client) || null });
    else out.set(canonical(lead), { advertiser: canonical(lead), isClient: false, industry: topic });
  } else {
    for (const c of prominentClients(row, ctx)) if (matched.has(c)) out.set(c, { advertiser: c, isClient: true, industry: idx.get(c) || null });
  }
  // 今周刊「XX 提供」：媒體自己標的出資者，標題沒點名企業時用它
  const sp = row.verdict === 'sponsored' ? sponsorOf(row.sponsor) : null;
  if (sp && !out.size) {
    const client = clientOfName(sp, ctx);
    if (client) out.set(client, { advertiser: client, isClient: true, industry: idx.get(client) || null });
    else out.set(sp, { advertiser: sp, isClient: false, industry: topic });
  }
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

const sponsorOf = (s) => {
  const c = canonical(s || '');
  return c && c !== '-' && c.length >= 2 ? c : null;
};

/** 名稱對應到客戶名單（名稱或別名出現在其中，例如「中信金控」→ 中信），取最長的命中 */
function clientOfName(name, ctx) {
  let best = null;
  for (const ind of ctx.clients?.industries || []) {
    for (const c of ind.clients) {
      const hit = [c.name, ...(c.aliases || [])].filter((n) => n && termIn(name, n)).sort((a, b) => b.length - a.length)[0];
      if (hit && (!best || hit.length > best.len)) best = { name: c.name, len: hit.length };
    }
  }
  return best?.name || null;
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
