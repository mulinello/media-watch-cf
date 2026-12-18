// 使用狀況：副總經理（本部門）、總經理（全部）看每位同仁的使用統計；
// 管理員另外看得到每個人的逐筆操作紀錄（行為＋時間），可篩選與匯出。
import { el, td, table, empty, icon } from '../dom.js';
import { api } from '../api.js';
import { ROLE_LABEL } from '../me.js';
import { actionLabel, COLUMNS, twTime } from './usage-labels.js';

let days = 30;

export default async function usage() {
  const root = el('div');
  await draw(root);
  return root;
}

async function draw(root) {
  const u = await api(`/api/usage?days=${days}`);
  const sum = (p, acts) => acts.reduce((n, a) => n + (p.actions[a] || 0), 0);
  const seg = el(
    'div',
    { class: 'seg', role: 'group', 'aria-label': '期間' },
    ...[7, 30, 90].map((n) => el('button', { type: 'button', 'aria-pressed': String(n === days), onclick: () => ((days = n), draw(root)) }, `近 ${n} 天`))
  );
  const active = u.people.filter((p) => p.last);
  const logBox = el('div');

  const rows = u.people.map((p) =>
    el(
      'tr',
      {},
      td('同仁', [el('b', {}, p.name || p.email), p.name ? el('span', { class: 'why' }, p.email) : null], 'title'),
      td('角色', [ROLE_LABEL[p.role] || '已移除', p.dept ? `／${p.dept}` : '', p.status === 'disabled' ? '（停用）' : ''].join('')),
      td('使用天數', el('span', { class: 'num' }, String(p.days || 0))),
      td('最後使用', el('span', { class: 'num' }, twTime(p.last))),
      ...COLUMNS.map(([label, acts]) => td(label, el('span', { class: 'num' }, String(sum(p, acts) || '')))),
      u.canSeeLog ? td(null, el('button', { type: 'button', class: 'btn', onclick: () => showLog(p.email, p.name || p.email) }, '逐筆紀錄'), 'actions') : null
    )
  );

  // 每日使用人數：簡單橫向長條（數字一定寫出來，不只靠長度）
  const maxUsers = Math.max(1, ...u.perDay.map((d) => d.users));
  const daily = u.perDay.length
    ? el(
        'ul',
        { class: 'bars' },
        ...u.perDay.slice(-31).map((d) => el('li', {}, el('span', { class: 'label num' }, d.day.slice(5)), el('span', { class: 'bar', style: `width:${Math.round((d.users / maxUsers) * 100)}%` }), el('span', { class: 'num' }, `${d.users} 人 · ${d.n} 次`)))
      )
    : empty('這段期間沒有使用紀錄', '同仁登入並開始使用後會出現。');
  const terms = u.terms.length ? el('ol', { class: 'terms' }, ...u.terms.map((t) => el('li', {}, el('b', {}, t.q), el('span', { class: 'label' }, ` ${t.n} 次 · ${t.users} 人`)))) : el('p', { class: 'label' }, '還沒有搜尋紀錄。');

  async function showLog(email = '', who = '全部同仁', changesOnly = false) {
    logBox.replaceChildren(el('div', { class: 'progress' }));
    const qs = new URLSearchParams({ days: String(days) });
    if (email) qs.set('user', email);
    if (changesOnly) qs.set('changes', '1');
    const log = await api(`/api/audit?${qs}`);
    const only = el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: changesOnly ? true : null, onchange: (e) => showLog(email, who, e.target.checked) }), '只看異動（不含瀏覽）');
    const people = el('select', { class: 'field', 'aria-label': '同仁', onchange: (e) => showLog(e.target.value, e.target.selectedOptions[0].textContent, changesOnly) }, el('option', { value: '' }, '全部同仁'), ...u.people.map((p) => el('option', { value: p.email, selected: p.email === email ? true : null }, p.name || p.email)));
    const csv = el('a', { class: 'btn', href: `/api/audit.csv?${qs}`, download: '' }, icon('download'), '匯出 CSV');
    logBox.replaceChildren(
      el('h3', { id: 'log' }, `逐筆操作紀錄：${who}（近 ${days} 天，最多 500 筆）`),
      el('div', { class: 'filters' }, people, only, el('span', { class: 'spacer' }), csv),
      log.length
        ? table(
            ['時間（台北）', '同仁', '行為', '對象', '細節'],
            log.map((r) =>
              el(
                'tr',
                {},
                td('時間', el('span', { class: 'num' }, twTime(r.at)), 'nowrap'),
                td('同仁', r.user_email),
                td('行為', actionLabel(r.action)),
                td('對象', r.target || ''),
                td('細節', r.detail ? Object.entries(r.detail).map(([k, v]) => `${k}：${typeof v === 'object' ? JSON.stringify(v) : v}`).join('；') : '')
              )
            ),
            'compact'
          )
        : empty('沒有紀錄', '換個同仁或拉長期間。')
    );
    if (email || changesOnly) logBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const view = el(
    'div',
    {},
    el('p', { class: 'lead' }, `範圍：${u.scope}`),
    el('p', { class: 'label' }, u.canSeeLog ? '統計與逐筆紀錄只有你（管理員）看得到全部；副總經理只看得到本部門統計，總經理看全部統計，兩者都看不到逐筆紀錄。筆記內容不會記錄。' : '每位同仁各類使用次數。逐筆紀錄只有管理員看得到。'),
    el('div', { class: 'filters' }, seg, el('span', { class: 'label' }, `有使用的同仁 ${active.length}／${u.people.length} 位`)),
    rows.length ? table(['同仁', '角色／部門', '使用天數', '最後使用', ...COLUMNS.map((c) => c[0]), u.canSeeLog ? '紀錄' : null].filter(Boolean), rows, 'tight') : empty('還沒有同仁', '管理員在「帳號管理」新增後會出現。'),
    el('div', { class: 'two-col' }, el('section', {}, el('h3', {}, '每日使用人數'), daily), el('section', {}, el('h3', {}, '熱門搜尋字'), terms)),
    logBox
  );
  if (u.canSeeLog) showLog().catch((e) => logBox.replaceChildren(el('div', { class: 'notice error' }, `逐筆紀錄載入失敗：${e.message}`)));
  root.replaceChildren(view);
}
