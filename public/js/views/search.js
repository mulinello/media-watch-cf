// 競媒海巡／搜尋廣編：全文搜尋＋條件疊加。條件寫在網址（#watch/search/q=…&verdict=…），可直接分享給同事。
import { el, icon, empty, LABEL } from '../dom.js';
import { api } from '../api.js';
import { articleCard } from '../ui.js';

const DEFAULT_VERDICTS = ['sponsored', 'exec', 'suspect'];
const RANGES = [
  ['7', '近 7 天'],
  ['30', '近 30 天'],
  ['90', '近 90 天'],
  ['365', '近一年'],
  ['', '全部'],
];
const twDay = (offset = 0) => new Date(Date.now() + 8 * 3600e3 - offset * 86400e3).toISOString().slice(0, 10);

function readState(param) {
  const sp = new URLSearchParams(param || sessionStorage.getItem('mw-search') || '');
  return {
    q: sp.get('q') || '',
    source: (sp.get('source') || '').split(',').filter(Boolean),
    verdict: sp.has('verdict') ? sp.get('verdict').split(',').filter(Boolean) : [...DEFAULT_VERDICTS],
    industry: (sp.get('industry') || '').split(',').filter(Boolean),
    client: sp.get('client') || '',
    advertiser: sp.get('advertiser') || '',
    author: sp.get('author') || '',
    range: sp.has('range') ? sp.get('range') : sp.get('from') ? 'custom' : '30',
    from: sp.get('from') || '',
    to: sp.get('to') || '',
    corrected: sp.get('corrected') === '1',
    sort: sp.get('sort') || 'date',
    page: Number(sp.get('page')) || 1,
  };
}
function toParams(s, forApi) {
  const sp = new URLSearchParams();
  if (s.q.trim()) sp.set('q', s.q.trim());
  if (s.source.length) sp.set('source', s.source.join(','));
  sp.set('verdict', s.verdict.join(','));
  if (s.industry.length) sp.set('industry', s.industry.join(','));
  for (const k of ['client', 'advertiser', 'author']) if (s[k]) sp.set(k, s[k]);
  if (s.range === 'custom') {
    if (s.from) sp.set('from', s.from);
    if (s.to) sp.set('to', s.to);
  } else if (forApi) {
    if (s.range) sp.set('from', twDay(Number(s.range) - 1));
  } else sp.set('range', s.range);
  if (s.corrected) sp.set('corrected', '1');
  if (s.sort !== 'date') sp.set('sort', s.sort);
  if (s.page > 1) sp.set('page', String(s.page));
  // 判定全不選＝不限
  if (forApi && !s.verdict.length) sp.delete('verdict');
  return sp;
}

