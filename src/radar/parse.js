// 產業雷達的解析：RSS／Atom、列表頁、文章頁。純函式，不連網。
import { decode, strip, meta, jsonLd } from '../core/parse.js';

const DATE_RE = /(?:20\d{2}|1\d{2})\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}/;

/** 看得出是日期、但不存在或在遠未來：回這個值。它不是 null，收錄期檢查會把它擋掉，不會當成「沒有日期」放行 */
export const BAD_DATE = 'invalid';
const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** 各種日期寫法轉 YYYY-MM-DD；民國年（115-12-17、115年12月17日）一併處理。認不出回 null，認得出但不合理回 BAD_DATE */
export function normDate(s) {
  if (!s) return null;
  const t = String(s).trim();
  let m = t.match(/(\d{2,4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/);
  if (m) {
    let y = Number(m[1]);
    if (y < 1911) y += 1911;
    return realDay(y, Number(m[2]), Number(m[3]));
  }
  // RFC 822（RSS pubDate）：先用字面的日、月、年驗真實曆日，Date.parse 會把 2 月 31 日默默改成 3 月
  m = t.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/);
  if (m && MON[m[2].toLowerCase()] && realDay(Number(m[3]), MON[m[2].toLowerCase()], Number(m[1])) === BAD_DATE) return BAD_DATE;
  const p = Date.parse(t);
  if (!Number.isNaN(p)) {
    const local = new Date(p + 8 * 3600e3);
    return realDay(local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate());
  }
  return null;
}

/** 擋掉不存在的日期（2 月 30 日）、2000 年前與兩天後以上的發布日期 */
function realDay(y, mo, d, now = Date.now()) {
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return BAD_DATE;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return BAD_DATE;
  if (dt.getTime() > now + 8 * 3600e3 + 2 * 86400e3) return BAD_DATE;
  return dt.toISOString().slice(0, 10);
}

const tagText = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  if (!m) return '';
  return decode(m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')).trim();
};

/** RSS 2.0 與 Atom */
export function parseFeed(xml) {
  const out = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    let url = tagText(b, 'link');
    if (!url) url = (b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || '';
    url = decode(url).trim();
    if (!/^https?:\/\//.test(url)) continue;
    out.push({
      url,
      title: strip(tagText(b, 'title')),
      date: normDate(tagText(b, 'pubDate') || tagText(b, 'published') || tagText(b, 'updated') || tagText(b, 'dc:date')),
      summary: strip(tagText(b, 'description') || tagText(b, 'summary')).slice(0, 400),
    });
  }
  return out;
}

/** 只留指定的查詢參數，去掉追蹤碼與每次列表都會變的參數，讓同一篇的網址固定 */
export function canonical(url, keepParams) {
  const u = new URL(url);
  u.hash = '';
  // 政府 RSS 常給 http 連結；一律改走 https（politeFetch 只允許 https）
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (keepParams) {
    const keep = new URLSearchParams();
    for (const k of keepParams) if (u.searchParams.has(k)) keep.set(k, u.searchParams.get(k));
    u.search = keep.toString();
  } else {
    for (const k of [...u.searchParams.keys()]) if (/^utm_|^fbclid$|^gclid$/.test(k)) u.searchParams.delete(k);
  }
  return u.toString();
}

/**
 * 列表頁：找出符合 pattern 的 <a>，標題取連結文字（或 title 屬性），
 * 日期取連結前後 300 字內最近的日期字樣。同一篇出現多次時取有標題的那一次。
 */
export function parseList(html, base, pattern, keepParams) {
  const re = new RegExp(pattern);
  const seen = new Map();
  const aRe = /<a\b([^>]*?)href\s*=\s*["']([^"']+)["']([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(html))) {
    const href = decode(m[2]);
    if (!re.test(href)) continue;
    let url;
    try {
      url = canonical(new URL(href, base).toString(), keepParams);
    } catch {
      continue;
    }
    if (!url.startsWith('https://')) continue;
    const attrs = m[1] + m[3];
    let title = strip(m[4]);
    const ta = attrs.match(/title\s*=\s*["']([^"']+)["']/i);
    if ((!title || title.length < 6) && ta) title = decode(ta[1]).trim();
    // 優先取連結文字裡的日期，再取後方，最後取前方
    const inside = strip(m[4]).match(DATE_RE);
    const date = normDate(inside?.[0] || nearest(html, m.index, aRe.lastIndex));
    title = title.replace(new RegExp(DATE_RE.source + '日?'), '').replace(/\s+/g, ' ').trim();
    const prev = seen.get(url);
    if (!prev || (!prev.title && title) || (title.length > prev.title.length && title.length < 120)) seen.set(url, { url, title: title.slice(0, 200), date: date || prev?.date || null });
  }
  return [...seen.values()];
}

// 日期只在同一個列表項目裡找：往後找到下一個連結或 </li>、</tr> 為止，往前找到上一個連結或 <li>、<tr> 為止
function nearest(html, start, end) {
  let after = html.slice(end, end + 300);
  const stop = after.search(/<\/li>|<\/tr>|<a[\s>]/i);
  if (stop >= 0) after = after.slice(0, stop);
  const a = strip(after).match(DATE_RE);
  if (a) return a[0];
  let before = html.slice(Math.max(0, start - 300), start);
  const cut = Math.max(...[...before.matchAll(/<\/a>|<li[\s>]|<tr[\s>]/gi)].map((m) => m.index + m[0].length), 0);
  before = before.slice(cut);
  const b = strip(before).match(new RegExp(DATE_RE.source, 'g'));
  return b ? b[b.length - 1] : null;
}

/**
 * 整理標題：去掉開頭的分隔符號，再去掉結尾的「 - 網站名」「｜網站名」。
 * 有些官網文章頁的 og:title 只有「 - E.SUN FHC」，整理後不足 6 字就回空字串，交給列表頁標題。
 */
export function cleanTitle(t, site = '') {
  let s = String(t || '').replace(/\s+/g, ' ').trim();
  // 開頭就是分隔符號（「 - E.SUN FHC」）表示文章名是空的，後面只剩網站名
  if (/^[-–—|｜:：·•]/.test(s)) return '';
  // 只去掉看得出是網站名的結尾：純英文品牌（E.SUN FHC）或與來源名稱相同，避免誤切「A - B 合作」這類標題
  const cut = s.match(/^(.*\S)\s*(?:\s[-–—|]\s|｜)\s*([^-–—|｜]{1,40})$/);
  if (cut && cut[1].length >= 6 && (/^[A-Za-z0-9 .&',]+$/.test(cut[2].trim()) || (site && cut[2].trim() === site))) s = cut[1].trim();
  return s.length >= 6 ? s : '';
}

/** 文章頁：標題、日期、內文節錄 */
export function parseDetail(html, maxChars = 1800) {
  const ld = jsonLd(html).find((x) => /Article|BlogPosting|Report|WebPage/.test([].concat(x?.['@type'] || []).join(','))) || null;
  const og = meta(html, 'og:title');
  const h1 = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
  const titleTag = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const title = cleanTitle([ld?.headline, og, h1, titleTag].map((x) => strip(x || '')).find((x) => cleanTitle(x)) || '').slice(0, 200);
  const dateRaw = ld?.datePublished || meta(html, 'article:published_time') || meta(html, 'pubdate') || meta(html, 'date') || null;
  let body = html
    .replace(/<(script|style|noscript|svg|nav|header|footer|form|aside)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const main = body.match(/<article\b[\s\S]*?<\/article>/i)?.[0] || body.match(/<main\b[\s\S]*?<\/main>/i)?.[0];
  if (main) body = main;
  else {
    // 沒有 article／main：從 h1 之後開始，略過頁首選單
    const at = body.search(/<h1[\s>]/i);
    if (at > 0) body = body.slice(at);
  }
  const text = strip(body.replace(/<\/(p|div|li|h\d|br|tr)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n'))
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  const date = normDate(dateRaw) || normDate(text.slice(0, 600).match(DATE_RE)?.[0]);
  return { title, date, text: text.slice(0, maxChars), description: strip(meta(html, 'og:description') || meta(html, 'description') || '').slice(0, 300) };
}
