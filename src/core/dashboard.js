// 總覽儀表板：期間內的廣編量、每日趨勢、各家分布、廣告主排行、產業分布。純函式，Workers 與測試共用。
// 來源是 ledger（永久保存，一篇對多家廣告主時有多列），篇數一律以 article_id 去重。
// 日期用刊出日；收錄開始前的刊出日只有回補的舊文，前端會標示「不完整」。

const DAY = 86400e3;
const UNKNOWN_IND = '未分類';
const tpe = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
export const dayOfRow = (r) => String(r.date || `${r.month}-01`).slice(0, 10);

/** 近 days 天的起訖（台北日期）與前一期 */
export function dashRange(days, now = Date.now()) {
  const to = tpe(now);
  const from = tpe(now - (days - 1) * DAY);
  const prevTo = tpe(now - days * DAY);
  const prevFrom = tpe(now - (2 * days - 1) * DAY);
  return { from, to, prevFrom, prevTo, days };
}

/** 指定起訖（台北日期，已驗證）的期間；前一期取等長的前一段 */
export function rangeBetween(from, to) {
  const f = Date.parse(`${from}T00:00:00Z`);
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - f) / DAY) + 1;
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  return { from, to, prevFrom: iso(f - days * DAY), prevTo: iso(f - DAY), days };
}

/** 長期間用週為單位，柱子才不會細到看不見 */
export const bucketOf = (days) => (days > 60 ? 'week' : 'day');

// 週一為一週開始
function weekStart(d) {
  const t = Date.parse(`${d}T00:00:00Z`);
  const wd = (new Date(t).getUTCDay() + 6) % 7;
  return new Date(t - wd * DAY).toISOString().slice(0, 10);
}

/**
 * rows: 期間＋前一期的帳本列 [{ article_id, advertiser, is_client, industry, source, verdict, date, month }]
 * advertisersAll: 全庫每家廣告主的首末出現日 [{ advertiser, is_client, first, last }]
 * coverageStart: 系統開始收錄的日期（台北日期字串）
 */