export default async function search({ param }) {
  const s = readState(param);
  const [savedRows] = await Promise.all([api('/api/saved')]);
  const savedIds = new Set(savedRows.map((x) => x.id));
  const root = el('div', { class: 'search-page' });
  let timer = null;

  const qInput = el('input', { type: 'search', class: 'big-search', value: s.q, placeholder: '搜尋標題、摘要、作者、企業。例：全聯 永續、國泰 OR 富邦、台電 -核電', 'aria-label': '搜尋競媒文章' });
  const help = el('p', { class: 'label' }, '空白分隔＝都要有；OR＝其一；詞前加 - 排除；"引號" 內為完整片語。兩個字的企業名也找得到。');
  const results = el('div', { class: 'results', 'aria-live': 'polite' });
  const kpis = el('div', { class: 'kpis small' });
  const facetBox = el('div', { class: 'facets card' });

  const push = () => {
    const p = toParams(s, false).toString();
    sessionStorage.setItem('mw-search', p);
    history.replaceState(null, '', `#watch/search/${p}`);
  };
  const run = async () => {
    push();
    results.replaceChildren(el('div', { class: 'progress' }));
    let r;
    try {
      r = await api(`/api/search?${toParams(s, true)}`);
    } catch (e) {
      results.replaceChildren(el('div', { class: 'notice error', role: 'alert' }, `搜尋失敗：${e.message}`));
      return;
    }
    drawFacets(r);
    drawResults(r);
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ((s.page = 1), run()), 350);
  };
  qInput.addEventListener('input', () => ((s.q = qInput.value), later()));
  qInput.addEventListener('keydown', (e) => e.key === 'Enter' && (clearTimeout(timer), (s.page = 1), run()));

  const toggle = (arr, v) => (arr.includes(v) ? arr.splice(arr.indexOf(v), 1) : arr.push(v));
  const pill = (label, n, on, onClick, cls = '') =>
    el('button', { type: 'button', class: `pill ${cls}`.trim(), 'aria-pressed': String(on), onclick: onClick }, label, n != null ? el('span', { class: 'num' }, String(n)) : null);

  function drawFacets(r) {
    const names = r.names;
    const bySource = {};
    const byVerdict = {};
    for (const x of r.facets.sourceVerdict) {
      if (!s.verdict.length || s.verdict.includes(x.verdict)) bySource[x.source] = (bySource[x.source] || 0) + x.n;
      if (!s.source.length || s.source.includes(x.source)) byVerdict[x.verdict] = (byVerdict[x.verdict] || 0) + x.n;
    }
    const rangeSel = el(
      'div',
      { class: 'seg', role: 'group', 'aria-label': '期間' },
      ...RANGES.map(([v, t]) => el('button', { type: 'button', 'aria-pressed': String(s.range === v), onclick: () => ((s.range = v), (s.page = 1), run()) }, t)),
      el('button', { type: 'button', 'aria-pressed': String(s.range === 'custom'), onclick: () => ((s.range = 'custom'), (s.from ||= twDay(29)), (s.to ||= twDay()), run()) }, '自訂')
    );
    const dates =
      s.range === 'custom'
        ? el(
            'span',
            { class: 'dates' },
            el('input', { type: 'date', class: 'field', value: s.from, 'aria-label': '起日', onchange: (e) => ((s.from = e.target.value), (s.page = 1), run()) }),
            '至',
            el('input', { type: 'date', class: 'field', value: s.to, 'aria-label': '迄日', onchange: (e) => ((s.to = e.target.value), (s.page = 1), run()) })
          )
        : null;
    const text = (k, ph) => {
      const i = el('input', { type: 'search', class: 'field', value: s[k], placeholder: ph, 'aria-label': ph });
      i.addEventListener('change', () => ((s[k] = i.value.trim()), (s.page = 1), run()));
      return i;
    };
    facetBox.replaceChildren(
      el('div', { class: 'facet-row' }, el('span', { class: 'f-label' }, '媒體'), ...Object.entries(names).map(([k, v]) => pill(v, bySource[k] || 0, s.source.includes(k), () => (toggle(s.source, k), (s.page = 1), run()), `m-${k}`))),
      el('div', { class: 'facet-row' }, el('span', { class: 'f-label' }, '判定'), ...Object.entries(LABEL).map(([k, v]) => pill(v, byVerdict[k] || 0, s.verdict.includes(k), () => (toggle(s.verdict, k), (s.page = 1), run()), `v-${k}`))),
      r.facets.industries.length
        ? el('div', { class: 'facet-row' }, el('span', { class: 'f-label' }, '產業'), ...r.facets.industries.slice(0, 14).map((x) => pill(x.industry, x.n, s.industry.includes(x.industry), () => (toggle(s.industry, x.industry), (s.page = 1), run()))))
        : null,
      el('div', { class: 'facet-row' }, el('span', { class: 'f-label' }, '期間'), rangeSel, dates),
      el(
        'div',
        { class: 'facet-row' },
        el('span', { class: 'f-label' }, '進階'),
        text('advertiser', '廣告主（完整名稱）'),
        text('client', '提及客戶'),
        text('author', '作者'),
        el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: s.corrected ? true : null, onchange: (e) => ((s.corrected = e.target.checked), (s.page = 1), run()) }), '只看人工更正'),
        el('select', { class: 'field', 'aria-label': '排序', onchange: (e) => ((s.sort = e.target.value), run()) }, el('option', { value: 'date', selected: s.sort === 'date' ? true : null }, '日期新到舊'), el('option', { value: 'score', selected: s.sort === 'score' ? true : null }, '判定分數高到低')),
        el('button', { type: 'button', class: 'linkbtn', onclick: () => (Object.assign(s, readState('verdict=' + DEFAULT_VERDICTS.join(','))), (qInput.value = ''), run()) }, '清除條件')
      )
    );
    const total = Object.values(byVerdict).reduce((a, b) => a + b, 0);
    kpis.replaceChildren(
      kpiTile('符合條件', r.total),
      kpiTile('確定廣編', byVerdict.sponsored || 0, 'sponsored'),
      kpiTile('疑似廣編', byVerdict.suspect || 0, 'suspect'),
      kpiTile('高層專訪', byVerdict.exec || 0, 'exec'),
      kpiTile('各判定合計', total)
    );
  }

  function drawResults(r) {
    const pages = Math.max(1, Math.ceil(r.total / r.size));
    const head = el(
      'div',
      { class: 'result-head' },
      el('span', {}, `共 ${r.total} 篇`, r.terms.length ? `，關鍵字：${r.terms.join('、')}` : '', `（第 ${r.page}／${pages} 頁）`),
      el('span', { class: 'spacer' }),
      el('a', { class: 'btn', href: `/api/search.csv?${toParams(s, true)}`, download: '' }, icon('download'), '匯出 CSV')
    );
    const cards = r.items.map((h) => articleCard(h, { names: r.names, terms: r.terms, savedIds, onChange: run }));
    const pager =
      pages > 1
        ? el(
            'div',
            { class: 'pager' },
            el('button', { type: 'button', class: 'btn', disabled: s.page <= 1 ? true : null, onclick: () => (s.page--, run(), root.scrollIntoView()) }, '上一頁'),
            el('span', { class: 'num' }, `${s.page} / ${pages}`),
            el('button', { type: 'button', class: 'btn', disabled: s.page >= pages ? true : null, onclick: () => (s.page++, run(), root.scrollIntoView()) }, '下一頁')
          )
        : null;
    const hint = r.indexed === 0 ? el('p', { class: 'notice' }, '全文索引還沒建立：請管理員到「競媒海巡／客戶名單」按一次「重判全部文章」，完成後就能用關鍵字搜尋。') : null;
    results.replaceChildren(
      ...[
        hint,
        head,
        cards.length ? el('div', { class: 'cards' }, ...cards) : empty('沒有符合條件的文章', '放寬判定或期間、減少關鍵字，或改用企業的其他稱呼（例：國泰世華、國泰金）。'),
        pager,
      ].filter(Boolean)
    );
  }

  root.append(el('div', { class: 'search-bar' }, el('span', { class: 'search-ic' }, icon('search')), qInput), help, kpis, facetBox, results);
  run();
  return root;
}

function kpiTile(label, n, cls = '') {
  return el('div', { class: `kpi ${cls}`.trim() }, el('span', { class: 'label' }, label), el('b', { class: 'num' }, String(n)));
}
