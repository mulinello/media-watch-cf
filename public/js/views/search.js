// 搜尋：競媒文章全文搜尋（中文雙字切詞，兩個字的企業名也找得到）＋媒體、判定、產業、廣告主、客戶、作者、期間疊加篩選。
// 每筆列出判定依據；可就地更正判定、補廣告主，之後掃描與重判都沿用。
// 條件寫進網址 #search/<查詢字串>，可直接分享給同事。沿用 app.css 既有元件，新樣式在 /search.css（class 一律 search- 前綴）。
import { el, td, table, tag, safeUrl, fmtDate, icon, empty, LABEL } from '../dom.js';
import { api } from '../api.js';
import { barList } from '../charts.js';
import { period } from '../period.js';
import { enableDrag, toast } from './search-drag.js';

const DEFAULT_VERDICTS = ['sponsored', 'exec', 'suspect'];
const RANGES = [
  ['30', '30 天'],
  ['90', '90 天'],
  ['365', '一年'],
  ['', '全部'],
];
const VERDICT_COLOR = { sponsored: 'var(--c-sponsored)', exec: 'var(--c-exec)', suspect: 'var(--c-suspect)', editorial: 'var(--c-editorial)' };
const twDay = (back = 0) => new Date(Date.now() + 8 * 3600e3 - back * 86400e3).toISOString().slice(0, 10);

// 展開鈕的上下箭頭：inline SVG、兩個圖層切換（不換字，按鈕不會跳）
function chevron(up) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', `i ${up ? 'on' : 'off'}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', up ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function loadCss() {
  if (document.querySelector('link[data-search-css]')) return;
  document.head.append(el('link', { rel: 'stylesheet', href: '/search.css', 'data-search-css': '1' }));
}

function globalRange() {
  const p = period();
  return RANGES.some(([v]) => v === p.key) ? { range: p.key, from: '', to: '' } : { range: 'custom', from: p.from, to: p.to };
}
function readState(param) {
  // #search/台電（客戶頁的「搜尋競媒」）：不是 key=value 時整段當關鍵字
  if (param && !param.includes('=')) {
    let q = param;
    try {
      q = decodeURIComponent(param);
    } catch {
      /* 已解碼 */
    }
    param = `q=${encodeURIComponent(q)}`;
  }
  const sp = new URLSearchParams(param || sessionStorage.getItem('mw-search') || '');
  const list = (k) => (sp.get(k) || '').split(',').filter(Boolean);
  return {
    q: sp.get('q') || '',
    source: list('source'),
    verdict: sp.has('verdict') ? list('verdict') : [...DEFAULT_VERDICTS],
    industry: sp.get('industry') || '',
    advertiser: sp.get('advertiser') || '',
    client: sp.get('client') || '',
    author: sp.get('author') || '',
    // 網址沒帶期間時用頂欄的全站期間
    ...(sp.has('range') || sp.get('from') ? { range: sp.has('range') ? sp.get('range') : 'custom', from: sp.get('from') || '', to: sp.get('to') || '' } : globalRange()),
    corrected: sp.get('corrected') === '1',
    archive: sp.get('archive') === '1',
    sort: sp.get('sort') === 'score' ? 'score' : 'date',
    page: Math.min(Math.max(1, parseInt(sp.get('page'), 10) || 1), 50),
  };
}
function toParams(s, forApi) {
  const sp = new URLSearchParams();
  if (s.q.trim()) sp.set('q', s.q.trim());
  if (s.source.length) sp.set('source', s.source.join(','));
  if (s.verdict.length || !forApi) sp.set('verdict', s.verdict.join(','));
  for (const k of ['industry', 'advertiser', 'client', 'author']) if (s[k]) sp.set(k, s[k]);
  if (s.range === 'custom') {
    if (s.from) sp.set('from', s.from);
    if (s.to) sp.set('to', s.to);
  } else if (forApi) {
    if (s.range) sp.set('from', twDay(Number(s.range) - 1));
  } else sp.set('range', s.range);
  if (s.corrected) sp.set('corrected', '1');
  if (s.archive) sp.set('archive', '1');
  if (s.sort !== 'date') sp.set('sort', s.sort);
  if (s.page > 1) sp.set('page', String(s.page));
  return sp;
}

