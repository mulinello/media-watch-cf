// 客戶 x 業務總表。
// 副總經理（本部門）、總經理與系統管理員（全部）：橫列是客戶、直欄是業務，點格子切換「主責 → 協同 → 未指派」。
// 業務：只列出指派給自己的客戶。
import { el, td, table, empty } from '../dom.js';
import { api } from '../api.js';
import { can, me } from '../me.js';
import { twTime } from './usage-labels.js';
import { fold } from './fold.js';
import { kpi, kpis, card } from './viz.js';
import { barList, legend } from '../charts.js';
import { dragTray, flash } from './dnd.js';

const TIER = { key: '重點客戶', prospect: '潛在客戶', review: '待評估' };
const ROLE = { lead: '主責', support: '協同' };
const NEXT = { '': 'lead', lead: 'support', support: '' };

// 篩選條件跨重新整理保留在這個模組裡
const f = { q: '', tier: 'key', industry: '', dept: '', unassigned: false };

const short = (u) => u.name || u.email.split('@')[0];

export default async function assign() {
  // 記一次「打開客戶指派頁」；資料 API 本身不記瀏覽（首頁也會預載）
  api('/api/event', { page: 'assignments' }).catch(() => {});
  const root = el('div');
  await draw(root);
  return root;
}

async function draw(root) {
  const go = () => draw(root);
  const d = await api('/api/assignments');
  if (!d.canAssign) return root.replaceChildren(mine(d));

  // 直欄只放業務（總經理、副總經理不列）
  const users = d.users.filter((u) => u.role === 'sales' && (!f.dept || u.dept === f.dept));
  const viewsOf = new Map(d.views.map((v) => [`${v.client}|${v.user_email}`, v]));
  const propsOf = new Map(d.proposalsByOwner.map((p) => [`${p.client}|${p.owner}`, p]));
  const msg = el('div', { role: 'status', 'aria-live': 'polite' });
  const body = el('tbody');
  const industries = [...new Set(d.clients.map((c) => c.industry).filter(Boolean))].sort();

  const roleOf = (c, email) => c.assignees.find((a) => a.email === email)?.role || '';

  async function setRole(c, u, role) {
    try {
      const r = await api('/api/assign', { client: c.name, email: u.email, role: role || null });
      c.assignees = r.assignees;
      msg.replaceChildren();
      drawSummary();
      return true;
    } catch (err) {
      msg.replaceChildren(el('div', { class: 'notice error' }, `${c.name}：${err.message}`));
      return false;
    }
  }

  function cell(c, u, refresh) {
    const role = roleOf(c, u.email);
    const v = viewsOf.get(`${c.name}|${u.email}`);
    const p = propsOf.get(`${c.name}|${u.email}`);
    const btn = el(
      'button',
      {
        type: 'button',
        class: `pick ${role || 'none'}`,
        'aria-label': `${c.name} × ${short(u)}：${ROLE[role] || '未指派'}，按一下改為${ROLE[NEXT[role]] || '未指派'}`,
        title: [v ? `近 30 天開啟 ${v.n} 次，最後 ${twTime(v.last)}` : '近 30 天沒有開啟', p ? `提案 ${p.n} 件（進行中 ${p.open}）` : ''].filter(Boolean).join('；'),
      },
      ROLE[role] || '－'
    );
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      if (await setRole(c, u, NEXT[role])) refresh();
      else btn.disabled = false;
    });
    // 手機版卡片只列出有指派的人，未指派的收進下方「指派」選單
    return td(short(u), btn, `mx ${role ? '' : 'unset'}`.trim());
  }

  function addSelect(c, refresh) {
    const free = users.filter((u) => !roleOf(c, u.email));
    if (!free.length) return null;
    const s = el(
      'select',
      { class: 'field', 'aria-label': `指派 ${c.name} 給…` },
      el('option', { value: '' }, '＋指派業務'),
      ...free.flatMap((u) => [el('option', { value: `lead|${u.email}` }, `主責：${short(u)}`), el('option', { value: `support|${u.email}` }, `協同：${short(u)}`)])
    );
    s.addEventListener('change', async () => {
      const [role, email] = s.value.split('|');
      if (!email) return;
      s.disabled = true;
      if (await setRole(c, users.find((u) => u.email === email), role)) refresh();
      else s.disabled = false;
    });
    return s;
  }

  function row(c) {
    const tr = el('tr', { 'data-client': c.name });
    const refresh = () => {
      const next = row(c);
      tr.replaceWith(next);
      flash(next);
    };
    const lead = c.assignees.find((a) => a.role === 'lead');
    tr.append(
      td(
        '客戶',
        [
          el('a', { href: `#clients/${encodeURIComponent(c.name)}` }, c.name),
          el('span', { class: 'why' }, [c.industry || '未分產業', lead ? '' : '尚無主責', c.othersAssigned ? '其他部門也在跟' : ''].filter(Boolean).join(' · ')),
        ],
        'title'
      ),
      td('分級', el('span', { class: `tag ${c.tier === 'key' ? 'accent' : c.tier === 'prospect' ? 'plain' : 'editorial'}` }, TIER[c.tier] || c.tier)),
      td('近 90 天競媒廣編', c.ads90 ? el('span', { class: 'num' }, `${c.ads90} 篇`) : el('span', { class: 'label' }, '0')),
      td('提案', c.proposals ? el('span', { class: 'num' }, `${c.openProposals}／${c.proposals}`) : el('span', { class: 'label' }, '0')),
      ...users.map((u) => cell(c, u, refresh)),
      td('指派', addSelect(c, refresh), 'm-only')
    );
    return tr;
  }

  // 重點客戶排最前，其次潛在、待評估；同級維持名單順序
  const ORDER = { key: 0, prospect: 1, review: 2 };
  d.clients.sort((a, b) => (ORDER[a.tier] ?? 3) - (ORDER[b.tier] ?? 3));
  const shown = () =>
    d.clients.filter((c) => {
      if (f.q && !c.name.includes(f.q)) return false;
      if (f.tier && c.tier !== f.tier) return false;
      if (f.industry && c.industry !== f.industry) return false;
      if (f.unassigned && c.assignees.some((a) => users.some((u) => u.email === a.email))) return false;
      return true;
    });
  const countLine = el('span', { class: 'label' });
  const paint = () => {
    const list = shown();
    body.replaceChildren(...list.map(row));
    countLine.textContent = `${list.length}／${d.clients.length} 家客戶`;
  };

  // ---- 篩選列 ----
  const q = el('input', { type: 'search', placeholder: '找客戶', 'aria-label': '找客戶', value: f.q });
  q.addEventListener('input', () => ((f.q = q.value.trim()), paint()));
  const tierSeg = el(
    'div',
    { class: 'seg', role: 'group', 'aria-label': '客戶分級' },
    ...[['', '全部'], ...Object.entries(TIER)].map(([k, v]) => el('button', { type: 'button', 'aria-pressed': String(f.tier === k), onclick: (e) => { f.tier = k; for (const b of e.target.parentNode.children) b.setAttribute('aria-pressed', String(b === e.target)); paint(); } }, v))
  );
  const ind = el('select', { 'aria-label': '產業' }, el('option', { value: '' }, '全部產業'), ...industries.map((x) => el('option', { value: x, selected: x === f.industry ? true : null }, x)));
  ind.addEventListener('change', () => ((f.industry = ind.value), paint()));
  const depts = [...new Set(d.users.filter((u) => u.role === 'sales').map((u) => u.dept).filter(Boolean))];
  const dept =
    d.scope === 'all' && depts.length > 1
      ? el('select', { 'aria-label': '部門' }, el('option', { value: '' }, '全部部門'), ...depts.map((x) => el('option', { value: x, selected: x === f.dept ? true : null }, x)))
      : null;
  dept?.addEventListener('change', () => ((f.dept = dept.value), go()));
  const un = el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: f.unassigned ? true : null, onchange: (e) => ((f.unassigned = e.target.checked), paint()) }), '只看未指派');

  // ---- 摘要：重點與潛在客戶的指派狀況、每位業務負責量（指派後即時更新） ----
  const summary = el('div');
  const loadBox = el('div');
  function drawSummary() {
    const focus = d.clients.filter((c) => c.tier !== 'review');
    const inScope = (c) => c.assignees.some((a) => users.some((u) => u.email === a.email));
    const led = focus.filter((c) => c.assignees.some((a) => a.role === 'lead')).length;
    const none = focus.filter((c) => !inScope(c) && !c.othersAssigned).length;
    const active = focus.filter((c) => c.ads90 > 0).length;
    const ranked = users
      .map((u) => ({ u, lead: d.clients.filter((c) => roleOf(c, u.email) === 'lead').length, sup: d.clients.filter((c) => roleOf(c, u.email) === 'support').length }))
      .sort((x, y) => y.lead + y.sup - (x.lead + x.sup));
    summary.replaceChildren(
      kpis(
        kpi('star', '重點與潛在客戶', focus.length, '家'),
        kpi('check', '已有主責', led, '家', el('span', { class: 'delta muted' }, `占 ${focus.length ? Math.round((led / focus.length) * 100) : 0}%`)),
        kpi('alert', '還沒人負責', none, '家', null, { warn: none > 0 }),
        kpi('activity', '近 90 天競媒有廣編', active, '家', el('span', { class: 'delta muted' }, '可優先提案'))
      )
    );
    loadBox.replaceChildren(
      users.length
        ? card(
            '每位業務負責量',
            legend([['var(--c-ink)', '主責'], ['var(--c-accent)', '協同']]),
            barList(
              ranked.map(({ u, lead, sup }) => ({ label: short(u), sub: [u.dept, u.role === 'vp' ? '副總經理' : u.role === 'gm' ? '總經理' : ''].filter(Boolean).join(' · '), value: lead + sup, parts: [['var(--c-ink)', lead, '主責'], ['var(--c-accent)', sup, '協同']] })),
              { unit: '家' }
            )
          )
        : null
    );
  }
  drawSummary();

  // ---- 拖放指派：把業務卡片拖到客戶列（或點卡片再點客戶列） ----
  const tray = users.length
    ? dragTray(
        users.map((u) => ({ key: u.email, label: short(u), sub: u.dept })),
        {
          hint: '把業務拖到客戶列即可指派；手機可先點業務、再點客戶',
          targetOf: (n) => n?.closest?.('tr[data-client]') || null,
          onDrop: async (email, tr) => {
            const c = d.clients.find((x) => x.name === tr.dataset.client);
            const u = users.find((x) => x.email === email);
            if (!c || !u) return;
            if (roleOf(c, email)) return msg.replaceChildren(el('div', { class: 'notice' }, `${short(u)} 已經在跟 ${c.name}，要改角色請點格子。`));
            // 還沒有主責就當主責，已有主責就當協同
            const role = c.assignees.some((a) => a.role === 'lead') ? 'support' : 'lead';
            if (await setRole(c, u, role)) {
              const next = row(c);
              tr.replaceWith(next);
              flash(next);
              msg.replaceChildren(el('div', { class: 'notice ok' }, `已指派 ${short(u)} 為 ${c.name} 的${ROLE[role]}`));
            }
          },
        }
      )
    : null;

  const scopeText = d.scope === 'all' ? '全部業務' : `${d.dept || '本部門'}業務`;
  const matrix = users.length
    ? el(
        'div',
        { class: 'matrix-wrap' },
        el('table', { class: 'table assign-grid' }, el('thead', {}, el('tr', {}, ...['客戶', '分級', '近 90 天競媒廣編', '提案'].map((h) => el('th', { scope: 'col' }, h)), ...users.map((u) => el('th', { scope: 'col', class: 'mx', title: u.email }, short(u))), el('th', { class: 'm-only' }, '指派'))), body)
      )
    : empty('還沒有可指派的業務', can('admin') ? '先到「帳號管理」新增業務。' : '請系統管理員新增本部門業務的帳號。');

  paint();
  root.replaceChildren(el('div', {},
    summary,
    msg,
    el('div', { class: 'filters' }, q, tierSeg, fold('更多篩選', el('div', { class: 'filters' }, ind, dept, un)), el('span', { class: 'spacer' }), countLine),
    tray,
    matrix,
    el('p', { class: 'label' }, `${scopeText} · 拖放新增指派；點格子切換主責、協同、未指派；滑鼠停在格子上看近 30 天開啟次數`),
    loadBox,
    tray ? el('div', { class: 'dnd-spacer' }) : null
  ));
}

