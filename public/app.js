// 儀表板前端。所有外來文字（標題、作者、網址）一律用 textContent 寫入，不用 innerHTML，防 XSS。
const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
};
const LABEL = { sponsored: '確定廣編', exec: '高層專訪', suspect: '疑似廣編', editorial: '一般報導' };
const safeUrl = (u) => (/^https:\/\//.test(u || '') ? u : '#');

let token = sessionStorage.getItem('mw-token') || '';
async function api(path, body) {
  const headers = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  if (r.status === 401 && !token) {
    token = prompt('請輸入 ADMIN_TOKEN（若已設定 Cloudflare Access 會自動登入）') || '';
    sessionStorage.setItem('mw-token', token);
    if (token) return api(path, body);
  }
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(data.error || r.status);
  return data;
}

let state = { tab: 'hits', data: null, saved: [] };
const TABS = { hits: '監控', saved: '已收藏', authors: '作者名冊', clients: '客戶名單', runs: '執行紀錄' };

function renderTabs() {
  const nav = $('#tabs');
  nav.replaceChildren(
    ...Object.entries(TABS).map(([k, v]) =>
      el('button', { type: 'button', class: state.tab === k ? 'on' : '', onclick: () => ((state.tab = k), render()) }, v)
    )
  );
}

function hitsView() {
  const { hits, sources } = state.data;
  const savedIds = new Set(state.saved.map((s) => s.id));
  const f = { src: el('select'), v: el('select'), ind: el('select'), q: el('input', { type: 'search', placeholder: '搜尋標題、作者、客戶' }) };
  f.src.append(el('option', { value: '' }, '全部媒體'), ...Object.entries(sources).map(([k, v]) => el('option', { value: k }, v)));
  f.v.append(el('option', { value: '' }, '全部判定'), ...Object.entries(LABEL).map(([k, v]) => el('option', { value: k }, v)));
  const inds = [...new Set(hits.flatMap((h) => h.industries))];
  f.ind.append(el('option', { value: '' }, '全部產業'), ...inds.map((i) => el('option', { value: i }, i)));
  const tbody = el('tbody');
  const draw = () => {
    const q = f.q.value.trim();
    const rows = hits.filter(
      (h) =>
        (!f.src.value || h.source === f.src.value) &&
        (!f.v.value || h.verdict === f.v.value) &&
        (!f.ind.value || h.industries.includes(f.ind.value)) &&
        (!q || [h.title, h.author, ...(h.clients || [])].join(' ').includes(q))
    );
    tbody.replaceChildren(
      ...rows.slice(0, 1000).map((h) =>
        el(
          'tr',
          {},
          el('td', {}, el('button', { type: 'button', class: 'star' + (savedIds.has(h.id) ? ' on' : ''), title: '收藏', onclick: async (e) => {
            const on = savedIds.has(h.id);
            await api('/api/save', { id: h.id, action: on ? 'remove' : 'add' });
            on ? savedIds.delete(h.id) : savedIds.add(h.id);
            e.target.classList.toggle('on');
          } }, '★')),
          el('td', {}, el('span', { class: `dot ${h.verdict}` }), LABEL[h.verdict], el('div', { class: 'why' }, String(h.score))),
          el('td', { class: 't' }, el('a', { href: safeUrl(h.url), target: '_blank', rel: 'noopener noreferrer' }, h.title), el('div', { class: 'why' }, (h.reasons || []).join('；'))),
          el('td', {}, sources[h.source] || h.source),
          el('td', {}, h.author || '—'),
          el('td', {}, (h.date || '日期不詳').slice(0, 10)),
          el('td', {}, [...(h.industries || []), ...(h.clients || [])].join('、'))
        )
      )
    );
  };
  Object.values(f).forEach((x) => x.addEventListener('input', draw));
  draw();
  return el(
    'div',
    {},
    el('div', { class: 'filters' }, ...Object.values(f)),
    el('table', {}, el('thead', {}, el('tr', {}, ...['', '判定', '標題', '媒體', '作者', '日期', '產業／客戶'].map((t) => el('th', {}, t)))), tbody)
  );
}

function savedView() {
  return el(
    'div',
    {},
    el('div', { class: 'filters' }, el('a', { class: 'btn', href: '#', onclick: (e) => (e.preventDefault(), download('csv')) }, '匯出 CSV'), el('a', { class: 'btn', href: '#', onclick: (e) => (e.preventDefault(), download('md')) }, '匯出 Markdown')),
    el('table', {}, el('tbody', {}, ...state.saved.map((h) => el('tr', {}, el('td', {}, LABEL[h.verdict] || ''), el('td', { class: 't' }, el('a', { href: safeUrl(h.url), target: '_blank', rel: 'noopener noreferrer' }, h.title)), el('td', {}, h.author || ''), el('td', {}, (h.savedAt || '').slice(0, 10))))))
  );
}
async function download(fmt) {
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const r = await fetch(`/api/export?format=${fmt}`, { headers });
  const a = el('a', { href: URL.createObjectURL(await r.blob()), download: `競媒廣編收藏.${fmt === 'csv' ? 'csv' : 'md'}` });
  a.click();
}

function authorsView() {
  const { pendingAuthors, sources } = state.data;
  const act = async (name, status, tr) => {
    await api('/api/author', { name, status });
    tr.remove();
  };
  return el(
    'div',
    {},
    el('p', { class: 'meta' }, '待判定作者：點選後會立刻重判他的既有文章，並寫入名冊。近 30 天出現 3 篇以上且從未命中強訊號的作者，每天會自動歸為記者。'),
    el('table', {}, el('tbody', {}, ...pendingAuthors.map((p) => {
      const tr = el('tr', {}, el('td', {}, p.name), el('td', {}, sources[p.source] || p.source), el('td', {}, `${p.n} 篇`), el('td', { class: 'why' }, p.sample || ''));
      tr.append(el('td', {}, el('button', { type: 'button', class: 'btn', onclick: () => act(p.name, 'journalist', tr) }, '是記者'), ' ', el('button', { type: 'button', class: 'btn', onclick: () => act(p.name, 'sponsored', tr) }, '是廣編')));
      return tr;
    })))
  );
}

function clientsView() {
  const ta = el('textarea', {});
  ta.value = JSON.stringify(state.data.clients, null, 2);
  const msg = el('span', { class: 'meta' });
  return el(
    'div',
    {},
    el('p', { class: 'meta' }, '客戶名單（JSON）。客戶名稱至少 2 個字，常用詞請寫完整品牌名，避免誤判。'),
    ta,
    el('div', { class: 'filters' }, el('button', { type: 'button', class: 'btn', onclick: async () => {
      try {
        await api('/api/clients', JSON.parse(ta.value));
        msg.textContent = '已儲存，下次掃描生效';
      } catch (e) {
        msg.textContent = '儲存失敗：' + e.message;
      }
    } }, '儲存'), msg)
  );
}

async function runsView() {
  const runs = await api('/api/runs');
  return el('table', {}, el('tbody', {}, ...runs.map((r) => el('tr', {}, el('td', {}, r.day), el('td', {}, r.source), el('td', {}, r.stage), el('td', { class: 'why' }, JSON.stringify(r.stats)), el('td', { class: 'why' }, (r.warnings || []).join('；'))))));
}

async function render() {
  renderTabs();
  const main = $('#main');
  try {
    if (!state.data) {
      [state.data, state.saved] = await Promise.all([api('/api/data'), api('/api/saved')]);
      $('#meta').textContent = `近 30 天收錄 ${state.data.hits.length} 篇`;
    }
    const view = { hits: hitsView, saved: savedView, authors: authorsView, clients: clientsView, runs: runsView }[state.tab];
    main.replaceChildren(await view());
  } catch (e) {
    main.replaceChildren(el('div', { class: 'warn' }, '載入失敗：' + e.message));
  }
}

$('#scanBtn').addEventListener('click', async () => {
  try {
    const r = await api('/api/scan', {});
    alert(`已排入掃描：${r.queued.join('、')}，約 10 分鐘後重新整理`);
  } catch (e) {
    alert('無法掃描：' + e.message);
  }
});
render();
