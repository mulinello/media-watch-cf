// 廣告主歸戶：把一篇確定廣編／高層專訪對應到「哪家企業出的錢」。純函式，Workers 與測試共用。
// 來源有兩種：命中客戶名單的企業（is_client=1），以及作者欄的機構名（名單外，列為潛在客戶）。
import { authorKind, norm, termIn } from './classify.js';
import ADVERTISERS from '../../config/advertisers.json' with { type: 'json' };

const LEDGER_VERDICTS = new Set(['sponsored', 'exec']);
// 歸戶時去掉公司型態字尾，「台灣電力股份有限公司」與「台灣電力」算同一家
const SUFFIX = /(?:股份有限公司|有限公司|（股）公司|\(股\)公司|股份公司|公司)$/;
export const canonical = (s) => norm(s).replace(/^powered\s*by\s*/i, '').replace(SUFFIX, '').trim();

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

// 「台灣世界展望會董事長林啓峰」「永信東南亞總裁李芳信」：廣編標題點名的高層，前面的機構就是出錢的那家
const EXEC_ORG_CACHE = new Map();
/** 標題「機構＋職稱＋人名」的機構；找不到回 null */
export function execOrg(title, signals) {
  const titles = (signals?.execTitles || []).filter((t) => /^[\u4e00-\u9fff]+$/.test(t));
  if (!titles.length) return null;
  const k = titles.join('|');
  let re = EXEC_ORG_CACHE.get(k);
  if (!re) {
    re = new RegExp(`(?:^|[\\s，,、。：:；;｜|「」『』《》！？!?（）()])([\\u4e00-\\u9fffA-Za-z0-9&]{2,12}?)(?:${titles.sort((a, b) => b.length - a.length).join('|')})[\\u4e00-\\u9fff]{2,3}`);
    EXEC_ORG_CACHE.set(k, re);
  }
  const m = String(title || '').match(re);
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

// ---------- 名稱歸戶 ----------
// 比對用的鍵：去公司型態字尾、去空白、不分大小寫、台臺視為同字
const keyOf = (s) => canonical(s).replace(/臺/g, '台').replace(/\s+/g, '').toLowerCase();
// 「客戶名＋這些字」仍算同一家（中國信託銀行→中信、富邦產險→富邦）；其他後綴是另一家（新光保全≠新光金）
const SAME_GROUP_TAIL = /^(?:銀行|商銀|金控|金融控股|金融|集團|證券|投信|投顧|產險|人壽|保險|台灣|taiwan)$/;

// 常見姓氏：今周「XX 提供」欄偶爾是受訪者或作者本人的名字，不是出資企業
const SURNAMES = new Set(
  ('陳林黃張李王吳劉蔡楊許鄭謝郭洪曾邱廖賴周徐蘇葉莊呂江何蕭羅高潘簡朱鍾游彭詹胡施沈余盧梁趙顏柯翁魏孫戴范方宋鄧杜傅侯曹薛丁卓阮馬董温唐藍石蔣古紀姚連馮歐程湯黃田康姜白汪鄒尤巫鐘黎涂龔嚴韓袁金童陸夏柳凃邵錢伍倪溫于譚駱熊任甘秦顧毛章史官萬俞雷粘饒張')
);
const DOUBLE_SURNAMES = ['歐陽', '司馬', '上官', '諸葛', '張簡', '范姜', '徐辜'];
// 名字裡不太會出現、機構名常見的字
const ORG_CHARS = /[公司社局處署部院會館團校所廠店坊園銀控]/;
/** 看起來像個人姓名（陳大文、歐陽小明）；機構名不會只有姓＋兩個字 */
export function looksLikePerson(name) {
  const n = String(name || '').replace(/\s+/g, '');
  if (!/^[\u4e00-\u9fff]{2,4}$/.test(n) || ORG_CHARS.test(n)) return false;
  if (DOUBLE_SURNAMES.some((d) => n.startsWith(d))) return n.length >= 3;
  return SURNAMES.has(n[0]) && n.length === 3;
}

/** 別名表與客戶名單建成查詢索引；同一份設定只建一次 */
const IDX_CACHE = new WeakMap();
function nameIndex(ctx) {
  const book = ctx.advertisers || ADVERTISERS;
  const cacheKey = ctx.clients || book;
  let ix = IDX_CACHE.get(cacheKey);
  if (ix && ix.book === book) return ix;
  const clientKeys = new Map(); // 鍵 → 客戶名稱
  for (const ind of ctx.clients?.industries || []) {
    for (const c of ind.clients) for (const n of [c.name, ...(c.aliases || [])]) if (n) clientKeys.set(keyOf(n), c.name);
  }
  const alias = new Map(); // 鍵 → 顯示名稱
  const titleNames = []; // 標題裡出現就算點名的已知廣告主（別名表的名稱與別名）
  for (const [name, list] of Object.entries(book.aliases || {})) {
    for (const n of [name, ...list]) {
      alias.set(keyOf(n), name);
      if (n.length >= 2) titleNames.push([n, name]);
    }
  }
  const not = new Set((book.notAdvertisers || []).map(keyOf));
  ix = { book, clientKeys, clientList: [...clientKeys.entries()].sort((a, b) => b[0].length - a[0].length), alias, titleNames, not };
  IDX_CACHE.set(cacheKey, ix);
  return ix;
}

/**
 * 一個名稱 → 帳本上的廣告主：客戶名單優先（名稱、別名，或「客戶名＋銀行／金控…」），再查別名表，否則照原名。
 * 個人姓名、媒體自家活動、太短的名稱回 null。
 */
export function resolveAdvertiser(name, ctx, idx = clientIndex(ctx.clients)) {
  const display = canonical(name);
  const k = keyOf(display);
  if (k.length < 2 || display === '-') return null;
  const ix = nameIndex(ctx);
  if (ix.not.has(k) || looksLikePerson(display)) return null;
  const client = ix.clientKeys.get(k) || ix.clientList.find(([ck]) => k.startsWith(ck) && SAME_GROUP_TAIL.test(k.slice(ck.length)))?.[1];
  if (client) return { advertiser: client, isClient: true, industry: idx.get(client) || null };
  if (ix.alias.has(k)) return { advertiser: ix.alias.get(k), isClient: false, industry: null };
  return { advertiser: display, isClient: false, industry: null };
}

// 作者欄就是出資者的寫法：商周「Powered by X」、天下贊助徽章稿的作者欄（KPMG、沃醫學、茂德建設）
const POWERED = /^powered\s*by\s*/i;
const NOT_SPONSOR_AUTHOR = new Set(['sponsored-roster', 'sponsored-phrase', 'journalist', 'reprint', 'own-unit', 'team', 'none']);
/** 媒體自己標出的出資者（作者欄），沒有時回 null */
export function authorSponsor(row, ctx) {
  const a = norm(row.author);
  if (!a) return null;
  if (POWERED.test(a)) return a.replace(POWERED, '').trim() || null;
  const ak = authorKind(a, ctx);
  if (ak.kind === 'org-strong' || ak.kind === 'org-weak') return ak.part;
  // 有官方贊助徽章的稿件，作者欄不是記者、媒體單位或廣編名冊時，就是贊助單位
  if (row.badge && !NOT_SPONSOR_AUTHOR.has(ak.kind)) return a;
  return null;
}

/**
 * 一篇廣編只歸一個廣告主。依可信度依序取第一個認得出來的：
 * 1. 作者欄的出資者（Powered by、贊助徽章稿作者、機構署名） 2. 今周刊「XX 提供」
 * 3. 標題「X攜手」的 X 4. 標題、作者欄點名或摘要提到兩次的客戶 5. 標題提到別名表裡的已知廣告主
 * 6. 標題「機構＋董事長／總裁…＋人名」的機構
 * @param row  已判定的文章（verdict、clients、title、summary、author、sponsor、badge…）
 * @returns [{ advertiser, isClient, industry }]，只有一筆；認不出來時 advertiser 為空字串
 */
export function advertisersOf(row, ctx, idx = clientIndex(ctx.clients)) {
  if (!LEDGER_VERDICTS.has(row.verdict)) return [];
  // 規則判出的高層專訪多為記者寫的新聞，一律不進帳本；只有人工更正為高層專訪的才算企業出錢（2026-12-21）
  if (row.verdict === 'exec' && !row.manual) return [];
  // 名單外企業沒有登記產業，用標題摘要比對到的產業主題代替
  const topic = (row.industries || [])[0] || null;
  const pick = () => {
    const cands = [authorSponsor(row, ctx), row.verdict === 'sponsored' ? row.sponsor : null];
    for (const n of cands) {
      const r = n && resolveAdvertiser(n, ctx, idx);
      if (r) return r;
    }
    const matched = new Set(row.clients || []);
    const lead = leadOrg(row.title);
    if (lead) {
      const client = [...matched].find((c) => lead.includes(c)) || [...idx.keys()].find((c) => lead.includes(c));
      const r = client ? { advertiser: client, isClient: true, industry: idx.get(client) || null } : resolveAdvertiser(lead, ctx, idx);
      if (r) return r;
    }
    const c = prominentClients(row, ctx).find((x) => matched.has(x));
    if (c) return { advertiser: c, isClient: true, industry: idx.get(c) || null };
    const known = nameIndex(ctx).titleNames.find(([n]) => termIn(row.title || '', n));
    if (known) return resolveAdvertiser(known[1], ctx, idx);
    const exec = execOrg(row.title, ctx.signals);
    return exec ? resolveAdvertiser(exec, ctx, idx) : null;
  };
  const r = pick();
  // 認不出廣告主的廣編也記一筆（advertiser 為空字串），統計各家廣編總數才不會漏；廣告主清單會略過它
  if (!r) return [{ advertiser: '', isClient: false, industry: topic }];
  return [{ ...r, industry: r.industry || topic }];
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
