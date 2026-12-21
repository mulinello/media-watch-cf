// 客戶：左邊客戶清單（依產業分組、分級篩選、搜尋），右邊一家客戶的競媒廣編、檔期、提案、拜訪筆記。
// 業務只看得到指派給自己的客戶；副總經理看全部客戶與本部門業務的筆記提案；總經理、系統管理員全部。
// 端點（/api/assignments、/api/client、/api/notes、/api/client-meta）由多人使用版提供。
import { el, icon, empty, safeUrl, fmtDate, tag, td, table, LABEL } from '../dom.js';
import { barList } from '../charts.js';
import { api } from '../api.js';
import { me, can } from '../me.js';
import { openProposal, chip, STATUS, toast, clientDatalist, timeTw, select, input, field, textarea, dialog, fold } from '../ui.js';

export const TIER = { key: '重點', prospect: '潛在', review: '待核對' };
const nameOf = (users, email) => users.find((u) => u.email === email)?.name || email;
const store = (k, v) => {
  try {
    if (v === undefined) return sessionStorage.getItem(k);
    sessionStorage.setItem(k, v);
  } catch {
    return null; // 無痕模式等情況存不了，只影響記住篩選
  }
  return null;
};

export default async function clientdesk({ param, go }) {
  const asg = await api('/api/assignments');
  const users = asg.users || [];
  clientDatalist(asg.clients.map((c) => c.name));
  let tier = store('mw-desk-tier') ?? (asg.scope === 'mine' ? '' : 'key');
  let q = '';
  const open = new Set(JSON.parse(store('mw-desk-open') || '[]'));
  const list = el('div', { class: 'desk-list' });
  const detail = el('section', { class: 'desk-detail', 'aria-live': 'polite' });

  const tierSeg = el('div', { class: 'seg', role: 'group', 'aria-label': '分級' });
  const drawSeg = () =>
    tierSeg.replaceChildren(
      ...[['', '全部'], ...Object.entries(TIER)].map(([k, t]) =>
        el('button', { type: 'button', 'aria-pressed': String(tier === k), onclick: () => ((tier = k), store('mw-desk-tier', k), drawSeg(), drawList()) }, t, el('span', { class: 'num' }, ` ${asg.clients.filter((c) => !k || c.tier === k).length}`))
      )
    );
  const qIn = el('input', { type: 'search', placeholder: '搜尋客戶或產業', 'aria-label': '搜尋客戶' });
  qIn.addEventListener('input', () => ((q = qIn.value.trim()), drawList()));

  function drawList() {
    if (!asg.clients.length) {
      list.replaceChildren(empty(asg.scope === 'mine' ? '還沒有指派給你的客戶' : '還沒有客戶', asg.scope === 'mine' ? '請主管在「管理／客戶 × 業務」指派。競媒資料仍可在「搜尋」查詢。' : '按「新增客戶」建立。'));
      return;
    }
    const rows = asg.clients.filter((c) => (!tier || c.tier === tier) && (!q || c.name.includes(q) || (c.industry || '').includes(q)));
    if (!rows.length) {
      list.replaceChildren(empty('沒有符合的客戶', '換個分級或清除搜尋字。'));
      return;
    }
    const groups = new Map();
    for (const c of rows) {
      const k = c.industry || '未分類';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    }
    list.replaceChildren(
      ...[...groups.entries()].map(([ind, cs]) => {
        const isOpen = open.has(ind) || !!q || cs.some((c) => c.name === param);
        const head = el('button', { type: 'button', class: 'grp-head', 'aria-expanded': String(isOpen) }, el('b', {}, ind), el('span', { class: 'label num' }, `${cs.length} 家`));
        const body = el(
          'ul',
          { class: 'grp-body', hidden: isOpen ? null : true },
          ...cs.map((c) => {
            const lead = c.assignees?.find((x) => x.role === 'lead');
            // 清單只留一行重點：有廣編就顯示篇數，主管另外看主責
            const meta = [c.ads90 ? `近 90 天廣編 ${c.ads90}` : '', asg.scope !== 'mine' ? (lead ? nameOf(users, lead.email) : '未指派') : ''].filter(Boolean).join(' · ');
            return el('li', {}, el('a', { href: `#clients/${encodeURIComponent(c.name)}`, 'aria-current': c.name === param ? 'page' : null }, el('span', { class: 'c-name' }, c.name), meta ? el('span', { class: 'label' }, meta) : null));
          })
        );
        head.addEventListener('click', () => {
          const o = body.hidden;
          body.hidden = !o;
          head.setAttribute('aria-expanded', String(o));
          o ? open.add(ind) : open.delete(ind);
          store('mw-desk-open', JSON.stringify([...open]));
        });
        return el('div', { class: 'grp' }, head, body);
      })
    );
  }

  const addBtn = can('sales') ? el('button', { type: 'button', class: 'btn', onclick: () => addClient(go) }, icon('plus'), '新增客戶') : null;

  drawSeg();
  drawList();
  if (param) loadDetail(param, detail, users, () => go(`clients/${encodeURIComponent(param)}`));
  else detail.append(el('div', { class: 'empty' }, el('strong', {}, '選一家客戶'), asg.clients.length ? '看這家客戶的競媒廣編、檔期、提案與拜訪筆記。' : ''));

  const scopeText = asg.scope === 'mine' ? '你負責的客戶。' : asg.scope === 'dept' ? `全部客戶；筆記與提案顯示${me.dept || '本'}部門業務的。` : '全部客戶，以及全部業務的筆記與提案。';
  return el(
    'div',
    { class: param ? 'desk has-detail' : 'desk' },
    el('aside', { class: 'desk-side', title: scopeText }, el('div', { class: 'filters' }, qIn), el('div', { class: 'filters' }, tierSeg, addBtn), list),
    detail
  );
}

