// 客戶筆記：左邊客戶清單（依產業分組、分級篩選），右邊一家客戶的概況、提案、筆記、團隊情報。
// 業務只看得到指派給自己的客戶；副總經理看全部客戶與本部門業務的筆記提案；總經理、管理員全部。
import { el, icon, empty, safeUrl, fmtDate } from '../dom.js';
import { api } from '../api.js';
import { me, can } from '../me.js';
import { articleCard, openProposal, openIntel, chip, STATUS, INTEL_KIND, toast, clientDatalist, timeTw, select, input, field, textarea } from '../ui.js';

export const TIER = { key: '重點', prospect: '潛在', review: '待核對' };
const nameOf = (users, email) => users.find((u) => u.email === email)?.name || email;

export default async function clientdesk({ param, go }) {
  const [asg, counts, ul] = await Promise.all([api('/api/assignments'), api('/api/notes'), api('/api/users')]);
  const users = ul.users;
  clientDatalist(asg.clients.map((c) => c.name));
  let tier = sessionStorage.getItem('mw-desk-tier') || (asg.scope === 'mine' ? '' : 'key');
  let q = '';
  const open = new Set(JSON.parse(sessionStorage.getItem('mw-desk-open') || '[]'));
  const list = el('div', { class: 'client-list' });
  const detail = el('section', { class: 'client-detail', 'aria-live': 'polite' });

  const tierSeg = el('div', { class: 'seg', role: 'group', 'aria-label': '分級' });
  const drawSeg = () =>
    tierSeg.replaceChildren(
      ...[['', '全部'], ...Object.entries(TIER)].map(([k, t]) =>
        el('button', { type: 'button', 'aria-pressed': String(tier === k), onclick: () => ((tier = k), sessionStorage.setItem('mw-desk-tier', k), drawSeg(), drawList()) }, t, el('span', { class: 'num' }, ` ${asg.clients.filter((c) => !k || c.tier === k).length}`))
      )
    );
  const qIn = el('input', { type: 'search', class: 'field', placeholder: '搜尋客戶或產業', 'aria-label': '搜尋客戶' });
  qIn.addEventListener('input', () => ((q = qIn.value.trim()), drawList()));

  function drawList() {
    const rows = asg.clients.filter((c) => (!tier || c.tier === tier) && (!q || c.name.includes(q) || (c.industry || '').includes(q)));
    if (!asg.clients.length) {
      list.replaceChildren(empty(asg.scope === 'mine' ? '還沒有指派給你的客戶' : '還沒有客戶', asg.scope === 'mine' ? '請副總經理或總經理在「客戶 × 業務」指派。競媒資料仍可在「競媒海巡」查詢。' : '按「新增客戶」建立。'));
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
        const isOpen = open.has(ind) || !!q;
        const head = el('button', { type: 'button', class: 'grp-head', 'aria-expanded': String(isOpen) }, el('b', {}, ind), el('span', { class: 'label' }, `${cs.length} 家`));
        const body = el(
          'ul',
          { class: 'grp-body', hidden: isOpen ? null : true },
          ...cs.map((c) =>
            el(
              'li',
              {},
              el(
                'a',
                { href: `#clients/${encodeURIComponent(c.name)}`, 'aria-current': c.name === param ? 'page' : null },
                el('span', { class: 'c-name' }, c.name),
                el('span', { class: 'label' }, [TIER[c.tier], c.assignees.find((x) => x.role === 'lead') ? `主責 ${nameOf(users, c.assignees.find((x) => x.role === 'lead').email)}` : asg.scope !== 'mine' ? '未指派' : '', counts[c.name] ? `筆記 ${counts[c.name]}` : '', c.ads90 ? `廣編 ${c.ads90}` : ''].filter(Boolean).join(' · '))
              )
            )
          )
        );
        head.addEventListener('click', () => {
          const o = body.hidden;
          body.hidden = !o;
          head.setAttribute('aria-expanded', String(o));
          o ? open.add(ind) : open.delete(ind);
          sessionStorage.setItem('mw-desk-open', JSON.stringify([...open]));
        });
        return el('div', { class: 'grp' }, head, body);
      })
    );
    if (!rows.length) list.replaceChildren(empty('沒有符合的客戶', '換個分級或清除搜尋字。'));
  }

  const addBtn = can('sales')
    ? el(
        'button',
        {
          type: 'button',
          class: 'btn primary',
          onclick: () => {
            const n = input('', { required: true, maxlength: '40' });
            const ind = input('', { maxlength: '20', placeholder: '例：學校、醫療' });
            const t = select('prospect', Object.entries(TIER));
            const d = document.createElement('dialog');
            d.className = 'dlg';
            const f = el(
              'form',
              {},
              el('header', {}, el('h2', {}, '新增客戶')),
              el('div', { class: 'dlg-body' }, field('客戶名稱', n), field('產業', ind), field('分級', t), el('p', { class: 'label' }, '這裡只建立業務用的客戶卡。要讓雷達用這個名字判定廣編，請管理員加到「競媒海巡／客戶名單」。')),
              el('footer', {}, el('button', { type: 'button', class: 'btn', onclick: () => d.close() }, '取消'), el('button', { type: 'submit', class: 'btn primary' }, '建立'))
            );
            f.addEventListener('submit', async (e) => {
              e.preventDefault();
              await api('/api/client-meta', { name: n.value.trim(), industry: ind.value.trim(), tier: t.value });
              d.close();
              go(`clients/${n.value.trim()}`);
            });
            d.append(f);
            d.addEventListener('close', () => d.remove());
            document.body.append(d);
            d.showModal();
          },
        },
        icon('plus'),
        '新增客戶'
      )
    : null;

  drawSeg();
  drawList();
  if (param) loadDetail(param, detail, { users, asg, refresh: () => go(`clients/${param}`) });
  else detail.append(el('div', { class: 'card placeholder' }, asg.clients.length ? '選一家客戶，看競媒動態、提案與拜訪筆記。' : ''));

  return el(
    'div',
    {},
    el('header', { class: 'page-head' }, el('div', {}, el('p', { class: 'kicker' }, 'The Intelligence Desk'), el('h1', {}, '客戶筆記'), el('p', { class: 'sub' }, asg.scope === 'mine' ? '你負責的客戶：看競媒動態、想提案、記筆記。' : asg.scope === 'dept' ? `全部客戶；筆記與提案顯示${me.dept || ''}部門業務的。` : '全部客戶與全部業務的筆記、提案。'))),
    el('div', { class: 'desk' }, el('aside', { class: 'desk-side' }, qIn, el('div', { class: 'row' }, tierSeg, addBtn), list), detail)
  );
}

