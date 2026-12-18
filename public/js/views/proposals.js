// 提案機會：全部看得到的提案，依進度篩選；業務只看自己的，副總經理看本部門，總經理與系統管理員看全部。
// 端點 /api/proposals 由多人使用版提供。
import { el, icon, empty, td, table, safeUrl } from '../dom.js';
import { api, ApiError } from '../api.js';
import { me } from '../me.js';
import { openProposal, chip, STATUS, OPEN_STATUS, timeTw, clientDatalist, pipeline } from '../ui.js';

let state = { status: 'open', q: '', industry: '' };

export default async function proposals({ go }) {
  const [list, users] = await Promise.all([api('/api/proposals'), api('/api/assignments').then((a) => a.users || [], (e) => (e instanceof ApiError && e.status !== 404 ? Promise.reject(e) : []))]);
  const who = (email) => (email === me.user ? '我' : users.find((u) => u.email === email)?.name || email);
  clientDatalist([...new Set(list.map((p) => p.client).filter(Boolean))]);
  const refresh = () => go('proposals');
  const industries = [...new Set(list.map((p) => p.industry).filter(Boolean))].sort();
  const box = el('div');

  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': '進度' });
  const STATUS_GROUPS = [
    ['open', '進行中', (p) => OPEN_STATUS.includes(p.status)],
    ['won', '成交', (p) => p.status === 'won'],
    ['closed', '未成交與暫緩', (p) => p.status === 'lost' || p.status === 'dropped'],
    ['', '全部', () => true],
  ];
  const drawSeg = () =>
    seg.replaceChildren(
      ...STATUS_GROUPS.map(([k, t, f]) => el('button', { type: 'button', 'aria-pressed': String(state.status === k), onclick: () => ((state.status = k), drawSeg(), draw()) }, t, el('span', { class: 'num' }, ` ${list.filter(f).length}`)))
    );
  const q = el('input', { type: 'search', placeholder: '搜尋題目、客戶、切入理由', 'aria-label': '搜尋提案', value: state.q });
  q.addEventListener('input', () => ((state.q = q.value.trim()), draw()));
  const ind = el('select', { 'aria-label': '產業' }, el('option', { value: '' }, '全部產業'), ...industries.map((i) => el('option', { value: i, selected: i === state.industry ? true : null }, i)));
  ind.addEventListener('change', () => ((state.industry = ind.value), draw()));

  function draw() {
    const f = STATUS_GROUPS.find(([k]) => k === state.status)[2];
    const rows = list.filter((p) => f(p) && (!state.industry || p.industry === state.industry) && (!state.q || [p.title, p.client, p.angle, p.next_step].some((x) => (x || '').includes(state.q))));
    if (!list.length) {
      box.replaceChildren(empty('還沒有提案', '按「新增提案」，或在客戶頁、搜尋結果把文章加入提案。'));
      return;
    }
    if (!rows.length) {
      box.replaceChildren(empty('沒有符合的提案', '換個進度、產業或清除搜尋字。'));
      return;
    }
    box.replaceChildren(
      table(
        ['進度', '題目', '客戶', '下一步', '預計', ''],
        rows.map((p) =>
          el(
            'tr',
            {},
            td('進度', chip(STATUS[p.status] || p.status, p.status === 'won' ? 'good' : ''), 'nowrap'),
            td(
              '題目',
              el(
                'span',
                {},
                p.title,
                // 切入理由、來源、負責人、更新時間：需要時展開
                el(
                  'details',
                  { class: 'row-more' },
                  el('summary', {}, '詳情'),
                  p.angle ? el('span', { class: 'why' }, `切入理由：${p.angle}`) : null,
                  p.sources?.length ? el('span', { class: 'why' }, '來源：', ...p.sources.slice(0, 3).flatMap((s, i) => [i ? '、' : '', el('a', { href: safeUrl(s.url), target: '_blank', rel: 'noopener noreferrer' }, s.title || '原文')])) : null,
                  el('span', { class: 'why' }, `負責 ${who(p.owner)} · 更新 ${timeTw(p.updated_at)}`)
                )
              ),
              'title'
            ),
            td('客戶', p.client ? el('a', { href: `#clients/${encodeURIComponent(p.client)}` }, p.client) : '', 'nowrap'),
            td('下一步', p.next_step || ''),
            td('預計', el('span', { class: 'num' }, p.due || '—'), 'nowrap'),
            td('', el('button', { type: 'button', class: 'btn', onclick: () => openProposal(p, refresh) }, '編輯'), 'actions')
          )
        )
      )
    );
  }
  drawSeg();
  draw();
  return el(
    'div',
    {},
    list.length ? pipeline(list) : null,
    el('div', { class: 'filters' }, seg, ind, q, el('span', { class: 'spacer' }), el('button', { type: 'button', class: 'btn primary', onclick: () => openProposal({}, refresh) }, icon('plus'), '新增提案')),
    box
  );
}