function addClient(go) {
  const n = input('', { required: true, maxlength: '40' });
  const ind = input('', { maxlength: '20', placeholder: '例：學校、醫療' });
  const t = select('prospect', Object.entries(TIER));
  dialog('新增客戶', [field('客戶名稱', n), field('產業', ind), field('分級', t), el('p', { class: 'label' }, '這裡只建立業務用的客戶卡。要讓雷達用這個名字判定廣編，請系統管理員加到「管理／客戶名單」。')], async () => {
    await api('/api/client-meta', { name: n.value.trim(), industry: ind.value.trim(), tier: t.value });
    toast('已新增客戶');
    go(`clients/${encodeURIComponent(n.value.trim())}`);
  }, '建立');
}

async function loadDetail(name, box, users, refresh) {
  box.replaceChildren(el('div', { class: 'progress' }));
  let c;
  try {
    c = await api(`/api/client?name=${encodeURIComponent(name)}`);
  } catch (e) {
    box.replaceChildren(
      e.status === 403
        ? empty('沒有權限查看這家客戶', '這家客戶沒有指派給你。需要的話請主管在「管理／客戶 × 業務」指派。')
        : el('div', { class: 'notice error', role: 'alert' }, `載入失敗：${e.message}`)
    );
    return;
  }
  // canEdit 由後端依指派決定；舊版後端沒有這個欄位時沿用角色判斷
  const tierSel = (c.canEdit ?? can('sales')) ? select(c.meta?.tier || 'review', Object.entries(TIER), { 'aria-label': '分級' }) : null;
  tierSel?.addEventListener('change', async () => {
    try {
      await api('/api/client-meta', { name, tier: tierSel.value, industry: c.industry });
      toast(`已改為${TIER[tierSel.value]}`);
    } catch (e) {
      toast(`分級沒有存到：${e.message}`);
    }
  });
  const head = el(
    'div',
    { class: 'card-h' },
    el('div', { class: 'desk-title' }, c.industry ? el('span', { class: 'label' }, c.industry) : null, el('h3', {}, name)),
    el('div', { class: 'card-tools' }, tierSel, el('a', { class: 'btn', href: `#search/${encodeURIComponent(name)}` }, icon('search'), '搜尋競媒'), el('button', { type: 'button', class: 'btn primary', onclick: () => openProposal({ client: name, industry: c.industry || '' }, refresh) }, icon('plus'), '新增提案'))
  );
  // 負責業務、別名、是否在雷達判定名單：不常需要，收起
  const assignees = fold(
    'desk-info',
    '客戶資料',
    el('p', { class: 'label' }, c.inList ? '在雷達判定名單內' : '不在雷達判定名單，競媒廣編只比對作者欄的機構名', c.aliases?.length ? `；別名：${c.aliases.join('、')}` : ''),
    el('p', { class: 'label' },
    '負責業務：',
    c.assignees?.length ? c.assignees.map((a) => `${nameOf(users, a.email)}（${a.role === 'lead' ? '主責' : '協同'}）`).join('、') : '未指派',
    can('vp') ? [' ', el('a', { href: '#admin/assign' }, '調整指派')] : null)
  );

  const panes = [
    ['ads', `競媒廣編 ${c.articles.length}`],
    ['campaigns', `檔期 ${c.campaigns.length}`],
    ['proposals', `提案 ${c.proposals.length}`],
    ['notes', `筆記 ${c.notes.length}`],
  ];
  let cur = sessionStorage.getItem('mw-desk-pane') || 'ads';
  if (!panes.some(([k]) => k === cur)) cur = 'ads';
  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': '客戶資料' });
  const pane = el('div', { class: 'desk-pane' });
  const drawSeg = () => seg.replaceChildren(...panes.map(([k, t]) => el('button', { type: 'button', 'aria-pressed': String(cur === k), onclick: () => ((cur = k), sessionStorage.setItem('mw-desk-pane', k), drawSeg(), drawPane()) }, t)));

  function drawPane() {
    if (cur === 'ads') {
      pane.replaceChildren(
        c.articles.length
          ? table(
              ['判定', '標題', '媒體', '發布'],
              c.articles.slice(0, 60).map((h) =>
                el(
                  'tr',
                  {},
                  td('判定', tag(h.verdict), 'nowrap'),
                  td('標題', el('a', { href: safeUrl(h.url), target: '_blank', rel: 'noopener noreferrer' }, h.title), 'title'),
                  td('媒體', c.names?.[h.source] || h.source, 'nowrap'),
                  td('發布', el('span', { class: 'num' }, fmtDate(h.date)), 'nowrap')
                )
              ),
              'compact'
            )
          : empty('競媒近期沒有提到這家客戶', c.inList ? '有新的廣編或報導時會出現在這裡。' : '這家客戶不在雷達判定名單，請系統管理員加到客戶名單後才會比對。')
      );
    } else if (cur === 'campaigns') {
      pane.replaceChildren(
        c.campaigns.length
          ? el(
              'ul',
              { class: 'plain campaigns' },
              ...c.campaigns.map((k) =>
                el(
                  'li',
                  {},
                  k.active ? chip('進行中', 'accent') : null,
                  el('b', { class: 'num' }, ` ${k.start} 至 ${k.end}`),
                  ` ${k.n} 篇`,
                  k.theme ? `，主題：${k.theme}` : '',
                  el('span', { class: 'label' }, ` ${Object.entries(k.bySource || {}).map(([s, n]) => `${c.names?.[s] || s} ${n}`).join('、')}`)
                )
              )
            )
          : empty('沒有推估出檔期', '同一廣告主相隔 21 天內的廣編會合成一檔。')
      );
    } else if (cur === 'proposals') {
      pane.replaceChildren(
        c.proposals.length
          ? table(
              ['進度', '題目', '下一步', '預計', ''],
              c.proposals.map((p) =>
                el(
                  'tr',
                  {},
                  td('進度', chip(STATUS[p.status] || p.status), 'nowrap'),
                  td('題目', p.title, 'title'),
                  td('下一步', p.next_step || ''),
                  td('預計', el('span', { class: 'num' }, p.due || '—'), 'nowrap'),
                  td('', el('button', { type: 'button', class: 'btn', onclick: () => openProposal(p, refresh) }, '編輯'), 'actions')
                )
              )
            )
          : empty('還沒有提案', '按上方「新增提案」，或在搜尋結果把文章加入提案。')
      );
    } else {
      pane.replaceChildren(...notes(name, c.notes, users, refresh));
    }
  }
  drawSeg();
  drawPane();
  const back = el('a', { class: 'desk-back', href: '#clients' }, '← 全部客戶');
  box.replaceChildren(back, el('div', { class: 'card' }, head, snapshot(c), assignees), el('div', { class: 'filters' }, seg), pane);
}

