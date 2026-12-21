// 監控：近 30 天收錄結果，可篩選、收藏
import { el, td, table, tag, safeUrl, fmtDate, icon, empty, LABEL } from '../dom.js';
import { api } from '../api.js';
import { draggable } from '../drag.js';

const PAGE = 200;

export default async function hits() {
  const [data, savedRows] = await Promise.all([api('/api/data'), api('/api/saved')]);
  const { sources } = data;
  const savedIds = new Set(savedRows.map((s) => s.id));
  const pref = sessionStorage.getItem('mw-hits-filter');
  const f0 = pref ? JSON.parse(pref) : { src: '', v: 'sponsored', ind: '', q: '' };

  const opt = (v, t, sel) => el('option', { value: v, selected: sel === v ? true : null }, t);
  const fSrc = el('select', { 'aria-label': '媒體' }, opt('', '全部媒體', f0.src), ...Object.entries(sources).map(([k, v]) => opt(k, v, f0.src)));
  const fV = el('select', { 'aria-label': '判定' }, opt('', '全部判定', f0.v), ...Object.entries(LABEL).map(([k, v]) => opt(k, v, f0.v)));
  const inds = [...new Set(data.hits.flatMap((h) => h.industries))].sort();
  const fInd = el('select', { 'aria-label': '產業' }, opt('', '全部產業', f0.ind), ...inds.map((i) => opt(i, i, f0.ind)));
  const fQ = el('input', { type: 'search', placeholder: '搜尋標題、作者、客戶', 'aria-label': '搜尋', value: f0.q });
  let full = sessionStorage.getItem('mw-hits-full') === '1';
  const segCompact = el('button', { type: 'button', 'aria-pressed': String(!full) }, '精簡');
  const segFull = el('button', { type: 'button', 'aria-pressed': String(full) }, '完整');
  const count = el('span', { class: 'label', role: 'status' });
  const holder = el('div');
  let shown = PAGE;

  const star = (h) => {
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
  };

  const draw = () => {
    const q = fQ.value.trim();
    sessionStorage.setItem('mw-hits-filter', JSON.stringify({ src: fSrc.value, v: fV.value, ind: fInd.value, q }));
    const rows = data.hits.filter(
      (h) =>
        (!fSrc.value || h.source === fSrc.value) &&
        (!fV.value || h.verdict === fV.value) &&
        (!fInd.value || h.industries.includes(fInd.value)) &&
        (!q || [h.title, h.author, ...(h.clients || [])].join(' ').includes(q))
    );
    count.textContent = `${rows.length} 篇`;
    if (!rows.length) {
      holder.replaceChildren(empty('沒有符合條件的文章', data.hits.length ? '放寬篩選條件，或清除搜尋字。' : '還沒有掃描結果。到「今日」按立即掃描，或等每日 09:00 自動執行。'));
      return;
    }
    const trs = rows.slice(0, shown).map((h) => {
      const tr = el(
        'tr',
        { title: '拖到下方「加入提案」可直接建立提案' },
        td('判定', tag(h.verdict), 'nowrap'),
        td('標題', [el('a', { href: safeUrl(h.url), target: '_blank', rel: 'noopener noreferrer' }, h.title), el('span', { class: 'why' }, (h.reasons || []).join('；'))], 'title'),
        td('媒體', sources[h.source] || h.source, 'nowrap'),
        td('作者', h.author && h.authorUrl && safeUrl(h.authorUrl) !== '#' ? el('a', { href: safeUrl(h.authorUrl), target: '_blank', rel: 'noopener noreferrer', title: '開啟媒體上的作者頁' }, h.author) : h.author || '—'),
        td('日期', el('span', { class: 'num' }, fmtDate(h.date)), 'nowrap'),
        td('產業／客戶', [...(h.industries || []), ...(h.clients || [])].join('、') || '—'),
        td(null, star(h), 'actions')
      );
      // 拖這篇文章到「加入提案」：手指長按再拖
      draggable(tr, { label: h.title, payload: () => ({ title: h.title, client: h.clients?.[0] || '', industry: h.industries?.[0] || '', angle: `${sources[h.source] || h.source} ${fmtDate(h.date)} 刊出${LABEL[h.verdict] || ''}`, sources: [{ title: h.title, url: h.url }] }) });
      return tr;
    });
    const more = rows.length > shown ? el('button', { type: 'button', class: 'btn more', onclick: () => ((shown += PAGE), draw()) }, `再顯示 ${Math.min(PAGE, rows.length - shown)} 篇`) : null;
    holder.replaceChildren(...[table(['判定', '標題', '媒體', '作者', '日期', '產業／客戶', '收藏'], trs, full ? '' : 'compact'), more].filter(Boolean));
  };
  const setFull = (v) => {
    full = v;
    sessionStorage.setItem('mw-hits-full', v ? '1' : '0');
    segCompact.setAttribute('aria-pressed', String(!v));
    segFull.setAttribute('aria-pressed', String(v));
    draw();
  };
  segCompact.addEventListener('click', () => setFull(false));
  segFull.addEventListener('click', () => setFull(true));
  [fSrc, fV, fInd, fQ].forEach((x) => x.addEventListener('input', () => ((shown = PAGE), draw())));
  draw();

  return el(
    'div',
    {},
    el('h2', {}, `近 30 天收錄 ${data.hits.length} 篇`),
    el('div', { class: 'filters' }, fSrc, fV, fInd, fQ, count, el('span', { class: 'spacer' }), el('div', { class: 'seg', role: 'group', 'aria-label': '列表密度' }, segCompact, segFull)),
    holder
  );
}
