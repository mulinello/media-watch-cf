// 全文搜尋：中文雙字切詞＋英數單字，配合 D1 的 FTS5（unicode61）。純函式，Workers 與測試共用。
// 初版取自多人使用版 WIP（commit 0411e4c），2026-12-18 補排除專用查詢、rowid 雜湊、廣告主與客戶部分比對。
//
// 為什麼不用 FTS5 內建 trigram：兩個字的企業名（全聯、台電、國泰）佔大宗，trigram 查不到。
// 為什麼不用 LIKE：每次搜尋要掃全表，D1 免費方案每日讀取列數有上限。

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
// 一段連續的中文、或一段連續的英數（含 & . - 連接的品牌名拆成單字）
const RUN = /[\u3400-\u9fff\uf900-\ufaff]+|[A-Za-z0-9]+/g;

/** 全形英數轉半形、英文轉小寫、台→臺不轉（媒體混用，兩種都保留原字） */
export function fold(s) {
  return String(s || '')
    .replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .toLowerCase();
}

/** 一段文字 → 索引詞（空白分隔）。中文每段產生相鄰雙字；單一中文字保留原字 */
export function tokens(text) {
  const out = [];
  for (const run of fold(text).match(RUN) || []) {
    if (!CJK.test(run[0])) {
      out.push(run);
      continue;
    }
    if (run.length === 1) out.push(run);
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
  }
  return out;
}

/** 文章 → 要索引的文字：標題、摘要、作者、判定依據、產業、客戶、廣告主 */
export function indexText(a) {
  const adv = (a.advertisers || []).map((x) => x.advertiser || x).filter(Boolean);
  return tokens([a.title, a.summary, a.author, ...(a.industries || []), ...(a.clients || []), ...adv].filter(Boolean).join('\n')).join(' ');
}

/**
 * 使用者輸入 → { match, likes, terms, excludes }
 *   空白分隔＝全部都要有；"引號" 內當一整段；前面加 - 表示排除；OR 表示其一即可（只支援詞與詞之間）
 *   match：FTS5 MATCH 語法；likes：單一中文字無法用雙字索引，改用 LIKE 比對標題摘要
 *   terms：給前端標示命中位置
 */
export function parseQuery(input) {
  const raw = fold(input).slice(0, 200);
  const parts = [];
  const re = /(-?)"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(raw))) {
    if (m[2] != null) parts.push({ neg: m[1] === '-', text: m[2] });
    else if (m[3] === 'or') parts.push({ or: true });
    else if (m[3].startsWith('-') && m[3].length > 1) parts.push({ neg: true, text: m[3].slice(1) });
    else parts.push({ neg: false, text: m[3] });
  }
  const groups = []; // 每組內為 OR，組與組之間為 AND
  const excludes = [];
  const likes = [];
  const notLikes = [];
  const terms = [];
  let joinNext = false;
  for (const p of parts) {
    if (p.or) {
      joinNext = groups.length > 0;
      continue;
    }
    const tk = tokens(p.text);
    if (!tk.length) continue;
    // 單一中文字（例：「酒」）沒有雙字可比，改 LIKE
    if (tk.length === 1 && CJK.test(tk[0]) && tk[0].length === 1) {
      if (p.neg) notLikes.push(tk[0]);
      else likes.push(tk[0]), terms.push(tk[0]);
      joinNext = false;
      continue;
    }
    const phrase = `"${tk.join(' ')}"`;
    if (p.neg) {
      excludes.push(phrase);
      joinNext = false;
      continue;
    }
    terms.push(p.text.trim());
    if (joinNext) groups[groups.length - 1].push(phrase);
    else groups.push([phrase]);
    joinNext = false;
  }
  let match = groups.map((g) => (g.length > 1 ? `(${g.join(' OR ')})` : g[0])).join(' AND ');
  // 只有排除詞時 FTS5 不接受「NOT x」開頭，改由 SQL 用 NOT IN 排除
  let notMatch = '';
  if (excludes.length) {
    if (match) match += excludes.map((x) => ` NOT ${x}`).join('');
    else notMatch = excludes.join(' OR ');
  }
  return { match, notMatch, likes, notLikes, terms, excludes: excludes.length };
}

