// 提案機會：全部看得到的提案，依進度篩選；業務只看自己的，副總經理看本部門，總經理與系統管理員看全部。
// 端點 /api/proposals 由多人使用版提供。
import { el, icon, empty, td, table, safeUrl } from '../dom.js';
import { api, ApiError } from '../api.js';
import { me } from '../me.js';
import { openProposal, chip, STATUS, OPEN_STATUS, timeTw, clientDatalist, pipeline, toast } from '../ui.js';
import { draggable, settle } from '../drag.js';

let state = { status: 'open', q: '', industry: '', view: 'board' };
const BOARD = ['idea', 'researching', 'pitched', 'won', 'lost', 'dropped'];

export default async function proposals({ go }) {
  // 使用紀錄：真的打開提案頁才記一次瀏覽（首頁預載不算）；端點還沒上線時略過
  api('/api/event', { page: 'proposals' }).catch(() => {});
  const reloaded = sessionStorage.getItem('mw-prop-reloaded');
  sessionStorage.removeItem('mw-prop-reloaded');
  const [list, users] = await Promise.all([api('/api/proposals'), api('/api/assignments').then((a) => a.users || [], (e) => (e instanceof ApiError && e.status !== 404 ? Promise.reject(e) : []))]);
  const who = (email) => (email === me.user ? '我' : users.find((u) => u.email === email)?.name || email);
  clientDatalist([...new Set(list.map((p) => p.client).filter(Boolean))]);
  const box = el('div');
  // 只在使用者還停在提案頁時重畫，已切到別頁就不把人拉回來
  const refresh = () => box.isConnected && go('proposals');
  const industries = [...new Set(list.map((p) => p.industry).filter(Boolean))].sort();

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

  const viewSeg = el('div', { class: 'seg', role: 'group', 'aria-label': '顯示方式' });
  const drawView = () =>
    viewSeg.replaceChildren(
      ...[['board', '看板'], ['list', '清單']].map(([k, t]) => el('button', { type: 'button', 'aria-pressed': String(state.view === k), onclick: () => ((state.view = k), drawView(), draw()) }, t))
    );

  // 看板：拖卡片到另一欄就改進度；手指長按卡片再拖，鍵盤用左右鍵
  // 只改進度：帶上次讀到的 updated_at，別人剛改過時伺服器回 409，不會蓋掉他的修改。儲存中鎖住卡片，避免連續拖放
  const saving = new Set();
  // 所有編輯入口共用儲存鎖：拖放存檔中不能開同一筆的編輯
  const edit = (p) => !saving.has(p.id) && openProposal(p, refresh);
  const reload = (msg) => {
    if (!box.isConnected) return; // 已切到別頁：下次打開提案頁本來就會讀最新資料
    toast(msg);
    sessionStorage.setItem('mw-prop-reloaded', '1');
    refresh();
  };
  async function move(p, status, card) {
    if (saving.has(p.id)) return;
    const from = card.getBoundingClientRect();
    const old = p.status;
    saving.add(p.id);
    p.status = status;
    draw();
    settle(box.querySelector(`[data-pid="${p.id}"]`), from);
    try {
      const r = await api('/api/proposals/status', { id: p.id, status, updated_at: p.updated_at });
      if (!r?.proposal) {
        p.status = old;
        saving.delete(p.id);
        reload('沒有確認到儲存結果，正在重新載入');
        return;
      }
      Object.assign(p, r.proposal);
      toast(`「${p.title}」移到${STATUS[p.status] || p.status}`);
    } catch (e) {
      p.status = old;
      if (e.status === 409) {
        saving.delete(p.id);
        reload('這筆提案剛被別人更新，正在重新載入');
        return;
      }
      toast(`沒有存到：${e.message}`);
    } finally {
      saving.delete(p.id);
      draw();
    }
  }
  function board(rows) {
    return el(
      'div',
      { class: 'board' },
      ...BOARD.map((k) => {
        const items = rows.filter((p) => p.status === k);
        return el(
          'section',
          { class: `col col-${k}`, 'data-drop': k, 'aria-label': `${STATUS[k]} ${items.length} 件` },
          el('header', {}, el('span', {}, STATUS[k]), el('span', { class: 'num' }, String(items.length))),
          ...items.map((p) => {
            const c = el(
              'article',
              { class: `pcard${saving.has(p.id) ? ' saving' : ''}`, 'data-pid': String(p.id), 'aria-busy': saving.has(p.id) ? 'true' : null, 'aria-label': `${p.title}，${STATUS[p.status]}；左右鍵改進度` },
              el('strong', {}, p.title),
              p.client ? el('a', { href: `#clients/${encodeURIComponent(p.client)}` }, p.client) : null,
              p.next_step ? el('span', { class: 'label' }, `下一步：${p.next_step}`) : null,
              el('span', { class: 'pc-foot' }, p.due ? el('span', { class: `num${OPEN_STATUS.includes(p.status) && Date.parse(p.due) < Date.now() - 86400e3 ? ' late' : ''}` }, p.due.slice(5).replace('-', '/')) : el('span'), el('span', { class: 'label' }, who(p.owner)))
            );
            c.addEventListener('click', (e) => !c.dataset.justDragged && !e.target.closest('a, button, input, select, textarea') && edit(p));
            c.addEventListener('keydown', (e) => e.key === 'Enter' && e.target === c && edit(p));
            if (!saving.has(p.id)) draggable(c, { onDrop: (z) => move(p, z, c), current: () => p.status, order: BOARD });
            return c;
          }),
          items.length ? null : el('p', { class: 'col-empty label' }, '拖到這裡')
        );
      })
    );
  }

  function draw() {
    seg.hidden = state.view === 'board';
    if (state.view === 'board') {
      const rows = list.filter((p) => (!state.industry || p.industry === state.industry) && (!state.q || [p.title, p.client, p.angle, p.next_step].some((x) => (x || '').includes(state.q))));
      box.replaceChildren(list.length ? el('div', {}, el('p', { class: 'label board-hint' }, '把卡片拖到其他欄就會更新進度；手機請長按卡片再拖，也可以點卡片直接編輯。'), board(rows)) : empty('還沒有提案', '按「新增提案」，或在客戶頁、搜尋結果把文章加入提案。'));
      return;
    }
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
      pipeline(list),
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
            td('', el('button', { type: 'button', class: 'btn', disabled: saving.has(p.id) || null, onclick: () => edit(p) }, '編輯'), 'actions')
          )
        )
      )
    );
  }
  drawSeg();
  drawView();
  draw();
  if (reloaded) toast('已載入最新的提案內容');
  return el(
    'div',
    {},
    el('div', { class: 'filters' }, viewSeg, seg, ind, q, el('span', { class: 'spacer' }), el('button', { type: 'button', class: 'btn primary', onclick: () => openProposal({}, refresh) }, icon('plus'), '新增提案')),
    box
  );
}