async function loadDetail(name, box, { users, refresh }) {
  box.replaceChildren(el('div', { class: 'progress' }));
  let c;
  try {
    c = await api(`/api/client?name=${encodeURIComponent(name)}`);
  } catch (e) {
    box.replaceChildren(el('div', { class: 'notice error' }, `載入失敗：${e.message}`));
    return;
  }
  const savedIds = new Set((await api('/api/saved')).map((x) => x.id));
  const tierSel = can('sales') ? select(c.meta?.tier || 'review', Object.entries(TIER), { 'aria-label': '分級' }) : null;
  tierSel?.addEventListener('change', async () => {
    await api('/api/client-meta', { name, tier: tierSel.value, industry: c.industry });
    toast(`已改為${TIER[tierSel.value]}客戶`);
  });
  const head = el(
    'div',
    { class: 'detail-head' },
    el('div', {}, el('p', { class: 'label' }, [c.industry, c.inList ? '雷達判定名單內' : '雷達名單外'].filter(Boolean).join(' · ')), el('h2', {}, name), c.aliases.length ? el('p', { class: 'label' }, `別名：${c.aliases.join('、')}`) : null),
    el(
      'div',
      { class: 'row' },
      tierSel,
      el('button', { type: 'button', class: 'btn primary', onclick: () => openProposal({ client: name, industry: c.industry || '' }, refresh) }, icon('plus'), '新增提案'),
      el('a', { class: 'btn', href: `#watch/search/client=${encodeURIComponent(name)}&verdict=sponsored,exec,suspect,editorial&range=` }, icon('search'), '搜尋競媒')
    )
  );
  const assignees = el(
    'p',
    { class: 'assignees' },
    el('span', { class: 'label' }, '負責業務：'),
    c.assignees.length ? c.assignees.map((a) => chip(`${nameOf(users, a.email)}（${a.role === 'lead' ? '主責' : '協同'}）`, a.role === 'lead' ? 'client' : '')) : el('span', { class: 'label' }, '未指派'),
    can('vp') ? el('a', { href: '#assign', class: 'linkbtn' }, '調整指派') : null
  );

  const tabNames = [
    ['overview', `競媒動態 ${c.articles.length}`],
    ['proposals', `提案 ${c.proposals.length}`],
    ['notes', `筆記 ${c.notes.length}`],
    ['intel', `團隊情報 ${c.intel.length}`],
  ];
  let cur = sessionStorage.getItem('mw-desk-tab') || 'overview';
  const tabBar = el('div', { class: 'seg wide', role: 'tablist' });
  const pane = el('div', { class: 'pane' });
  const drawTabs = () =>
    tabBar.replaceChildren(...tabNames.map(([k, t]) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(cur === k), 'aria-pressed': String(cur === k), onclick: () => ((cur = k), sessionStorage.setItem('mw-desk-tab', k), drawTabs(), drawPane()) }, t)));

  function drawPane() {
    if (cur === 'overview') {
      const camp = c.campaigns.length
        ? el(
            'div',
            { class: 'card' },
            el('h3', {}, '推估檔期'),
            el(
              'ul',
              { class: 'plain' },
              ...c.campaigns.slice(0, 6).map((k) => el('li', {}, k.active ? chip('進行中', 'client') : null, el('b', {}, ` ${k.start} 至 ${k.end}`), ` ${k.n} 篇`, k.theme ? ` 主題：${k.theme}` : '', ' ', Object.entries(k.bySource).map(([s, n]) => `${c.names[s] || s} ${n}`).join('、')))
            )
          )
        : null;
      pane.replaceChildren(
        ...[
          camp,
          c.articles.length ? el('div', { class: 'cards' }, ...c.articles.slice(0, 30).map((h) => articleCard(h, { names: c.names, terms: [name, ...c.aliases], savedIds, onChange: refresh }))) : empty('競媒近期沒有提到這家客戶', c.inList ? '有新的廣編或報導時會出現在這裡。' : '這家客戶不在雷達判定名單，請管理員加到客戶名單後才會比對。'),
        ].filter(Boolean)
      );
    } else if (cur === 'proposals') {
      pane.replaceChildren(
        c.proposals.length
          ? el(
              'ul',
              { class: 'list' },
              ...c.proposals.map((p) =>
                el(
                  'li',
                  { class: 'card' },
                  el('div', { class: 'row' }, chip(STATUS[p.status]), el('b', {}, p.title), el('span', { class: 'spacer' }), el('button', { type: 'button', class: 'linkbtn', onclick: () => openProposal(p, refresh) }, '編輯')),
                  p.angle ? el('p', {}, p.angle) : null,
                  el('p', { class: 'label' }, [p.next_step ? `下一步：${p.next_step}` : '', p.due ? `預計 ${p.due}` : '', `建立者 ${nameOf(users, p.owner)}`, `更新 ${timeTw(p.updated_at)}`].filter(Boolean).join(' · '))
                )
              )
            )
          : empty('還沒有提案', '從競媒文章按「加入提案機會」，或按上方「新增提案」。')
      );
    } else if (cur === 'notes') {
      const t = textarea('', { placeholder: '拜訪紀錄、窗口、預算時程…（只有你、你的副總經理、總經理與管理員看得到）', rows: '3', maxlength: '5000', 'aria-label': '新增筆記' });
      const add = el('button', { type: 'button', class: 'btn primary' }, '新增筆記');
      add.addEventListener('click', async () => {
        if (!t.value.trim()) return;
        add.disabled = true;
        await api('/api/notes', { client: name, body: t.value });
        refresh();
      });
      pane.replaceChildren(
        el('div', { class: 'card' }, t, el('div', { class: 'row end' }, add)),
        ...c.notes.map((n) => {
          const mine = n.owner === me.user;
          const body = el('p', { class: 'note-body' }, n.body);
          return el(
            'div',
            { class: 'card note' },
            body,
            el(
              'p',
              { class: 'label row' },
              `${mine ? '我' : nameOf(users, n.owner)} · ${timeTw(n.updated_at)}`,
              el('span', { class: 'spacer' }),
              mine
                ? el(
                    'button',
                    {
                      type: 'button',
                      class: 'linkbtn',
                      onclick: async () => {
                        const ta = textarea(n.body, { rows: '4', maxlength: '5000' });
                        const save = el('button', { type: 'button', class: 'btn primary', onclick: async () => (await api('/api/notes', { id: n.id, client: name, body: ta.value }), refresh()) }, '儲存');
                        body.replaceWith(el('div', {}, ta, el('div', { class: 'row end' }, save)));
                      },
                    },
                    '編輯'
                  )
                : null,
              mine ? el('button', { type: 'button', class: 'linkbtn danger', onclick: async () => (await api('/api/notes', { id: n.id, client: name, delete: true }), refresh()) }, '刪除') : null
            )
          );
        })
      );
    } else {
      pane.replaceChildren(
        can('sales') ? el('div', { class: 'row end' }, el('button', { type: 'button', class: 'btn', onclick: () => openIntel({ clients: [name], industry: c.industry }, [c.industry || '其他'], refresh) }, icon('plus'), '新增情報')) : null,
        ...(c.intel.length ? c.intel.map((x) => intelCard(x, users, refresh)) : [empty('還沒有團隊情報', '官方新聞、活動、合作紀錄可記在這裡，事實與推論分開寫。')])
      );
    }
  }
  drawTabs();
  drawPane();
  box.replaceChildren(el('div', { class: 'card' }, head, assignees), tabBar, pane);
}