function notes(name, list, users, refresh) {
  const t = textarea('', { placeholder: '拜訪紀錄、窗口、預算時程（只有你、你的主管與系統管理員看得到）', rows: '3', maxlength: '5000', 'aria-label': '新增筆記' });
  const add = el('button', { type: 'button', class: 'btn primary' }, '新增筆記');
  const msg = el('span', { class: 'inline-msg', role: 'status' });
  add.addEventListener('click', async () => {
    if (!t.value.trim()) return;
    add.disabled = true;
    try {
      await api('/api/notes', { client: name, body: t.value });
      refresh();
    } catch (e) {
      msg.className = 'inline-msg error';
      msg.textContent = `沒有存到：${e.message}`;
      add.disabled = false;
    }
  });
  return [
    el('div', { class: 'card note-new' }, t, el('div', { class: 'filters end' }, msg, add)),
    ...list.map((n) => {
      const mine = n.owner === me.user;
      const body = el('p', { class: 'note-body' }, n.body);
      const edit = () => {
        const ta = textarea(n.body, { rows: '4', maxlength: '5000', 'aria-label': '編輯筆記' });
        const save = el('button', { type: 'button', class: 'btn primary', onclick: async () => (await api('/api/notes', { id: n.id, client: name, body: ta.value }), refresh()) }, '儲存');
        body.replaceWith(el('div', {}, ta, el('div', { class: 'filters end' }, save)));
      };
      return el(
        'div',
        { class: 'card note' },
        body,
        el(
          'div',
          { class: 'filters' },
          el('span', { class: 'label' }, `${mine ? '我' : nameOf(users, n.owner)} · ${timeTw(n.updated_at)}`),
          el('span', { class: 'spacer' }),
          mine ? el('button', { type: 'button', class: 'btn', onclick: edit }, icon('edit'), '編輯') : null,
          mine ? el('button', { type: 'button', class: 'btn', onclick: async () => confirm('刪除這則筆記？刪除後無法復原。') && (await api('/api/notes', { id: n.id, client: name, delete: true }), refresh()) }, icon('trash'), '刪除') : null
        )
      );
    }),
  ];
}

