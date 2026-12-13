// 廣告主帳本：把確定廣編與高層專訪按企業歸戶，標出新進、換媒體、停投與名單外企業。
// 帳本永久保存，不受文章 45 天刪除影響。名單外企業可在這裡直接加入客戶名單。
import { el, td, table, safeUrl, fmtDate, empty, tag } from '../dom.js';
import { api } from '../api.js';

const FLAG = {
  new: ['新進', 'good', '近 30 天第一次出現在任何競媒'],
  switch: ['換媒體', 'exec', '近 30 天出現在以前沒投過的媒體'],
  stopped: ['停投', 'editorial', '超過 60 天沒有出現'],
  candidate: ['名單外', 'suspect', '不在客戶名單，可能是潛在客戶'],
};
const flagTag = (f) => el('span', { class: `tag ${FLAG[f][1]}`, title: FLAG[f][2] }, FLAG[f][0]);

export default async function advertisers({ go }) {
  const [data, clients] = await Promise.all([api('/api/advertisers'), api('/api/clients')]);
  const { sources } = data;
  const list = data.advertisers;
  const pref = JSON.parse(sessionStorage.getItem('mw-adv-filter') || '{"f":"","q":""}');
  const opt = (v, t) => el('option', { value: v, selected: pref.f === v ? true : null }, t);
  const fFlag = el('select', { 'aria-label': '訊號' }, opt('', '全部廣告主'), ...Object.entries(FLAG).map(([k, [t]]) => opt(k, `${t}（${list.filter((a) => a.flags.includes(k)).length}）`)));
  const fQ = el('input', { type: 'search', placeholder: '搜尋企業', 'aria-label': '搜尋企業', value: pref.q });
  const count = el('span', { class: 'label', role: 'status' });
  const holder = el('div');

  const mix = (a) =>
    Object.entries(a.bySource)
      .sort((x, y) => y[1] - x[1])
      .map(([s, n]) => `${sources[s] || s} ${n}`)
      .join('・');

  // 名單外企業：選產業後加入客戶名單；存檔後伺服器會自動重判全庫
  const addForm = (a, row) => {
    const pick = el('select', { 'aria-label': `${a.name} 要加入的產業` }, ...clients.industries.map((ind, i) => el('option', { value: String(i) }, ind.name)));
    const msg = el('span', { class: 'inline-msg', role: 'status' });
    const btn = el('button', { type: 'button', class: 'btn' }, '加入客戶');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      pick.disabled = true;
      const ind = clients.industries[Number(pick.value)];
      if (ind.clients.some((c) => c.name === a.name)) {
        msg.className = 'inline-msg error';
        msg.textContent = `「${a.name}」已在${ind.name}`;
        return;
      }
      ind.clients.push({ name: a.name, aliases: [] });
      try {
        await api('/api/clients', clients);
        msg.className = 'inline-msg ok';
        msg.textContent = `已加入${ind.name}，正在重判全部文章`;
        a.flags = a.flags.filter((f) => f !== 'candidate');
        row.querySelector('.flags')?.replaceChildren(...a.flags.map(flagTag));
        pick.remove();
        btn.remove();
      } catch (e) {
        console.error('加入客戶失敗', e);
        ind.clients.pop();
        msg.className = 'inline-msg error';
        msg.textContent = `加入失敗：${e.message}`;
        btn.disabled = false;
        pick.disabled = false;
      }
    });
    return [pick, ' ', btn, ' ', msg];
  };

  // 展開：列出這家企業的文章（來自帳本，舊文章刪除後仍可查）
  const toggle = async (a, btn, row) => {
    const next = row.nextElementSibling;
    if (next?.classList.contains('detail')) {
      next.remove();
      btn.setAttribute('aria-expanded', 'false');
      return;
    }
    btn.setAttribute('aria-expanded', 'true');
    const cell = el('td', { colspan: '6' }, el('span', { class: 'label' }, '載入中'));
    row.after(el('tr', { class: 'detail' }, cell));
    try {
      const arts = await api(`/api/advertiser?name=${encodeURIComponent(a.name)}`);
      cell.replaceChildren(
        el(
          'ul',
          { class: 'plain' },
          ...arts.map((x) => el('li', {}, tag(x.verdict), ' ', el('span', { class: 'num' }, fmtDate(x.date || x.month)), '　', sources[x.source] || x.source, '　', el('a', { href: safeUrl(x.url), target: '_blank', rel: 'noopener noreferrer' }, x.title || x.url)))
        )
      );
    } catch (e) {
      console.error('讀取文章失敗', e);
      cell.replaceChildren(el('span', { class: 'inline-msg error' }, `讀取失敗：${e.message}`));
    }
  };

  const draw = () => {
    const q = fQ.value.trim();
    sessionStorage.setItem('mw-adv-filter', JSON.stringify({ f: fFlag.value, q }));
    const rows = list.filter((a) => (!fFlag.value || a.flags.includes(fFlag.value)) && (!q || a.name.includes(q)));
    count.textContent = `${rows.length} 家`;
    if (!rows.length) {
      holder.replaceChildren(empty('沒有符合條件的廣告主', list.length ? '換一個訊號或清除搜尋字。' : '帳本還是空的：確定廣編與高層專訪會在掃描或重判後自動歸戶。'));
      return;
    }
    holder.replaceChildren(
      table(
        ['廣告主', '訊號', '篇數', '媒體分布', '最近出現', ''],
        rows.slice(0, 300).map((a) => {
          const more = el('button', { type: 'button', class: 'btn', 'aria-expanded': 'false', 'aria-label': `展開 ${a.name} 的文章` }, '文章');
          const tr = el(
            'tr',
            {},
            td('廣告主', [el('strong', {}, a.name), a.industry ? el('span', { class: 'why' }, a.industry) : null], 'title'),
            td('訊號', a.flags.map(flagTag), 'flags'),
            td('篇數', el('span', { class: 'num' }, String(a.total)), 'nowrap'),
            td('媒體分布', mix(a)),
            td('最近出現', el('span', { class: 'num' }, fmtDate(a.last)), 'nowrap'),
            td(null, more, 'actions')
          );
          more.addEventListener('click', () => toggle(a, more, tr));
          if (a.flags.includes('candidate')) tr.lastElementChild.append(' ', ...addForm(a, tr));
          return tr;
        })
      )
    );
  };
  [fFlag, fQ].forEach((x) => x.addEventListener('input', draw));
  draw();

  const n = (f) => list.filter((a) => a.flags.includes(f)).length;
  return el(
    'div',
    {},
    el('h2', {}, `廣告主 ${list.length} 家`),
    el('p', { class: 'lead' }, `新進 ${n('new')} 家、換媒體 ${n('switch')} 家、停投 ${n('stopped')} 家、名單外 ${n('candidate')} 家。`),
    el('p', { class: 'label' }, '由確定廣編與高層專訪自動歸戶，資料永久保存。名單外企業按「加入客戶」後會自動重判全部文章。', ' ', el('a', { href: '#clients', onclick: (e) => (e.preventDefault(), go('clients')) }, '管理客戶名單')),
    el('div', { class: 'filters' }, fFlag, fQ, count),
    holder
  );
}
