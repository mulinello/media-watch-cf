// 使用狀況：副總經理（本部門）、總經理（全部）看每位同仁的使用統計；
// 系統管理員另外看得到每個人的逐筆操作紀錄（行為＋時間），可篩選與匯出。
import { el, td, table, empty, icon } from '../dom.js';
import { api } from '../api.js';
import { ROLE_LABEL } from '../me.js';
import { actionLabel, COLUMNS, twTime } from './usage-labels.js';
import { fold } from './fold.js';
import { kpi, kpis, card } from './viz.js';
import { barList, legend, sparkline } from '../charts.js';
import { period, periodQuery, setPeriod } from '../period.js';


export default async function usage() {
  const root = el('div');
  await draw(root);
  return root;
}

async function draw(root) {
  const per = period();
  const pq = periodQuery([7, 30, 90]);
  const u = await api(`/api/usage?${pq}`);
  const sum = (p, acts) => acts.reduce((n, a) => n + (p.actions[a] || 0), 0);
  const seg = el(
    'div',
    { class: 'seg', role: 'group', 'aria-label': '期間' },
    ...[7, 30, 90].map((n) => el('button', { type: 'button', 'aria-pressed': String(String(n) === per.key), onclick: () => setPeriod({ key: String(n) }) }, `近 ${n} 天`))
  );
  const active = u.people.filter((p) => p.last);
  const logBox = el('div');

  const rows = u.people.map((p) =>
    el(
      'tr',
      {},
      td('同仁', [el('b', {}, p.name || p.email), el('span', { class: 'why' }, [ROLE_LABEL[p.role] || '已移除', p.dept, p.status === 'disabled' ? '停用' : ''].filter(Boolean).join(' · '))], 'title'),
      td('使用天數', el('span', { class: 'num' }, String(p.days || 0))),
      td('最後使用', el('span', { class: 'num' }, twTime(p.last))),
      ...COLUMNS.map(([label, acts]) => td(label, el('span', { class: 'num' }, String(sum(p, acts) || '')))),
    )
  );

  // 使用類型分三色：查資料（開啟、搜尋、看客戶）、做事（提案、筆記、收藏、更正）、匯出
  const KINDS = [
    ['查資料', 'var(--c-accent)', ['開啟', '搜尋', '看客戶']],
    ['提案與筆記', 'var(--c-exec)', ['提案', '筆記', '收藏', '更正判定']],
    ['匯出', 'var(--c-suspect)', ['匯出']],
  ];
  const kindSum = (p, labels) => COLUMNS.filter(([l]) => labels.includes(l)).reduce((n, [, acts]) => n + sum(p, acts), 0);
  const total = (p) => KINDS.reduce((n, [, , labels]) => n + kindSum(p, labels), 0);
  const ranked = u.people.filter((p) => total(p) > 0).sort((x, y) => total(y) - total(x));
  const perPerson = ranked.length
    ? el(
        'div',
        {},
        legend(KINDS.map(([name, color]) => [color, name])),
        barList(
          ranked.slice(0, 15).map((p) => ({
            label: p.name || p.email,
            sub: [ROLE_LABEL[p.role] || '已移除', p.dept, `${p.days} 天`].filter(Boolean).join(' · '),
            value: total(p),
            parts: KINDS.map(([name, color, labels]) => [color, kindSum(p, labels), name]),
          })),
          { unit: '次' }
        )
      )
    : empty('這段期間沒有人使用', '同仁登入並開始使用後會出現。');
  const terms = u.terms.length ? barList(u.terms.slice(0, 10).map((t) => ({ label: t.q, sub: `${t.users} 人搜尋`, value: t.n })), { unit: '次' }) : el('p', { class: 'label' }, '還沒有搜尋紀錄。');
  const days30 = u.perDay.slice(-31);
  const totalN = u.perDay.reduce((n, d) => n + d.n, 0);
  const allSum = (labels) => u.people.reduce((n, p) => n + kindSum(p, labels), 0);
  const top = kpis(
    kpi('users', '有使用的同仁', active.length, `／${u.people.length} 位`, sparkline(days30.map((d) => d.users))),
    kpi('activity', '使用次數', totalN, '次', sparkline(days30.map((d) => d.n))),
    kpi('search', '搜尋', allSum(['搜尋']), '次', el('span', { class: 'delta muted' }, `熱門字 ${u.terms.length} 個`)),
    kpi('building', '查看客戶', allSum(['看客戶']), '次', el('span', { class: 'delta muted' }, `提案與筆記 ${allSum(['提案', '筆記'])} 次`))
  );

  async function showLog(email = '', who = '全部同仁', changesOnly = false) {
    logBox.replaceChildren(el('div', { class: 'progress' }));
    const qs = new URLSearchParams(pq);
    if (email) qs.set('user', email);
    if (changesOnly) qs.set('changes', '1');
    const log = await api(`/api/audit?${qs}`);
    const only = el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: changesOnly ? true : null, onchange: (e) => loadLog(email, who, e.target.checked) }), '只看異動（不含瀏覽）');
    const people = el('select', { class: 'field', 'aria-label': '同仁', onchange: (e) => loadLog(e.target.value, e.target.selectedOptions[0].textContent, changesOnly) }, el('option', { value: '' }, '全部同仁'), ...u.people.map((p) => el('option', { value: p.email, selected: p.email === email ? true : null }, p.name || p.email)));
    const csv = el('a', { class: 'btn', href: `/api/audit.csv?${qs}`, download: '' }, icon('download'), '匯出 CSV');
    logBox.replaceChildren(
      el('p', { class: 'label' }, `${who} · ${per.label}（${per.from}–${per.to}）· 最多 500 筆 · 不含筆記內容`),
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
  }
  const loadLog = (email, who, changesOnly) => showLog(email, who, changesOnly).catch((e) => logBox.replaceChildren(el('div', { class: 'notice error' }, `逐筆紀錄載入失敗：${e.message}`)));
  // 第一次展開時才載入；展開後可依同仁篩選
  const logFold = u.canSeeLog ? fold('逐筆操作紀錄', logBox, { onopen: () => loadLog() }) : null;

  const view = el(
    'div',
    {},
    el('div', { class: 'filters' }, seg, el('span', { class: 'label' }, `${per.from.replace(/-/g, '/')}–${per.to.replace(/-/g, '/')}`), el('span', { class: 'spacer' }), el('span', { class: 'label' }, `範圍：${u.scope}`)),
    top,
    el('div', { class: 'grid' }, el('div', { class: 'span-8' }, card('誰在用、用在哪裡', perPerson)), el('div', { class: 'span-4' }, card('熱門搜尋字', terms))),
    rows.length ? fold('每人明細表', table(['同仁', '使用天數', '最後使用', ...COLUMNS.map((c) => c[0])], rows, 'tight')) : null,
    logFold
  );
  root.replaceChildren(view);
}