// 客戶快照：四個數字加各媒體判定分布，先看圖再決定要不要往下看明細
const VERDICT_COLOR = { sponsored: 'var(--c-sponsored)', exec: 'var(--c-exec)', suspect: 'var(--c-suspect)', editorial: 'var(--c-line-strong)' };
function snapshot(c) {
  const sp = c.articles.filter((h) => h.verdict === 'sponsored').length;
  const last = c.articles.map((h) => h.date).filter(Boolean).sort().pop();
  const open = c.proposals.filter((p) => ['idea', 'researching', 'pitched'].includes(p.status)).length;
  const tile = (ic, label, v, unit) => el('li', {}, el('span', { class: 'kpi-ic' }, icon(ic)), el('span', { class: 'st-l' }, label), el('span', { class: 'st-v num' }, String(v), unit ? el('small', {}, unit) : null));
  const bySrc = {};
  for (const h of c.articles) (bySrc[h.source] ||= {})[h.verdict] = (bySrc[h.source]?.[h.verdict] || 0) + 1;
  const rows = Object.entries(bySrc)
    .map(([src, v]) => ({ label: c.names?.[src] || src, value: Object.values(v).reduce((a, b) => a + b, 0), parts: Object.keys(VERDICT_COLOR).map((k) => [VERDICT_COLOR[k], v[k] || 0, LABEL[k]]) }))
    .sort((a, b) => b.value - a.value);
  return el(
    'div',
    { class: 'snapshot' },
    el(
      'ul',
      { class: 'stat-tiles' },
      tile('megaphone', '確定廣編', sp, '篇'),
      tile('calendar', '進行中檔期', c.campaigns.filter((k) => k.active).length, '檔'),
      tile('bulb', '進行中提案', open, '件'),
      tile('clock', '最近一篇', last ? fmtDate(last).slice(5).replace('-', '/') : '—')
    ),
    rows.length ? el('div', { class: 'snap-media' }, el('p', { class: 'label' }, '各媒體提到這家客戶的文章（依判定）'), barList(rows)) : null
  );
}