export function buildDashboard({ rows, advertisersAll = [], range, sourceIds = [], coverageStart = null, now = Date.now() }) {
  const bucket = bucketOf(range.days);
  const keyOf = (d) => (bucket === 'week' ? weekStart(d) : d);
  const inCur = (d) => d >= range.from && d <= range.to;
  const inPrev = (d) => d >= range.prevFrom && d <= range.prevTo;

  const cur = { sponsored: new Set(), exec: new Set(), unidentified: new Set() };
  const prev = { sponsored: new Set(), exec: new Set() };
  const series = new Map(); // key -> { source -> Set(article) }
  const per = new Map(sourceIds.map((s) => [s, { sponsored: new Set(), exec: new Set() }]));
  const adv = new Map();
  const ind = new Map();
  const advPrev = new Set();

  for (const r of rows) {
    const d = dayOfRow(r);
    const kind = r.verdict === 'exec' ? 'exec' : 'sponsored';
    if (inPrev(d)) {
      prev[kind].add(r.article_id);
      if (r.advertiser) advPrev.add(r.advertiser);
      continue;
    }
    if (!inCur(d)) continue;
    cur[kind].add(r.article_id);
    if (!per.has(r.source)) per.set(r.source, { sponsored: new Set(), exec: new Set() });
    per.get(r.source)[kind].add(r.article_id);
    if (kind === 'sponsored') {
      const k = keyOf(d);
      if (!series.has(k)) series.set(k, new Map());
      const m = series.get(k);
      if (!m.has(r.source)) m.set(r.source, new Set());
      m.get(r.source).add(r.article_id);
    }
    if (!r.advertiser) cur.unidentified.add(r.article_id);
    else {
      const a = adv.get(r.advertiser) || { name: r.advertiser, isClient: false, industry: null, ids: new Set(), sources: new Set(), bySource: {} };
      if (!a.ids.has(r.article_id)) a.bySource[r.source] = (a.bySource[r.source] || 0) + 1;
      a.isClient = a.isClient || !!r.is_client;
      a.industry = a.industry || r.industry || null;
      a.ids.add(r.article_id);
      a.sources.add(r.source);
      adv.set(r.advertiser, a);
    }
    const name = r.industry || UNKNOWN_IND;
    if (!ind.has(name)) ind.set(name, new Set());
    ind.get(name).add(r.article_id);
  }

  // 時間軸補滿空白日（週），柱狀圖才看得出「沒有」和「沒資料」的差別
  const keys = [];
  const step = bucket === 'week' ? 7 : 1;
  for (let t = Date.parse(`${keyOf(range.from)}T00:00:00Z`); t <= Date.parse(`${range.to}T00:00:00Z`); t += step * DAY) keys.push(new Date(t).toISOString().slice(0, 10));
  const timeline = keys.map((k) => {
    const m = series.get(k) || new Map();
    const bySource = Object.fromEntries(sourceIds.map((s) => [s, m.get(s)?.size || 0]));
    const end = bucket === 'week' ? tpe(Date.parse(`${k}T00:00:00Z`) + 6 * DAY - 8 * 3600e3) : k;
    return { key: k, end, bySource, total: Object.values(bySource).reduce((a, b) => a + b, 0), partial: !!coverageStart && end < coverageStart };
  });

  const advertisers = [...adv.values()]
    .map((a) => ({ name: a.name, isClient: a.isClient, industry: a.industry, articles: a.ids.size, sources: [...a.sources].sort(), bySource: a.bySource }))
    .sort((x, y) => y.articles - x.articles || x.name.localeCompare(y.name, 'zh-Hant'));

  const today = tpe(now);
  const activeCut = tpe(now - 14 * DAY);
  const firstOf = new Map(advertisersAll.map((a) => [a.advertiser, String(a.first || '').slice(0, 10)]));
  const active = advertisersAll.filter((a) => String(a.last || '').slice(0, 10) >= activeCut && String(a.last || '').slice(0, 10) <= today).length;
  // 收錄開始晚於期間起點時，每家都像「新進」，不給這個數字
  const newcomers = coverageStart && coverageStart > range.from ? null : advertisers.filter((a) => (firstOf.get(a.name) || '') >= range.from).length;
  // 前一期整段都在收錄開始之後才有比較意義
  const comparable = !!coverageStart && coverageStart <= range.prevFrom;

  return {
    range: { ...range, bucket, coverageStart, comparable },
    kpi: {
      sponsored: { value: cur.sponsored.size, prev: comparable ? prev.sponsored.size : null },
      exec: { value: cur.exec.size, prev: comparable ? prev.exec.size : null },
      advertisers: { value: advertisers.length, prev: comparable ? advPrev.size : null, clients: advertisers.filter((a) => a.isClient).length, outside: advertisers.filter((a) => !a.isClient).length, newcomers },
      activeCampaigns: { value: active },
      unidentified: { value: cur.unidentified.size, share: cur.sponsored.size + cur.exec.size ? cur.unidentified.size / new Set([...cur.sponsored, ...cur.exec]).size : 0 },
    },
    timeline,
    sources: sourceIds.map((s) => ({ id: s, sponsored: per.get(s)?.sponsored.size || 0, exec: per.get(s)?.exec.size || 0 })),
    advertisers: advertisers.slice(0, 12),
    advertiserCount: advertisers.length,
    industries: [...ind.entries()]
      .map(([name, ids]) => ({ name, articles: ids.size }))
      .sort((x, y) => (x.name === UNKNOWN_IND) - (y.name === UNKNOWN_IND) || y.articles - x.articles),
  };
}

/**
 * 檔期時間軸：期間內有文章的檔期（進行中優先，再依結束日新到舊），最多 limit 檔。
 * campaigns 來自 campaignsByAdvertiser（core/campaigns.js），這裡只裁切與攤平。
 */
export function timelineCampaigns(byAdvertiser, range, limit = 15) {
  const out = [];
  for (const a of byAdvertiser) {
    for (const c of a.campaigns) {
      if (c.end < range.from) continue;
      out.push({ advertiser: a.name, isClient: a.isClient, start: c.start, end: c.end, n: c.n, exec: c.exec, bySource: c.bySource, theme: c.theme, active: c.active });
    }
  }
  out.sort((x, y) => y.active - x.active || y.end.localeCompare(x.end) || y.n - x.n);
  return { total: out.length, items: out.slice(0, limit) };
}
