// 檔期推估：把同一廣告主的帳本列依刊出日串成「檔期」。純函式，Workers 與測試共用。
// 規則：相鄰兩篇相隔不超過 gapDays 算同一檔；最後一篇在 activeDays 內標「進行中」。
// 只看得到五家競媒的數位廣編，走期以刊出日推估，金額無從得知。

const DAY = 86400e3;
// 帳本 date 可能是完整時間或缺漏；缺漏時用月份第一天，並標為日期不精確
export const dayOf = (r) => String(r.date || `${r.month}-01`).slice(0, 10);
const ts = (d) => Date.parse(`${d}T00:00:00+08:00`);

// 標題常見的系列標記：【系列名】、〈系列名〉、「系列名｜」開頭
const BRACKET = /[【〔［[]([^】〕］\]]{2,20})[】〕］\]]/g;
const PREFIX = /^([^｜|：:]{2,16})[｜|：:]/;
// 不構成主題的字：媒體與廣編慣用語、虛詞
const STOP = new Set(
  '廣編 企劃 專題 特輯 特別 報導 贊助 合作 提供 製作 品牌 專區 專輯 系列 精選 獨家 最新 台灣 臺灣 我們 如何 什麼 為何 為什麼 一起 不是 就是 還是 可以 成為 打造 推出 攜手 帶領 帶動 透過 以及 這個 那個 他們 自己 未來 全新 首度 今年 明年 年度'.split(' ')
);

/** 從標題抽系列名：括號或分隔號前綴，出現 2 次以上才算 */
function seriesOf(titles) {
  const cnt = new Map();
  for (const t of titles) {
    const seen = new Set();
    for (const m of t.matchAll(BRACKET)) seen.add(m[1].trim());
    const p = t.match(PREFIX);
    if (p) seen.add(p[1].trim());
    for (const s of seen) cnt.set(s, (cnt.get(s) || 0) + 1);
  }
  const best = [...cnt.entries()].filter(([s, n]) => n >= 2 && !STOP.has(s)).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0];
  return best ? best[0] : null;
}

// a 的結尾接 b 的開頭（「半導體綠」與「綠色製造」），是同一句被切成兩段
const overlaps = (a, b) => [...Array(Math.min(a.length, b.length) - 1).keys()].some((i) => a.endsWith(b.slice(0, i + 1)));

/** 標題共同關鍵字：中文 2–4 字片段與英數詞，出現在一半以上標題（至少 2 篇）；去掉廣告主名與慣用語 */
function keywordsOf(titles, advertiser, max = 3) {
  if (titles.length < 2) return [];
  const df = new Map();
  for (const t of titles) {
    const grams = new Set();
    for (const run of t.match(/[一-鿿]{2,}/g) || []) {
      for (let n = 2; n <= 4; n++) for (let i = 0; i + n <= run.length; i++) grams.add(run.slice(i, i + n));
    }
    for (const w of t.match(/[A-Za-z][A-Za-z0-9+.-]{1,20}/g) || []) grams.add(w.toUpperCase());
    for (const g of grams) df.set(g, (df.get(g) || 0) + 1);
  }
  const need = Math.max(2, Math.ceil(titles.length / 2));
  const adv = String(advertiser || '');
  const cand = [...df.entries()]
    .filter(([g, n]) => n >= need && !STOP.has(g) && !(adv && (adv.includes(g) || g.includes(adv))))
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  // 長片段優先：「永續金融」入選後，「永續」「金融」就不再列
  const out = [];
  for (const [g] of cand) {
    if (out.some((k) => k.includes(g) || g.includes(k) || overlaps(k, g) || overlaps(g, k))) continue;
    out.push(g);
    if (out.length >= max) break;
  }
  return out;
}

/** 檔期主題：系列名優先，其次標題共同關鍵字；都沒有就用第一篇標題 */
export function themeOf(titles, advertiser) {
  const clean = titles.map((t) => String(t || '').trim()).filter(Boolean);
  const series = seriesOf(clean);
  if (series) return { theme: series, basis: 'series' };
  // 先把廣告主名從標題挖掉再切字詞，避免切出「達執行長」這種跨名稱的片段
  const adv = String(advertiser || '');
  const kw = keywordsOf(adv.length >= 2 ? clean.map((t) => t.split(adv).join(' ')) : clean, advertiser);
  if (kw.length) return { theme: kw.join('・'), basis: 'keywords' };
  return { theme: clean[0] ? clean[0].slice(0, 40) : '', basis: 'title' };
}

/**
 * 單一廣告主的帳本列 → 檔期（新到舊）。
 * rows: [{ source, verdict, date, month, title, url }]
 */
export function campaignsOf(rows, { advertiser = '', gapDays = 21, activeDays = 14, now = Date.now() } = {}) {
  const items = rows
    .map((r) => ({ ...r, day: dayOf(r), approx: !r.date }))
    .filter((r) => !Number.isNaN(ts(r.day)))
    .sort((a, b) => a.day.localeCompare(b.day));
  const groups = [];
  for (const r of items) {
    const g = groups[groups.length - 1];
    if (g && ts(r.day) - ts(g[g.length - 1].day) <= gapDays * DAY) g.push(r);
    else groups.push([r]);
  }
  const today = new Date(now + 8 * 3600e3).toISOString().slice(0, 10);
  return groups
    .map((g) => {
      const start = g[0].day;
      const end = g[g.length - 1].day;
      const bySource = {};
      for (const r of g) bySource[r.source] = (bySource[r.source] || 0) + 1;
      const { theme, basis } = themeOf(
        g.map((r) => r.title),
        advertiser
      );
      return {
        start,
        end,
        days: Math.round((ts(end) - ts(start)) / DAY) + 1,
        n: g.length,
        bySource,
        exec: g.filter((r) => r.verdict === 'exec').length,
        theme,
        themeBasis: basis,
        approx: g.some((r) => r.approx),
        active: ts(today) - ts(end) <= activeDays * DAY,
        articles: g.map((r) => ({ source: r.source, verdict: r.verdict, day: r.day, title: r.title, url: r.url })).reverse(),
      };
    })
    .reverse();
}

/**
 * 多家廣告主的帳本列 → 每家的檔期。未辨識廣告主（空字串）的列略過。
 * rows: [{ advertiser, is_client, industry, source, verdict, date, month, title, url }]
 */
export function campaignsByAdvertiser(rows, opts = {}) {
  const by = new Map();
  for (const r of rows) {
    if (!r.advertiser) continue;
    let a = by.get(r.advertiser);
    if (!a) by.set(r.advertiser, (a = { name: r.advertiser, isClient: false, industry: null, rows: [] }));
    a.isClient = a.isClient || !!r.is_client;
    a.industry = a.industry || r.industry || null;
    a.rows.push(r);
  }
  return [...by.values()].map(({ rows: rs, ...a }) => ({ ...a, campaigns: campaignsOf(rs, { ...opts, advertiser: a.name }) }));
}
