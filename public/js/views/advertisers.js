// 廣告主帳本：把確定廣編與高層專訪按企業歸戶，標出新進、換媒體、停投與名單外企業。
// 帳本永久保存，不受文章 45 天刪除影響。名單外企業可在這裡直接加入客戶名單。
// 檔期：同一家相隔不超過 3 週的廣編串成一檔，展開時依檔期列出走期、媒體組合與主題。
import { el, td, table, safeUrl, fmtDate, empty, tag, icon } from '../dom.js';
import { api } from '../api.js';

const FLAG = {
  new: ['新進', 'accent', '近 30 天第一次出現在任何競媒'],
  switch: ['換媒體', 'exec', '近 30 天出現在以前沒投過的媒體'],
  stopped: ['停投', 'editorial', '超過 60 天沒有出現'],
  candidate: ['名單外', 'suspect', '不在客戶名單，可能是潛在客戶'],
};
const flagTag = (f) => el('span', { class: `tag ${FLAG[f][1]}`, title: FLAG[f][2] }, FLAG[f][0]);

export default async function advertisers({ go }) {
  const [data, clients, camp] = await Promise.all([api('/api/advertisers'), api('/api/clients'), api('/api/campaigns')]);
  const { sources } = data;
  const list = data.advertisers;
  const campOf = new Map(camp.advertisers.map((a) => [a.name, a.campaigns]));
  for (const a of list) a.running = !!campOf.get(a.name)?.[0]?.active;
  const runningN = list.filter((a) => a.running).length;
  const pref = JSON.parse(sessionStorage.getItem('mw-adv-filter') || '{"f":"","q":""}');
  const opt = (v, t) => el('option', { value: v, selected: pref.f === v ? true : null }, t);
  const fFlag = el('select', { 'aria-label': '訊號' }, opt('', '全部廣告主'), opt('running', `進行中檔期（${runningN}）`), ...Object.entries(FLAG).map(([k, [t]]) => opt(k, `${t}（${list.filter((a) => a.flags.includes(k)).length}）`)));
  const fQ = el('input', { type: 'search', placeholder: '搜尋企業', 'aria-label': '搜尋企業', value: pref.q });
  const count = el('span', { class: 'label', role: 'status' });
  const holder = el('div');

  const mix = (a) =>
    Object.entries(a.bySource)
      .sort((x, y) => y[1] - x[1])
      .map(([s, n]) => `${sources[s] || s} ${n}`)
      .join('・');
  const range = (c) => (c.start === c.end ? c.start.slice(5) : `${c.start.slice(5)}–${c.end.slice(5)}`);
  const runTag = () => el('span', { class: 'tag accent', title: '最近一篇在 14 天內' }, '進行中');

  // 列表上的「最近檔期」：主題＋走期＋篇數
  const latest = (a) => {
    const c = campOf.get(a.name)?.[0];
    if (!c) return el('span', { class: 'label' }, '—');
    // 檔期標題連到最新一篇原文，另開新分頁；一檔多篇時其餘按「檔期」展開
    const theme = c.theme || '主題不詳';
    const head = c.url
      ? el('a', { href: safeUrl(c.url), target: '_blank', rel: 'noopener noreferrer', title: c.n > 1 ? '另開新頁看最新一篇原文；其他篇按「檔期」展開' : '另開新頁看原文' }, theme, ' ', icon('external'))
      : el('span', {}, theme);
    return [c.active ? runTag() : null, c.active ? ' ' : null, head, el('span', { class: 'why' }, `${range(c)}・${c.n} 篇・${Object.keys(c.bySource).length} 家媒體`)];
  };

  // 展開內容：每一檔一個區塊，標題列是走期、主題、媒體組合，底下是文章
  const campaignBlock = (c) =>
    el(
      'li',
      {},
      el(
        'div',
        { class: 'camp-head' },
        c.active ? runTag() : null,
        c.active ? ' ' : null,
        el('strong', {}, c.theme || '主題不詳'),
        el('span', { class: 'why' }, `${c.start}${c.approx ? '（約）' : ''} 至 ${c.end}，${c.days} 天，${c.n} 篇${c.exec ? `（高層專訪 ${c.exec}）` : ''}：${mix(c)}${c.themeBasis === 'series' ? '｜主題取自系列名' : c.themeBasis === 'keywords' ? '｜主題取自標題共同字詞' : ''}`)
      ),
      el(
        'ul',
        { class: 'plain' },
        ...c.articles.map((x) => el('li', {}, tag(x.verdict), ' ', el('span', { class: 'num' }, fmtDate(x.day)), '　', sources[x.source] || x.source, '　', el('a', { href: safeUrl(x.url), target: '_blank', rel: 'noopener noreferrer' }, x.title || x.url)))
      )
    );

  // 名單外企業：選產業後加入客戶名單；存檔後伺服器會自動重判全庫
  const addForm = (a, row) => {
    // 產業不預設：沒選就不能加入，避免誤歸到第一個產業
    const pick = el('select', { 'aria-label': `${a.name} 要加入的產業` }, el('option', { value: '', selected: true }, '選擇產業'), ...clients.industries.map((ind, i) => el('option', { value: String(i) }, ind.name)));
    const msg = el('span', { class: 'inline-msg', role: 'status' });
    const btn = el('button', { type: 'button', class: 'btn', disabled: true }, '加入客戶');
    pick.addEventListener('input', () => (btn.disabled = pick.value === ''));
    btn.addEventListener('click', async () => {
      if (pick.value === '') return;
      btn.disabled = true;
      pick.disabled = true;
      const ind = clients.industries[Number(pick.value)];
      if (ind.clients.some((c) => c.name === a.name)) {
        msg.className = 'inline-msg error';
        msg.textContent = `「${a.name}」已在${ind.name}`;
        pick.disabled = false;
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

  // 展開：依檔期列出這家企業的文章（來自帳本，舊文章刪除後仍可查）
  const toggle = async (a, btn, row) => {
    const next = row.nextElementSibling;
    if (next?.classList.contains('detail')) {
      next.remove();
      btn.setAttribute('aria-expanded', 'false');
      return;
    }
    btn.setAttribute('aria-expanded', 'true');
    const cell = el('td', { colspan: '7' }, el('span', { class: 'label' }, '載入中'));
    row.after(el('tr', { class: 'detail' }, cell));
    try {
      const { campaigns } = await api(`/api/campaigns?name=${encodeURIComponent(a.name)}`);
      cell.replaceChildren(
        el('p', { class: 'label' }, `共 ${campaigns.length} 檔。相隔不超過 3 週的廣編算同一檔，走期以刊出日推估。`),
        el('ul', { class: 'plain campaigns' }, ...campaigns.map(campaignBlock))
      );
    } catch (e) {
      console.error('讀取文章失敗', e);
      cell.replaceChildren(el('span', { class: 'inline-msg error' }, `讀取失敗：${e.message}`));
    }
  };

  const draw = () => {
    const q = fQ.value.trim();
    sessionStorage.setItem('mw-adv-filter', JSON.stringify({ f: fFlag.value, q }));
    const rows = list.filter((a) => (!fFlag.value || (fFlag.value === 'running' ? a.running : a.flags.includes(fFlag.value))) && (!q || a.name.includes(q)));
    count.textContent = `${rows.length} 家`;
    if (!rows.length) {
      holder.replaceChildren(empty('沒有符合條件的廣告主', list.length ? '換一個訊號或清除搜尋字。' : '帳本還是空的：確定廣編與高層專訪會在掃描或重判後自動歸戶。'));
      return;
    }
    holder.replaceChildren(
      table(
        ['廣告主', '訊號', '最近檔期', '篇數', '媒體分布', '最近出現', ''],
        rows.slice(0, 300).map((a) => {
          const more = el('button', { type: 'button', class: 'btn', 'aria-expanded': 'false', 'aria-label': `展開 ${a.name} 的檔期與文章` }, '檔期');
          const tr = el(
            'tr',
            {},
            td('廣告主', [el('a', { href: `#clients/${encodeURIComponent(a.name)}`, title: '開啟客戶頁' }, el('strong', {}, a.name)), a.industry ? el('span', { class: 'why' }, a.industry) : null], 'title'),
            td('訊號', a.flags.map(flagTag), 'flags'),
            td('最近檔期', latest(a), 'camp'),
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
    el('p', { class: 'lead' }, `進行中檔期 ${runningN} 家、新進 ${n('new')} 家、換媒體 ${n('switch')} 家、停投 ${n('stopped')} 家、名單外 ${n('candidate')} 家。`),
    el('p', { class: 'label' }, '由確定廣編與高層專訪自動歸戶，資料永久保存。名單外企業按「加入客戶」後會自動重判全部文章。', ' ', el('a', { href: '#admin/list', onclick: (e) => (e.preventDefault(), go('admin/list')) }, '管理客戶名單')),
    el('div', { class: 'filters' }, fFlag, fQ, count),
    holder
  );
}
