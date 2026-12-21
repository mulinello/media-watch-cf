import { csvCell } from './csv.js';
// 競媒統計：指定期間內，各家媒體的廣編數、廣告主與產業分布。純函式，Workers 與測試共用。
// 來源是 ledger（永久保存）。一篇文章可能對應多個廣告主，所以「篇數」一律以 article_id 去重。

const UNKNOWN_IND = '未分類';
const GAP_DAYS = 21; // 與檔期推估（campaigns.js）相同：同一廣告主相隔 21 天內算同一檔

/** 同一廣告主的刊出日 → 檔數 */
export function countCampaigns(days, gap = GAP_DAYS) {
  let n = 0;
  let last = null;
  for (const d of [...new Set(days)].filter(Boolean).sort()) {
    const t = Date.parse(`${d}T00:00:00Z`);
    if (Number.isNaN(t)) continue;
    if (last === null || t - last > gap * 86400e3) n++;
    last = t;
  }
  return n;
}

/** rows: [{ article_id, advertiser, is_client, industry, source, verdict, day }] */
export function summarizeStats(rows, sourceIds = []) {
  const blank = () => ({ articles: new Set(), sponsored: new Set(), exec: new Set(), unidentified: new Set(), adv: new Map(), ind: new Map() });
  const all = blank();
  const per = new Map(sourceIds.map((s) => [s, blank()]));
  for (const r of rows) {
    if (!per.has(r.source)) per.set(r.source, blank());
    for (const b of [all, per.get(r.source)]) {
      b.articles.add(r.article_id);
      (r.verdict === 'exec' ? b.exec : b.sponsored).add(r.article_id);
      if (!r.advertiser) b.unidentified.add(r.article_id);
      else {
        const a = b.adv.get(r.advertiser) || { name: r.advertiser, isClient: false, industry: null, ids: new Set(), sources: new Set(), days: [] };
        a.isClient = a.isClient || !!r.is_client;
        a.industry = a.industry || r.industry || null;
        a.ids.add(r.article_id);
        a.sources.add(r.source);
        if (r.day) a.days.push(String(r.day).slice(0, 10));
        b.adv.set(r.advertiser, a);
      }
      const ind = r.industry || UNKNOWN_IND;
      const s = b.ind.get(ind) || new Set();
      s.add(r.article_id);
      b.ind.set(ind, s);
    }
  }
  const out = (b) => {
    const advertisers = [...b.adv.values()]
      .map((a) => ({ name: a.name, isClient: a.isClient, industry: a.industry, articles: a.ids.size, campaigns: countCampaigns(a.days), sources: [...a.sources].sort() }))
      .sort((x, y) => y.articles - x.articles || x.name.localeCompare(y.name, 'zh-Hant'));
    return {
    articles: b.articles.size,
    sponsored: b.sponsored.size,
    exec: b.exec.size,
    unidentified: b.unidentified.size,
    // 檔數只算認得出廣告主的廣編；認不出的無法判斷是不是同一檔
    campaigns: advertisers.reduce((s, a) => s + a.campaigns, 0),
    advertisers,
    industries: [...b.ind.entries()]
      .map(([name, ids]) => ({ name, articles: ids.size }))
      .sort((x, y) => (x.name === UNKNOWN_IND) - (y.name === UNKNOWN_IND) || y.articles - x.articles),
    };
  };
  return {
    total: out(all),
    sources: Object.fromEntries([...per.entries()].map(([s, b]) => [s, out(b)])),
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** 解析期間參數；預設近 30 天（台北日期），最長 400 天 */
export function parseRange(from, to, now = Date.now()) {
  const tpe = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
  const end = DAY.test(to || '') ? to : tpe(now);
  let start = DAY.test(from || '') ? from : tpe(Date.parse(end) - 29 * 86400e3);
  if (start > end) return { error: '開始日期晚於結束日期' };
  if (Date.parse(end) - Date.parse(start) > 400 * 86400e3) start = tpe(Date.parse(end) - 400 * 86400e3);
  return { from: start, to: end };
}

/** 統計結果轉 CSV（UTF-8 BOM，Excel 直接開不會亂碼） */
export function statsCsv(stats, names, range) {
  const q = csvCell;
  const lines = [['期間', '媒體', '廣告主', '是否客戶', '產業', '篇數', '檔數'].map(q).join(',')];
  const period = `${range.from}~${range.to}`;
  for (const [s, b] of Object.entries(stats.sources)) {
    for (const a of b.advertisers) lines.push([period, names[s] || s, a.name, a.isClient ? '是' : '否', a.industry || UNKNOWN_IND, a.articles, a.campaigns].map(q).join(','));
    if (b.unidentified) lines.push([period, names[s] || s, '（未辨識廣告主）', '', '', b.unidentified, ''].map(q).join(','));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}
