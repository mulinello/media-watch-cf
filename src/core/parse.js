// HTML／XML 解析：純函式。只用正規表示式，不載入 DOM 套件，控制 CPU 與打包大小。
import { norm } from './classify.js';

export const decode = (s) =>
  (s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));

export const strip = (s) =>
  norm(decode((s || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')));

export const meta = (html, key) => {
  const re = new RegExp(`<meta[^>]+(?:name|property)=["']${key}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0];
  return tag ? decode(tag.match(/content=["']([^"']*)["']/i)?.[1] || '') : '';
};

export function jsonLd(html) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1].trim());
      const flat = (x) => (Array.isArray(x) ? x.flatMap(flat) : x && x['@graph'] ? flat(x['@graph']) : [x]);
      out.push(...flat(j));
    } catch {
      /* 壞掉的 JSON-LD 略過 */
    }
  }
  return out;
}
const ldArticle = (html) => jsonLd(html).find((x) => /Article|NewsArticle|BlogPosting|Report/.test([].concat(x?.['@type'] || []).join(',')));
const authorName = (a) =>
  [].concat(a || []).map((x) => (typeof x === 'string' ? x : x?.name)).filter(Boolean).join(', ');
const authorUrl = (a) => [].concat(a || []).map((x) => (typeof x === 'object' ? x?.url : '')).find(Boolean) || '';

/** 官方徽章：只看 h1 前後的區塊，避免側欄推薦文章的「贊助」標籤污染 */
export function detectBadge(html, source, signals) {
  if (source === 'bw') {
    const v =
      html.match(/id=["']gtm_isAD["'][^>]*value=["'](\w)["']/i)?.[1] ||
      html.match(/value=["'](\w)["'][^>]*id=["']gtm_isAD["']/i)?.[1];
    if (v === 'Y') return 'gtm_isAD=Y';
  }
  const h1 = html.search(/<h1[\s>]/i);
  if (h1 < 0) return null;
  const zone = html.slice(Math.max(0, h1 - 3000), h1 + 3000);
  if (source === 'cw') {
    const m = zone.match(/class=["'][^"']*advertorial-type[^"']*["'][^>]*>\s*([^<]{1,20})</i);
    if (m && signals.badgeWords.some((w) => m[1].includes(w))) return `天下徽章：${norm(m[1])}`;
  }
  const re = new RegExp(
    `<([a-z0-9]+)[^>]*class=["'][^"']*(?:${signals.badgeClassPattern})[^"']*["'][^>]*>([\\s\\S]{0,120}?)</\\1>`,
    'gi'
  );
  for (const m of zone.matchAll(re)) {
    const text = strip(m[2]);
    if (text && text.length <= 20 && signals.badgeWords.some((w) => text.includes(w))) return `徽章：${text}`;
  }
  return null;
}

/** 天下文章頁沒有 JSON-LD 作者，署名是 h1 之後第一個 /author/{id} 連結 */
export function cwByline(html) {
  const h1 = html.search(/<h1[\s>]/i);
  const zone = h1 >= 0 ? html.slice(h1, h1 + 20000) : html;
  const names = [];
  for (const m of zone.matchAll(/href=["'](?:https?:\/\/www\.cw\.com\.tw)?\/author\/(\d+)["'][^>]*>([\s\S]{0,80}?)<\/a>/gi)) {
    const n = strip(m[2]);
    if (n && !names.includes(n)) names.push(n);
    if (names.length >= 4) break;
  }
  return names.join('、');
}

// 今周刊文章頁作者旁的「XX 提供」欄（context__info-item--source）。廣編由整合傳播企劃製作署名，
// 真正出資的企業寫在這一欄；自家攝影、圖庫不算。沒有時回 '-'，代表讀過、不必再讀
const BT_SOURCE = /context__info-item--source["'][^>]*>([^<]{1,80})</i;
const NOT_SPONSOR = /今周刊|今周|攝影|編輯|記者|圖庫|示意|AI ?生成|Shutterstock|Getty|達志|美聯社|路透|法新社|Unsplash|Pexels|Pixabay|Freepik|iStock|Canva/i;
export const BT_SOURCE_DONE = /context__info-item--source[^>]*>[^<]*</i;
export function btSponsor(html) {
  const m = String(html || '').match(BT_SOURCE);
  if (!m) return '-';
  const s = norm(decode(m[1]))
    .replace(/^(圖|圖片|照片|資料)?(來源|提供)[：:／/]\s*/, '')
    .replace(/\s*提供$/, '')
    .trim();
  return !s || s.length > 40 || NOT_SPONSOR.test(s) ? '-' : s;
}

/** 只取作者與作者頁（讀完 head 時判斷要不要續讀內文用，比整份 parseArticle 省 CPU） */
export function headAuthor(html) {
  const ld = ldArticle(html) || {};
  return { author: norm(authorName(ld.author)) || meta(html, 'author') || meta(html, 'article:author'), authorUrl: authorUrl(ld.author) };
}

export function parseArticle(html, source, signals) {
  const ld = ldArticle(html) || {};
  const title =
    norm(decode(ld.headline || '')) || strip(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]) || meta(html, 'og:title');
  let author = norm(authorName(ld.author)) || meta(html, 'author') || meta(html, 'article:author');
  if (source === 'cw' && (!author || /天下雜誌/.test(author))) author = cwByline(html) || author;
  const date =
    ld.datePublished ||
    meta(html, 'article:published_time') ||
    meta(html, 'pubdate') ||
    meta(html, 'publish-date') ||
    html.match(/<time[^>]+datetime=["']([^"']+)["']/i)?.[1] ||
    null;
  const summary = norm(ld.description || meta(html, 'og:description') || meta(html, 'description')).slice(0, 300);
  // 內文：JSON-LD articleBody → <article> → 標題後 15,000 字（只在續讀過內文時才會有）
  const h1At = html.search(/<\/h1>/i);
  const bodyRaw = ld.articleBody || html.match(/<article[\s\S]*?<\/article>/i)?.[0] || (h1At >= 0 ? html.slice(h1At, h1At + 15000) : '');
  const body = strip(bodyRaw).slice(0, 20000);
  const aUrl = authorUrl(ld.author);
  return {
    title,
    author,
    authorUrl: aUrl,
    date,
    summary,
    badge: detectBadge(html, source, signals),
    bodyMarks: signals.bodyMarks.filter((m) => body.includes(m)),
    ...(source === 'bt' ? { sponsor: btSponsor(html) } : {}),
  };
}

/** sitemap／news sitemap：回傳 [{url, title, date}] */
export function parseSitemap(xml) {
  const out = [];
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = decode(m[1].match(/<loc>([^<]+)<\/loc>/)?.[1] || '').trim();
    if (!loc) continue;
    out.push({
      url: loc,
      title: norm(decode(m[1].match(/<news:title>([\s\S]*?)<\/news:title>/)?.[1] || '')),
      date: m[1].match(/<news:publication_date>([^<]+)</)?.[1] || m[1].match(/<lastmod>([^<]+)</)?.[1] || null,
    });
  }
  return out;
}

export const absLinks = (html, base, re) => {
  const out = new Set();
  for (const m of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
    try {
      const u = new URL(decode(m[1]), base).href;
      if (re.test(u)) out.add(u.split('#')[0]);
    } catch {
      /* 壞網址略過 */
    }
  }
  return [...out];
};

/** 判斷回應是不是 Cloudflare 等防護的挑戰頁，而不是真的文章 */
export function isChallenge(status, headers, text) {
  if (headers?.get?.('cf-mitigated') === 'challenge') return true;
  if ((status === 403 || status === 503) && /Just a moment|cf-chl|challenge-platform|Attention Required/i.test(text || '')) return true;
  return false;
}