// 業務看到的版本：只有自己的客戶
function mine(d) {
  const rows = d.clients.map((c) => {
    const my = c.assignees.find((a) => a.email === me.user);
    return el(
      'tr',
      {},
      td('客戶', [el('a', { href: `#clients/${encodeURIComponent(c.name)}` }, c.name), el('span', { class: 'why' }, c.industry || '未分產業')], 'title'),
      td('我的角色', ROLE[my?.role] || ''),
      td('分級', TIER[c.tier] || c.tier),
      td('近 90 天競媒廣編', c.ads90 ? el('span', { class: 'num' }, `${c.ads90} 篇`) : el('span', { class: 'label' }, '0')),
      td('最近一篇', c.lastAd ? el('span', { class: 'num' }, String(c.lastAd).slice(0, 10)) : null),
      td('我的提案', c.proposals ? el('span', { class: 'num' }, `${c.openProposals}／${c.proposals}`) : null),
      td('指派時間', my?.at ? el('span', { class: 'num' }, twTime(my.at)) : null)
    );
  });
  return el(
    'div',
    {},
    el('p', { class: 'label' }, '主管指派給你的客戶。要新增或調整，請找副總經理。'),
    rows.length ? table(['客戶', '我的角色', '分級', '近 90 天競媒廣編', '最近一篇', '我的提案', '指派時間'], rows) : empty('目前沒有指派給你的客戶', '主管指派後會出現在這裡。')
  );
}
