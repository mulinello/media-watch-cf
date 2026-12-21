// 競媒統計：指定期間內各家媒體的廣編篇數、廣告主與產業分布，可下載 CSV。
// 資料來自廣告主帳本（永久保存）；一篇對應多個廣告主時，篇數以文章去重。
import { el, td, table, empty } from '../dom.js';
import { api } from '../api.js';
import { searchHref } from '../drill.js';

const tpe = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
const ranges = {
  '近 7 天': () => [tpe(Date.now() - 6 * 86400e3), tpe(Date.now())],
  '近 30 天': () => [tpe(Date.now() - 29 * 86400e3), tpe(Date.now())],
  上個月: () => {
    const d = new Date(Date.now() + 8 * 3600e3);
    const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0));
    return [first.toISOString().slice(0, 10), last.toISOString().slice(0, 10)];
  },
};
const top = (list, n, key = 'articles') => list.slice(0, n).map((x) => `${x.name} ${x[key]}`).join('、') || '無';

export default async function stats() {
  const pref = JSON.parse(sessionStorage.getItem('mw-stats-range') || 'null') || ranges['近 30 天']();
  const fFrom = el('input', { type: 'date', 'aria-label': '開始日期', value: pref[0] });
  const fTo = el('input', { type: 'date', 'aria-label': '結束日期', value: pref[1] });
  const quick = Object.keys(ranges).map((k) => el('button', { type: 'button', class: 'btn', onclick: () => (([fFrom.value, fTo.value] = ranges[k]()), load()) }, k));
  const csv = el('a', { class: 'btn primary', download: '' }, '下載 CSV');
  const title = el('h2', {}, '競媒統計');
  const holder = el('div');

  async function load() {
    const q = `from=${encodeURIComponent(fFrom.value)}&to=${encodeURIComponent(fTo.value)}`;
    sessionStorage.setItem('mw-stats-range', JSON.stringify([fFrom.value, fTo.value]));
    csv.href = `/api/stats.csv?${q}`;
    holder.replaceChildren(el('span', { class: 'label' }, '載入中'));
    let d;
    try {
      d = await api(`/api/stats?${q}`);
    } catch (e) {
      console.error('讀取統計失敗', e);
      holder.replaceChildren(el('p', { class: 'inline-msg error' }, `讀取失敗：${e.message}`));
      return;
    }
    title.textContent = `競媒統計：廣編 ${d.total.sponsored} 篇、高層專訪 ${d.total.exec} 篇`;
    if (!d.total.articles) {
      holder.replaceChildren(empty('這段期間沒有廣編紀錄', '帳本從 2026-12-11 開始累積；更早的資料要匯入舊系統紀錄後才有。'));
      return;
    }
    const names = d.names || {};
    // 數字可點：帶同一段期間到搜尋頁看是哪些文章
    const per = { from: fFrom.value, to: fTo.value };
    const n = (v, q) => (v ? el('a', { class: 'num', href: searchHref({ ...per, ...q }), title: '看這些文章' }, String(v)) : el('span', { class: 'num' }, String(v)));
    const srcRows = Object.entries(d.sources).map(([s, b]) => {
      const tr = el(
        'tr',
        {},
        td('媒體', el('strong', {}, names[s] || s), 'nowrap'),
        td('廣編', n(b.sponsored, { verdict: 'sponsored', source: s }), 'nowrap'),
        td('檔數', el('span', { class: 'num' }, String(b.campaigns ?? '')), 'nowrap'),
        td('高層專訪', n(b.exec, { verdict: 'exec', source: s }), 'nowrap'),
        td('未辨識廣告主', el('span', { class: 'num' }, String(b.unidentified)), 'nowrap'),
        td('主要廣告主', top(b.advertisers, 5)),
        td('主要產業', top(b.industries, 3))
      );
      return tr;
    });
    const t = d.total;
    srcRows.push(
      el(
        'tr',
        { class: 'total' },
        td('媒體', el('strong', {}, '合計'), 'nowrap'),
        td('廣編', n(t.sponsored, { verdict: 'sponsored' }), 'nowrap'),
        td('檔數', el('span', { class: 'num' }, String(t.campaigns ?? '')), 'nowrap'),
        td('高層專訪', n(t.exec, { verdict: 'exec' }), 'nowrap'),
        td('未辨識廣告主', el('span', { class: 'num' }, String(t.unidentified)), 'nowrap'),
        td('主要廣告主', top(t.advertisers, 5)),
        td('主要產業', top(t.industries, 3))
      )
    );
    holder.replaceChildren(
      table(['媒體', '廣編', '檔數', '高層專訪', '未辨識廣告主', '主要廣告主', '主要產業'], srcRows),
      el('p', { class: 'muted' }, '檔數：同一廣告主相隔 21 天內的廣編算一檔，只算認得出廣告主的。'),
      el('h3', {}, `廣告主 ${t.advertisers.length} 家`),
      t.advertisers.length
        ? table(
            ['廣告主', '客戶', '產業', '篇數', '檔數', '出現媒體'],
            t.advertisers.slice(0, 500).map((a) =>
              el(
                'tr',
                {},
                td('廣告主', el('strong', {}, a.name), 'title'),
                td('客戶', a.isClient ? '是' : '名單外', 'nowrap'),
                td('產業', a.industry || '未分類', 'nowrap'),
                td('篇數', n(a.articles, { verdict: ['sponsored', 'exec'], advertiser: a.name }), 'nowrap'),
                td('檔數', el('span', { class: 'num' }, String(a.campaigns ?? '')), 'nowrap'),
                td('出現媒體', a.sources.map((s) => names[s] || s).join('、'))
              )
            )
          )
        : empty('這段期間的廣編都還認不出廣告主', '把作者欄常見的企業名加進客戶名單後，重判就會歸戶。')
    );
  }
  [fFrom, fTo].forEach((x) => x.addEventListener('change', load));
  load();

  return el(
    'div',
    {},
    title,
    el('p', { class: 'label' }, '廣編含確定廣編；高層專訪另列。一篇對應多家廣告主時，篇數只算一次。產業：客戶依客戶名單，名單外企業依標題比對到的產業主題。'),
    el('div', { class: 'filters' }, fFrom, fTo, ...quick, el('span', { class: 'spacer' }), csv),
    holder
  );
}