/** 依搜尋詞把文字切成一般與命中片段；命中用 <mark>，全部經 textContent */
function highlight(text, terms) {
  const s = String(text || '');
  const ts = [...new Set(terms.map((t) => String(t).trim().replace(/^"|"$/g, '')).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!ts.length || !s) return [s];
  const low = s.toLowerCase();
  const lows = ts.map((t) => t.toLowerCase());
  const out = [];
  let i = 0;
  let buf = '';
  while (i < s.length) {
    const k = lows.findIndex((t) => low.startsWith(t, i));
    if (k >= 0) {
      if (buf) out.push(buf), (buf = '');
      out.push(el('mark', { class: 'search-hit' }, s.slice(i, i + ts[k].length)));
      i += ts[k].length;
    } else buf += s[i++];
  }
  if (buf) out.push(buf);
  return out;
}

export default async function search(ctx = {}) {
  loadCss();
  const s = readState(ctx.param);
  const [savedRows, clientData] = await Promise.all([api('/api/saved').catch(() => []), api('/api/clients').catch(() => ({ industries: [] }))]);
  const savedIds = new Set(savedRows.map((x) => x.id));
  const industries = (clientData.industries || []).map((i) => i.name);
  // 提案功能在多人版的 ui.js；還沒上線時不顯示「加入提案」
  const ui = await import('../ui.js').catch(() => null);
  const openProposal = typeof ui?.openProposal === 'function' ? ui.openProposal : null;
  let names = {};

  const title = el('h2', {}, '搜尋競媒廣編');
  const qInput = el('input', { type: 'search', class: 'search-q', value: s.q, placeholder: '關鍵字，例：全聯 永續、國泰 OR 富邦、台電 -核電', 'aria-label': '搜尋關鍵字' });
  const help = el('p', { class: 'label search-help', hidden: true }, '空白分隔表示都要有；OR 表示其一；詞前加 - 排除；"引號" 內為完整片語。搜尋範圍：標題、摘要、作者、廣告主、客戶、產業。');
  const mediaSeg = el('div', { class: 'seg search-seg-media', role: 'group', 'aria-label': '媒體（可複選）' });
  const verdictSeg = el('div', { class: 'seg search-seg-verdict', role: 'group', 'aria-label': '判定（可複選）' });
  const rangeSeg = el('div', { class: 'seg search-seg-range', role: 'group', 'aria-label': '期間' });
  const dates = el('span', { class: 'search-dates' });
  const opt = (v, t, sel) => el('option', { value: v, selected: sel === v ? true : null }, t);
  const fInd = el('select', { 'aria-label': '產業' }, opt('', '全部產業', s.industry), ...industries.map((i) => opt(i, i, s.industry)));
  const text = (k, ph) => {
    const i = el('input', { type: 'search', value: s[k], placeholder: ph, 'aria-label': ph, class: 'search-short' });
    i.addEventListener('change', () => ((s[k] = i.value.trim()), (s.page = 1), run()));
    return i;
  };
  const fAdv = text('advertiser', '廣告主');
  const fClient = text('client', '提及客戶');
  const fAuthor = text('author', '作者（完整）');
  const fCorr = el('label', { class: 'search-check' }, el('input', { type: 'checkbox', checked: s.corrected ? true : null }), '只看人工更正');
  const fArch = el('label', { class: 'search-check' }, el('input', { type: 'checkbox', checked: s.archive ? true : null }), '含風傳媒歷年專輯存檔');
  const fSort = el('select', { 'aria-label': '排序' }, opt('date', '日期新到舊', s.sort), opt('score', '判定分數高到低', s.sort));
  const clear = el('button', { type: 'button', class: 'btn' }, '清除條件');
  const status = el('span', { class: 'label', role: 'status' });
  const csvLabel = el('span', {}, '匯出 CSV');
  const csv = el('a', { class: 'search-link', download: '' }, icon('download'), csvLabel);
  const pageNote = el('span', { class: 'why', hidden: true });
  const helpBtn = el('button', { type: 'button', class: 'search-link', 'aria-expanded': 'false' }, '搜尋語法');
  helpBtn.addEventListener('click', () => {
    help.hidden = !help.hidden;
    helpBtn.setAttribute('aria-expanded', String(!help.hidden));
  });
  // 次要篩選收在「更多篩選」，有設定時按鈕上顯示幾項
  const more = el('div', { class: 'search-more' });
  const moreBtn = el('button', { type: 'button', class: 'btn', 'aria-expanded': 'false' });
  const hiddenCount = () => [s.source.length, s.industry, s.advertiser, s.client, s.author, s.corrected, s.archive, s.sort !== 'date'].filter(Boolean).length;
  let moreOpen = hiddenCount() > 0;
  const syncMore = () => {
    more.hidden = !moreOpen;
    moreBtn.setAttribute('aria-expanded', String(moreOpen));
    const n = hiddenCount();
    moreBtn.textContent = `${moreOpen ? '收合篩選' : '更多篩選'}${n ? `（${n}）` : ''}`;
  };
  moreBtn.addEventListener('click', () => ((moreOpen = !moreOpen), syncMore()));
  const results = el('div', { 'aria-live': 'polite' });
  let timer = null;
  let seq = 0;
  const rowItem = new WeakMap();
  const dragHint = el('span', { class: 'label search-drag-hint', hidden: true }, '拖曳文章到底部可收藏或改判定，手機請長按');

  const toggle = (arr, v) => (arr.includes(v) ? arr.splice(arr.indexOf(v), 1) : arr.push(v));
  const segBtn = (label, on, onClick) => el('button', { type: 'button', 'aria-pressed': String(on), onclick: onClick }, label);

  function drawControls(facets) {
    const bySource = {};
    const byVerdict = {};
    for (const x of facets?.sourceVerdict || []) {
      if (!s.verdict.length || s.verdict.includes(x.verdict)) bySource[x.source] = (bySource[x.source] || 0) + x.n;
      if (!s.source.length || s.source.includes(x.source)) byVerdict[x.verdict] = (byVerdict[x.verdict] || 0) + x.n;
    }
    const n = (m, k) => (facets ? `（${m[k] || 0}）` : '');
    mediaSeg.replaceChildren(
      segBtn('全部媒體', !s.source.length, () => ((s.source = []), (s.page = 1), run())),
      ...Object.entries(names).map(([k, v]) => segBtn(`${v}${n(bySource, k)}`, s.source.includes(k), () => (toggle(s.source, k), (s.page = 1), run())))
    );
    verdictSeg.replaceChildren(...Object.entries(LABEL).map(([k, v]) => segBtn(`${v}${n(byVerdict, k)}`, s.verdict.includes(k), () => (toggle(s.verdict, k), (s.page = 1), run()))));
    rangeSeg.replaceChildren(
      ...RANGES.map(([v, t]) => segBtn(t, s.range === v, () => ((s.range = v), (s.page = 1), run()))),
      segBtn('自訂', s.range === 'custom', () => ((s.range = 'custom'), (s.from ||= twDay(29)), (s.to ||= twDay()), (s.page = 1), run()))
    );
    dates.replaceChildren(
      ...(s.range === 'custom'
        ? [
            el('input', { type: 'date', value: s.from, 'aria-label': '起日', onchange: (e) => ((s.from = e.target.value), (s.page = 1), run()) }),
            '至',
            el('input', { type: 'date', value: s.to, 'aria-label': '迄日', onchange: (e) => ((s.to = e.target.value), (s.page = 1), run()) }),
          ]
        : [])
    );
    syncMore();
  }

  const push = () => {
    const p = toParams(s, false).toString();
    sessionStorage.setItem('mw-search', p);
    history.replaceState(null, '', `#search/${p}`);
  };

  async function run() {
    push();
    const my = ++seq;
    status.textContent = '搜尋中…';
    let r;
    try {
      r = await api(`/api/search?${toParams(s, true)}`);
    } catch (e) {
      if (my !== seq) return;
      status.textContent = '';
      results.replaceChildren(el('div', { class: 'notice error', role: 'alert' }, `搜尋失敗：${e.message}`));
      return;
    }
    if (my !== seq) return; // 使用者已改條件，丟掉舊結果
    names = r.names;
    drawControls(r.facets);
    drawResults(r);
  }

  function drawResults(r) {
    // 後端最多翻到第 maxPage 頁；超過的請使用者加條件縮小範圍
    const allPages = Math.max(1, Math.ceil(r.total / r.size));
    const pages = Math.min(allPages, r.maxPage || 50);
    // 有結果概覽時篇數已在圖上，這裡只留頁數
    status.textContent = r.facets && r.total ? (pages > 1 ? `第 ${r.page}／${pages} 頁` : '') : `共 ${r.total} 篇${pages > 1 ? `，第 ${r.page}／${pages} 頁` : ''}`;
    // 關鍵字或排除詞超過上限時，多的沒有套用：要講明，尤其排除詞沒套用會多出不想要的結果
    if (r.dropped) status.textContent = `${status.textContent ? status.textContent + '。' : ''}部分條件未套用：關鍵字最多 12 個、排除詞最多 8 個，多出的 ${r.dropped} 個已略過`;
    csv.href = `/api/search.csv?${toParams({ ...s, page: 1 }, true)}`;
    csv.hidden = !r.total;
    csvLabel.textContent = r.csvMax && r.total > r.csvMax ? `匯出 CSV（目前排序前 ${r.csvMax} 筆）` : '匯出 CSV';
    csv.title = r.csvMax && r.total > r.csvMax ? `共 ${r.total} 篇，CSV 只含目前排序的前 ${r.csvMax} 篇；要完整資料請縮小期間分次匯出` : '';
    pageNote.hidden = allPages <= pages;
    pageNote.textContent = `只列前 ${pages} 頁，請加條件縮小範圍`;
    const notice = r.indexing ? el('p', { class: 'notice' }, `全文索引建立中（${r.indexing.done}／${r.indexing.total} 篇），完成前關鍵字只找得到新收錄的文章。`) : null;
    if (!r.items.length) {
      dragHint.hidden = true;
      results.replaceChildren(...[notice, empty('沒有符合條件的文章', '放寬判定或期間、減少關鍵字，或改用企業的其他稱呼（例：國泰世華、國泰金）。')].filter(Boolean));
      return;
    }
    const rows = r.items.flatMap((h, i) => row(h, r.terms, i));
    dragHint.hidden = false;
    const pager =
      pages > 1
        ? el(
            'div',
            { class: 'filters more' },
            el('button', { type: 'button', class: 'btn', disabled: s.page <= 1 ? true : null, onclick: () => (s.page--, run(), title.scrollIntoView()) }, '上一頁'),
            el('span', { class: 'num' }, `${s.page} / ${pages}`),
            el('button', { type: 'button', class: 'btn', disabled: s.page >= pages ? true : null, onclick: () => (s.page++, run(), title.scrollIntoView()) }, '下一頁'),
            pageNote
          )
        : null;
    results.replaceChildren(...[notice, overview(r), table(['判定', '文章', ''], rows, 'search-table search-anim'), pager].filter(Boolean));
  }

  // 結果概覽：有關鍵字或指定企業時才有分面資料。判定比例、各媒體篇數、月份分布三張小圖
  function overview(r) {
    const f = r.facets;
    if (!f || !r.total) return null;
    const rows = f.sourceVerdict.filter((x) => (!s.source.length || s.source.includes(x.source)) && (!s.verdict.length || s.verdict.includes(x.verdict)));
    const byV = {};
    const byS = {};
    for (const x of rows) (byV[x.verdict] = (byV[x.verdict] || 0) + x.n), (byS[x.source] = (byS[x.source] || 0) + x.n);
    const sum = Object.values(byV).reduce((a, b) => a + b, 0) || 1;
    const vKeys = Object.keys(LABEL).filter((k) => byV[k]);
    const stack = el('div', { class: 'search-stack', role: 'img', 'aria-label': vKeys.map((k) => `${LABEL[k]} ${byV[k]} 篇`).join('，') }, ...vKeys.map((k) => el('i', { style: `width:${(byV[k] / sum) * 100}%;background:${VERDICT_COLOR[k]}` })));
    const vLegend = el('ul', { class: 'search-legend' }, ...vKeys.map((k) => el('li', {}, el('i', { class: 'sw', style: `background:${VERDICT_COLOR[k]}` }), LABEL[k], el('b', { class: 'num' }, String(byV[k])))));
    const media = Object.entries(byS)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => ({ label: names[k] || k, value: v }));
    const months = f.months || [];
    const top = Math.max(1, ...months.map((m) => m.n));
    const cols = el(
      'div',
      { class: 'search-cols', role: 'img', 'aria-label': months.map((m) => `${m.month} ${m.n} 篇`).join('，') },
      ...months.map((m, i) => el('span', { title: `${m.month}：${m.n} 篇` }, el('i', { style: `height:${Math.max(4, (m.n / top) * 100)}%;--i:${i}` })))
    );
    const span = months.length ? el('div', { class: 'search-cols-axis label' }, el('span', {}, months[0].month), el('span', {}, months[months.length - 1].month)) : null;
    const tile = (cls, h, ...kids) => el('section', { class: `search-tile ${cls}` }, el('h3', { class: 'label' }, h), ...kids);
    // 手機只先顯示第一張，另兩張按「看分布」才展開
    const box = el('div', { class: 'search-overview' });
    const more = el('button', { type: 'button', class: 'search-link search-ov-more', 'aria-expanded': 'false' }, '看各媒體與月份分布');
    more.addEventListener('click', () => {
      const open = box.classList.toggle('open');
      more.setAttribute('aria-expanded', String(open));
      more.textContent = open ? '收合分布圖' : '看各媒體與月份分布';
    });
    box.append(
      tile('', '符合條件', el('p', { class: 'search-big num' }, String(r.total), el('span', { class: 'label' }, ' 篇')), stack, vLegend, more),
      tile('search-tile-extra', '各媒體', barList(media)),
      tile('search-tile-extra', '月份分布', months.length ? [cols, span] : el('p', { class: 'label' }, '—'))
    );
    return box;
  }

  function star(h) {
    const b = el('button', { type: 'button', class: 'icon-btn', 'aria-pressed': String(savedIds.has(h.id)), 'aria-label': `收藏：${h.title}` }, el('span', { class: 'off' }, icon('star')), el('span', { class: 'on' }, icon('star', { filled: true })));
    b.addEventListener('click', async () => {
      const on = savedIds.has(h.id);
      b.disabled = true;
      try {
        await api('/api/save', { id: h.id, action: on ? 'remove' : 'add' });
        on ? savedIds.delete(h.id) : savedIds.add(h.id);
        b.setAttribute('aria-pressed', String(!on));
      } catch (e) {
        console.error('收藏失敗', e);
        b.title = `收藏失敗：${e.message}`;
      } finally {
        b.disabled = false;
      }
    });
    return b;
  }

  function proposalBtn(h) {
    if (!openProposal) return null;
    const client = h.clients?.[0] || h.advertisers?.[0]?.name || '';
    return el('button', { type: 'button', class: 'btn', onclick: () => openProposal({ title: h.title, client, industry: h.industries?.[0] || '', sources: [{ title: h.title, url: h.url, articleId: h.id }] }) }, '加入提案');
  }

  // 一列只放判定、標題、媒體日期與廣告主；摘要、判定依據、作者、產業客戶、更正與提案收在「展開」
  function row(h, terms, i = 0) {
    const adv = (h.advertisers || []).map((a) => a.name);
    const openBtn = el('button', { type: 'button', class: 'icon-btn search-toggle', 'aria-expanded': 'false', 'aria-pressed': 'false', 'aria-label': `展開詳情：${h.title}` }, chevron(false), chevron(true));
    const tr = el(
      'tr',
      { class: 'search-row', style: `--i:${Math.min(i, 20)}` },
      td(null, [tag(h.verdict), h.override ? el('span', { class: 'search-manual' }, '人工') : null], 'nowrap'),
      td(
        null,
        [
          el('a', { href: safeUrl(h.url), target: '_blank', rel: 'noopener noreferrer' }, ...highlight(h.title, terms)),
          el('span', { class: 'why' }, [names[h.source] || h.source, fmtDate(h.date), adv.length ? `廣告主 ${adv.join('、')}` : null].filter(Boolean).join('・')),
        ],
        'title'
      ),
      td(null, [star(h), openBtn], 'actions')
    );
    rowItem.set(tr, h);
    const detail = el('tr', { class: 'detail search-detail-row', hidden: true });
    openBtn.addEventListener('click', () => {
      const open = detail.hidden;
      detail.hidden = !open;
      openBtn.setAttribute('aria-expanded', String(open));
      openBtn.setAttribute('aria-pressed', String(open));
      if (open && !detail.firstChild) detail.append(el('td', { colspan: '3' }, details(h, terms)));
    });
    return [tr, detail];
  }

  function details(h, terms) {
    const line = (k, v) => (v == null || v === '' || (Array.isArray(v) && !v.length) ? null : el('p', { class: 'search-line' }, el('span', { class: 'label' }, k), ' ', v));
    const clientLinks = (h.clients || []).flatMap((c, i) => [i ? '、' : null, el('a', { href: `#clients/${encodeURIComponent(c)}` }, c)]).filter(Boolean);
    const formBox = el('div');
    const fix = el('button', { type: 'button', class: 'btn' }, '更正判定');
    fix.addEventListener('click', () => {
      fix.remove();
      formBox.replaceChildren(overrideForm(h, () => run()));
    });
    return el(
      'div',
      { class: 'search-detail' },
      h.summary ? el('p', { class: 'search-line' }, ...highlight(h.summary, terms)) : null,
      line('判定依據', (h.reasons || []).join('；')),
      line('作者', h.author ? highlight(h.author, terms) : null),
      line('產業', (h.industries || []).join('、')),
      line('提及客戶', clientLinks),
      el('div', { class: 'filters' }, fix, proposalBtn(h)),
      formBox
    );
  }

  // 事件
  qInput.addEventListener('input', () => {
    s.q = qInput.value;
    clearTimeout(timer);
    timer = setTimeout(() => ((s.page = 1), run()), 400);
  });
  qInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') clearTimeout(timer), (s.page = 1), run();
  });
  fInd.addEventListener('change', () => ((s.industry = fInd.value), (s.page = 1), run()));
  fCorr.querySelector('input').addEventListener('change', (e) => ((s.corrected = e.target.checked), (s.page = 1), run()));
  fArch.querySelector('input').addEventListener('change', (e) => ((s.archive = e.target.checked), (s.page = 1), run()));
  fSort.addEventListener('change', () => ((s.sort = fSort.value), run()));
  clear.addEventListener('click', () => {
    Object.assign(s, readState('verdict=' + DEFAULT_VERDICTS.join(',')));
    qInput.value = fAdv.value = fClient.value = fAuthor.value = fInd.value = '';
    fCorr.querySelector('input').checked = false;
    fArch.querySelector('input').checked = false;
    fSort.value = 'date';
    run();
  });

  drawControls(null);
  run();
  // 拖放投放區：收藏、加入提案、改判定。改判定可在提示上按「復原」
  const verdictTarget = (k) => ({
    key: `v-${k}`,
    label: `改為${LABEL[k]}`,
    cls: `v-${k}`,
    accept: (h) => h.verdict !== k,
    drop: async (h) => {
      const prev = h.override;
      // 不帶 note：沿用原本的說明（一般業務看不到說明，帶空值會把它清掉）
      await api('/api/override', { id: h.id, verdict: k, advertiser: prev?.advertiser || '' });
      toast(`已改為${LABEL[k]}`, {
        label: '復原',
        run: async () => {
          await api('/api/override', prev ? { id: h.id, verdict: prev.verdict, advertiser: prev.advertiser || '' } : { id: h.id, clear: true });
          toast('已復原');
          run();
        },
      });
      run();
    },
  });
  enableDrag(results, (tr) => rowItem.get(tr), [
    {
      key: 'save',
      label: '收藏',
      cls: 'save',
      accept: (h) => !savedIds.has(h.id),
      drop: async (h, tr) => {
        await api('/api/save', { id: h.id, action: 'add' });
        savedIds.add(h.id);
        tr.querySelector('td.actions .icon-btn[aria-pressed]')?.setAttribute('aria-pressed', 'true');
        toast('已收藏');
      },
    },
    ...(openProposal ? [{ key: 'proposal', label: '加入提案', cls: 'proposal', accept: () => true, drop: async (h) => proposalBtn(h)?.click() }] : []),
    ...Object.keys(LABEL).map(verdictTarget),
  ]);

  more.append(
    el('div', { class: 'filters' }, el('span', { class: 'label search-k' }, '媒體'), mediaSeg),
    el('div', { class: 'filters' }, el('span', { class: 'label search-k' }, '條件'), fInd, fAdv, fClient, fAuthor, fCorr, fArch, fSort, el('span', { class: 'spacer' }), clear)
  );
  syncMore();
  return el(
    'div',
    { class: 'search-page' },
    title,
    el('div', { class: 'filters' }, qInput, helpBtn),
    help,
    el('div', { class: 'filters search-main' }, verdictSeg, rangeSeg, dates, el('span', { class: 'spacer' }), moreBtn),
    more,
    el('div', { class: 'filters search-status' }, status, dragHint, el('span', { class: 'spacer' }), csv),
    results
  );
}