export function intelCard(x, users = [], onChange) {
  const sec = (t, v) => (v ? el('div', { class: 'intel-sec' }, el('span', { class: 'label' }, t), el('p', {}, v)) : null);
  return el(
    'article',
    { class: 'card intel' },
    el('div', { class: 'card-meta' }, chip(INTEL_KIND[x.kind] || x.kind), x.industry ? el('span', { class: 'label' }, x.industry) : null, el('span', { class: 'num' }, fmtDate(x.date)), el('span', { class: 'label' }, `記錄 ${nameOf(users, x.created_by)}`)),
    el('h3', {}, x.url ? el('a', { href: safeUrl(x.url), target: '_blank', rel: 'noopener noreferrer' }, x.title) : x.title),
    sec('已知事實', x.facts),
    sec('分析推論', x.inference),
    sec('提案切角', x.angle),
    x.clients.length ? el('div', { class: 'evidence' }, ...x.clients.map((n) => el('a', { class: 'chip link', href: `#clients/${encodeURIComponent(n)}` }, n))) : null,
    el(
      'div',
      { class: 'card-actions' },
      el('button', { type: 'button', class: 'linkbtn', onclick: () => openProposal({ title: x.title, client: x.clients[0] || '', industry: x.industry || '', angle: x.angle || '', sources: x.url ? [{ title: x.title, url: x.url }] : [] }) }, icon('plus'), '保存為提案機會'),
      can('sales') && (x.created_by === me.user || can('admin')) ? el('button', { type: 'button', class: 'linkbtn', onclick: () => openIntel(x, [x.industry || '其他'], onChange) }, '編輯') : null
    )
  );
}