// ---------- rowid 與內容雜湊 ----------
function fnv(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
/** 文章 id → FTS rowid（48 位元整數）。十萬篇的碰撞機率約十萬分之二，碰撞時只會讓其中一篇索引被覆蓋 */
export const ftsRowid = (id) => fnv(String(id), 2166136261) * 65536 + (fnv(String(id), 33554467) & 0xffff);
/** 索引內容雜湊：內容沒變就不重寫索引 */
export const textHash = (text) => fnv(text, 2166136261).toString(36) + fnv(text, 33554467).toString(36);

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const VERDICTS = ['sponsored', 'exec', 'suspect', 'editorial'];

/**
 * 查詢參數 → 正規化的篩選條件（不合法的值丟掉，不報錯）
 * @param sp URLSearchParams
 */
export function parseFilters(sp, sourceIds) {
  const list = (k, allow) => (sp.get(k) || '').split(',').map((x) => x.trim()).filter((x) => x && (!allow || allow.includes(x))).slice(0, 20);
  const day = (k) => (DAY_RE.test(sp.get(k) || '') ? sp.get(k) : null);
  let from = day('from');
  let to = day('to');
  if (from && to && from > to) [from, to] = [to, from];
  const sort = ['date', 'score'].includes(sp.get('sort')) ? sp.get('sort') : 'date';
  return {
    q: (sp.get('q') || '').slice(0, 200),
    sources: list('source', sourceIds),
    verdicts: list('verdict', VERDICTS),
    industries: list('industry').map((x) => x.slice(0, 20)),
    client: (sp.get('client') || '').slice(0, 40),
    advertiser: (sp.get('advertiser') || '').slice(0, 60),
    author: (sp.get('author') || '').slice(0, 60),
    from,
    to,
    corrected: sp.get('corrected') === '1',
    sort,
    page: Math.min(Math.max(Number(sp.get('page')) || 1, 1), 50),
    size: Math.min(Math.max(Number(sp.get('size')) || 50, 10), 200),
  };
}

/**
 * 篩選條件 → SQL WHERE 片段與參數（全部參數綁定）。
 * 日期以文章日期為準，沒有日期的用第一次看到的日期。
 */
const likeOf = (v) => `%${String(v).replace(/[\\%_]/g, (c) => '\\' + c)}%`;

export function buildWhere(f, q) {
  const where = [];
  const args = [];
  if (q.match) {
    where.push('a.id IN (SELECT id FROM articles_fts WHERE articles_fts MATCH ?)');
    args.push(q.match);
  }
  if (q.notMatch) {
    where.push('a.id NOT IN (SELECT id FROM articles_fts WHERE articles_fts MATCH ?)');
    args.push(q.notMatch);
  }
  for (const ch of q.likes || []) {
    where.push("(a.title LIKE ? ESCAPE '\\' OR a.summary LIKE ? ESCAPE '\\')");
    args.push(likeOf(ch), likeOf(ch));
  }
  for (const ch of q.notLikes || []) {
    where.push("NOT (a.title LIKE ? ESCAPE '\\' OR a.summary LIKE ? ESCAPE '\\')");
    args.push(likeOf(ch), likeOf(ch));
  }
  const inList = (col, vals) => {
    if (!vals.length) return;
    where.push(`${col} IN (${vals.map(() => '?').join(',')})`);
    args.push(...vals);
  };
  inList('a.source', f.sources);
  inList('a.verdict', f.verdicts);
  if (f.industries.length) {
    where.push(`EXISTS (SELECT 1 FROM json_each(a.industries) j WHERE j.value IN (${f.industries.map(() => '?').join(',')}))`);
    args.push(...f.industries);
  }
  // 客戶、廣告主用部分比對：輸入「國泰」也找得到國泰金控、國泰人壽
  if (f.client) {
    where.push("EXISTS (SELECT 1 FROM json_each(a.clients) j WHERE j.value LIKE ? ESCAPE '\\')");
    args.push(likeOf(f.client));
  }
  if (f.advertiser) {
    where.push("a.id IN (SELECT article_id FROM ledger WHERE advertiser LIKE ? ESCAPE '\\' UNION SELECT article_id FROM overrides WHERE advertiser LIKE ? ESCAPE '\\')");
    args.push(likeOf(f.advertiser), likeOf(f.advertiser));
  }
  if (f.author) {
    where.push('a.author = ?');
    args.push(f.author);
  }
  const day = "substr(COALESCE(a.date, a.first_seen), 1, 10)";
  if (f.from) where.push(`${day} >= ?`), args.push(f.from);
  if (f.to) where.push(`${day} <= ?`), args.push(f.to);
  if (f.idEq) where.push('a.id = ?'), args.push(f.idEq);
  if (f.corrected) where.push('a.id IN (SELECT article_id FROM overrides)');
  return { sql: where.length ? where.join(' AND ') : '1=1', args };
}

/** 排序：日期新到舊（預設）或判定分數高到低 */
export function orderBy(f) {
  if (f.sort === 'score') return 'a.score DESC, COALESCE(a.date, a.first_seen) DESC';
  return 'COALESCE(a.date, a.first_seen) DESC';
}