/** 就地更正：正確判定、廣告主（多家用頓號分隔）、說明；已更正過的可取消 */
function overrideForm(h, onSaved) {
  const v = el('select', { 'aria-label': '正確判定' }, el('option', { value: '' }, '判定不變（只補廣告主）'), ...Object.entries(LABEL).map(([k, t]) => el('option', { value: k, selected: h.override?.verdict === k ? true : null }, t)));
  const adv = el('input', { type: 'text', value: h.override?.advertiser || (h.advertisers || []).map((a) => a.name).join('、'), placeholder: '出錢的企業，多家用頓號分隔', 'aria-label': '廣告主', maxlength: '200' });
  const note = el('input', { type: 'text', value: h.override?.note || '', placeholder: '說明，例：內文末有「廣告」標示', 'aria-label': '說明', maxlength: '200' });
  const msg = el('span', { class: 'inline-msg', role: 'status' });
  const save = el('button', { type: 'button', class: 'btn primary' }, '儲存更正');
  const send = async (body, done) => {
    save.disabled = true;
    msg.className = 'inline-msg';
    msg.textContent = '儲存中…';
    try {
      await api('/api/override', { id: h.id, ...body });
      msg.textContent = done;
      setTimeout(onSaved, 600);
    } catch (e) {
      msg.className = 'inline-msg error';
      msg.textContent = e.message;
      save.disabled = false;
    }
  };
  save.addEventListener('click', () => send({ verdict: v.value || null, advertiser: adv.value, ...(note.value !== (h.override?.note || '') ? { note: note.value } : {}) }, '已更正，之後掃描與重判都會沿用'));
  const undo = h.override ? el('button', { type: 'button', class: 'btn', onclick: () => send({ clear: true }, '已取消更正，回到規則判定') }, '取消更正') : null;
  return el(
    'div',
    { class: 'search-form' },
    el('p', { class: 'label' }, `目前：${LABEL[h.verdict] || h.verdict}${h.override ? `（${h.override.by} 更正）` : ''}。只有確定廣編與高層專訪會記入廣告主帳本。`),
    el('div', { class: 'filters' }, v, adv, note, save, undo, msg)
  );
}
