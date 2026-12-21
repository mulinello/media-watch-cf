// 進入點：頂欄六區（今日、搜尋、客戶、市場、提案、管理）與子頁籤、字級、登入者。
// 網址格式 #區/子頁/參數，例：#market/stats、#clients/全聯。
// 頁面模組一律動態載入：模組檔或它要的後端端點還沒上線時顯示「建置中」，各功能分支可各自合併。
// 模組簽名：export default async function (ctx) → DOM 節點；ctx = { go, store, param, refreshNav }
import { $, el, icon, skeleton, errorBox, empty } from './dom.js';
import { api, ApiError } from './api.js';
import { me, can, ROLE_LABEL } from './me.js';
import { initPeriodPicker } from './period.js';

// 頂欄六區，依業務的工作排序；有子頁的區在頁首下方列子頁籤。need：最低角色（見 me.js）
const SECTIONS = [
  { key: 'today', label: '今日', icon: 'home', mod: './views/home.js' },
  { key: 'search', label: '搜尋', icon: 'search', mod: './views/search.js' },
  {
    key: 'clients',
    icon: 'building',
    label: '客戶',
    tabs: [
      { key: 'desk', label: '客戶', mod: './views/clientdesk.js' },
      { key: 'advertisers', label: '廣告主帳本', mod: './views/advertisers.js' },
    ],
  },
  {
    key: 'market',
    icon: 'chart',
    label: '市場',
    tabs: [
      { key: 'industry', label: '產業雷達', mod: './views/radar.js' },
      { key: 'stats', label: '競媒統計', mod: './views/stats.js' },
      { key: 'hits', label: '最新廣編', mod: './views/hits.js' },
    ],
  },
  {
    key: 'proposals',
    icon: 'bulb',
    label: '提案',
    tabs: [
      { key: 'board', label: '提案機會', mod: './views/proposals.js' },
      { key: 'saved', label: '已收藏', mod: './views/saved.js' },
    ],
  },
  {
    key: 'admin',
    icon: 'sliders',
    label: '管理',
    tabs: [
      { key: 'assign', label: '客戶 × 業務', mod: './views/assign.js', need: 'vp' },
      { key: 'usage', label: '使用狀況', mod: './views/usage.js', need: 'vp' },
      { key: 'team', label: '帳號管理', mod: './views/team.js', need: 'vp' },
      { key: 'authors', label: '作者名冊', mod: './views/authors.js' },
      { key: 'list', label: '客戶名單', mod: './views/clients.js' },
      { key: 'runs', label: '執行紀錄', mod: './views/runs.js' },
    ],
  },
];
// 改版前的分頁名稱（舊書籤與各頁內的 go('hits') 等）。舊 #clients 是客戶名單，現已改為客戶頁，不再轉址
const LEGACY = { hits: 'market/hits', advertisers: 'clients/advertisers', stats: 'market/stats', authors: 'admin/authors', saved: 'proposals/saved', runs: 'admin/runs' };
export const store = { counts: {} };

const visible = (s) => !s.need || can(s.need);
const labelOf = (s) => (typeof s.label === 'function' ? s.label() : s.label);
const expand = (raw) => {
  const [head] = raw.split('/');
  return LEGACY[head] ? LEGACY[head] + raw.slice(head.length) : raw;
};

/** 目前位置：區 s、子頁 t（無子頁的區為 null）、參數 param */
// 網址片段可能被手動改壞（例如 %E0），解不開就當原字串，不讓整頁掛掉
const dec = (x) => {
  try {
    return decodeURIComponent(x);
  } catch {
    return x;
  }
};
function route() {
  // 先切段再解碼：客戶名稱或關鍵字裡的 / 已編碼成 %2F，不會被當成分段
  const [sec, sub, ...rest] = expand(location.hash.slice(1)).split('/').map(dec);
  const s = SECTIONS.find((x) => x.key === sec) || SECTIONS[0];
  if (!s.tabs) return { s, t: null, param: [sub, ...rest].filter(Boolean).join('/') };
  const tabs = s.tabs.filter(visible);
  const hit = tabs.find((x) => x.key === sub);
  // #clients/全聯：第二段不是子頁名稱時當成第一個子頁的參數
  return { s, t: hit || tabs[0], param: (hit ? rest : [sub, ...rest]).filter(Boolean).join('/') };
}

function renderNav() {
  const { s: cur } = route();
  // 區的數字＝子頁待辦數字的合計（例：管理＝待判定作者）
  const count = (s) => (s.tabs || []).filter(visible).reduce((n, t) => n + (Number(store.counts[t.key]) || 0), 0);
  $('#nav').replaceChildren(
    ...SECTIONS.map((s) => el('button', { type: 'button', 'aria-current': s.key === cur.key ? 'page' : null, onclick: () => go(s.key) }, s.icon ? icon(s.icon) : null, labelOf(s), count(s) ? el('span', { class: 'count num' }, String(count(s))) : null))
  );
}

// 子頁籤：沿用頂欄導覽的語言（文字＋底線），放在淺底
function subTabs(s, cur) {
  return el(
    'nav',
    { class: 'subnav', 'aria-label': `${s.label}子頁` },
    ...s.tabs.filter(visible).map((t) => el('a', { href: `#${s.key}/${t.key}`, 'aria-current': t.key === cur ? 'page' : null }, t.label, store.counts[t.key] ? el('span', { class: 'count num' }, String(store.counts[t.key])) : null))
  );
}

/** go('market/stats')、go('hits')（舊名）、go('clients/全聯') */
export function go(k) {
  const target = `#${expand(k)}`;
  if (dec(location.hash) !== dec(target)) location.hash = target;
  else render();
  closeMenu();
}
function closeMenu() {
  $('#nav').classList.remove('open');
  $('#menuBtn').setAttribute('aria-expanded', 'false');
}

// 模組還沒上線（檔案 404）或它的後端端點還沒上線（API 404）時的頁面
function building(title) {
  return empty(`${title}建置中`, '這一頁的功能正在開發，上線後會自動出現在這裡。');
}

// 還在其他 PR、可能尚未合併的頁面：載不到才顯示建置中；其他頁面載入失敗一律當錯誤顯示，避免掩蓋真正故障
const PENDING = new Set(['./views/search.js', './views/assign.js', './views/usage.js', './views/team.js']);
async function load(mod) {
  try {
    return (await import(mod)).default;
  } catch (e) {
    if (!PENDING.has(mod)) throw e;
    console.warn(`頁面模組 ${mod} 尚未上線`, e);
    return null;
  }
}

let seq = 0;
export async function render() {
  const my = ++seq;
  renderNav();
  const { s, t, param } = route();
  const title = t ? t.label : labelOf(s);
  document.title = `${title}｜競媒廣編雷達`;
  const main = $('#main');
  const head = t ? [el('div', { class: 'section-head' }, el('h2', {}, labelOf(s))), subTabs(s, t.key)] : [];
  main.replaceChildren(...head, skeleton());
  const t0 = Date.now();
  const timer = setInterval(() => {
    const sec = Math.round((Date.now() - t0) / 1000);
    if (sec >= 8) main.querySelector('[aria-busy]')?.setAttribute('aria-label', `載入中，已等待 ${sec} 秒`);
  }, 1000);
  try {
    const view = await load((t || s).mod);
    const node = view ? await view({ go, refreshNav, store, param }) : building(title);
    if (my === seq) main.replaceChildren(...head, t ? el('div', { class: 'tab-body view-enter' }, node) : (node.classList?.add('view-enter'), node));
  } catch (e) {
    if (my !== seq) return;
    if (e instanceof ApiError && e.status === 404) main.replaceChildren(...head, building(title)); // 後端端點尚未上線
    else {
      console.error(`頁面 ${s.key}/${t?.key || ''} 載入失敗`, e);
      main.replaceChildren(...head, errorBox(e, render));
    }
  } finally {
    clearInterval(timer);
  }
}

// 各頁更新待辦數字時呼叫：重畫頂欄與子頁籤的數字
function refreshNav() {
  renderNav();
  const t = $('#main .subnav');
  if (!t) return;
  for (const a of t.querySelectorAll('a')) {
    const k = a.getAttribute('href').split('/')[1];
    let c = a.querySelector('.count');
    if (store.counts[k] && !c) a.append((c = el('span', { class: 'count num' })));
    if (c) c.textContent = store.counts[k] ? String(store.counts[k]) : '';
  }
}

// 字級：三個 A，只存本機
function initScale() {
  const btns = document.querySelectorAll('.scale button');
  const sync = () => btns.forEach((b) => b.setAttribute('aria-pressed', String((document.documentElement.dataset.typeScale || '') === b.dataset.scale)));
  btns.forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.scale) document.documentElement.dataset.typeScale = b.dataset.scale;
      else delete document.documentElement.dataset.typeScale;
      try {
        localStorage.setItem('mw-type-scale', b.dataset.scale);
      } catch (e) {
        console.warn('字級偏好無法儲存，本次仍生效', e);
      }
      sync();
      measureTopbar();
    })
  );
  sync();
}

// 頂欄高度寫進 CSS 變數，字級變大時手機抽屜位置跟著讓開
function measureTopbar() {
  document.documentElement.style.setProperty('--topbar-h', `${$('#topbar').offsetHeight || 56}px`);
}

// 手機上左右滑動切換同一區的子頁（拖曳中、圖表與表格內不觸發）
function initSwipe() {
  let x0 = 0;
  let y0 = 0;
  let ok = false;
  const main = $('#main');
  main.addEventListener('touchstart', (e) => {
    ok = e.touches.length === 1 && !e.target.closest('.heat, .board, .matrix, .gantt, input, textarea, select, dialog');
    x0 = e.touches[0].clientX;
    y0 = e.touches[0].clientY;
  }, { passive: true });
  main.addEventListener('touchend', (e) => {
    if (!ok || document.body.classList.contains('dragging')) return;
    const dx = e.changedTouches[0].clientX - x0;
    const dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) < 80 || Math.abs(dx) < Math.abs(dy) * 2) return;
    const tabs = [...main.querySelectorAll('.subnav a')];
    const i = tabs.findIndex((a) => a.getAttribute('aria-current') === 'page');
    const next = tabs[i + (dx < 0 ? 1 : -1)];
    if (i >= 0 && next) location.hash = next.getAttribute('href');
  }, { passive: true });
}

function initMenu() {
  const b = $('#menuBtn');
  b.append(icon('menu'));
  b.addEventListener('click', () => {
    const open = $('#nav').classList.toggle('open');
    b.setAttribute('aria-expanded', String(open));
  });
}

// 先拿到角色，導覽才知道要不要出現管理頁。後端還沒回角色時以業務權限顯示
async function initUser() {
  try {
    const r = await api('/api/me');
    Object.assign(me, r);
    userMenu(me.name || '', me.user || '', r.role && ROLE_LABEL[r.role] ? ROLE_LABEL[r.role] : '');
  } catch (e) {
    console.warn('取不到登入者資訊', e);
    $('#user').textContent = '登入資訊未取得';
  }
}

// 帳號：頂欄只放精簡按鈕（名稱或 email @ 前段＋角色），點開才看完整 email、角色與登出，不再被截斷
function userMenu(name, email, role) {
  const short = name || email.split('@')[0] || '帳號';
  const btn = el('button', { type: 'button', class: 'user-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': `帳號：${name || email}${role ? `，${role}` : ''}` }, icon('user'), el('span', { class: 'user-name' }, short), role ? el('span', { class: 'user-role' }, role) : null);
  const pop = el(
    'div',
    { class: 'user-pop', role: 'dialog', 'aria-label': '帳號', hidden: true },
    name ? el('p', { class: 'user-pop-name' }, name) : null,
    el('p', { class: 'user-pop-email' }, email),
    role ? el('p', { class: 'label' }, `角色：${role}`) : null,
    el('a', { class: 'btn', href: '/cdn-cgi/access/logout' }, '登出')
  );
  const host = $('#user');
  const close = (focus) => {
    if (pop.hidden) return;
    pop.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (focus) btn.focus();
  };
  btn.addEventListener('click', () => {
    pop.hidden = !pop.hidden;
    btn.setAttribute('aria-expanded', String(!pop.hidden));
    if (!pop.hidden) pop.querySelector('a').focus();
  });
  document.addEventListener('pointerdown', (e) => !host.contains(e.target) && close());
  document.addEventListener('keydown', (e) => e.key === 'Escape' && close(true));
  host.replaceChildren(btn, pop);
}

// 頂欄時間：台北時間的日期與時分秒，每秒更新（對齊整秒，避免跳秒）
const clockFmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function tick() {
  const parts = Object.fromEntries(clockFmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
  $('#day').textContent = `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
  setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
}
tick();
initScale();
initMenu();
initSwipe();
measureTopbar();
window.addEventListener('resize', measureTopbar);
// 頂欄在頁首時較大，往下捲才縮小；進出門檻不同，避免高度變化讓捲動位置來回觸發
let compact = false;
let ticking = false;
window.addEventListener(
  'scroll',
  () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      const next = compact ? window.scrollY > 4 : window.scrollY > 40;
      if (next === compact) return;
      compact = next;
      $('#topbar').classList.toggle('compact', compact);
      measureTopbar();
    });
  },
  { passive: true }
);
// 頂欄高度一變（捲動縮放、字級、換行）就更新 --topbar-h
if ('ResizeObserver' in window) new ResizeObserver(measureTopbar).observe($('#topbar'));
window.addEventListener('hashchange', render);
// 頂欄全站期間：改了就重畫目前頁面（有期間的頁面都讀 period.js）
initPeriodPicker($('#period'));
// 搜尋頁的期間寫在網址：頂欄改期間時先拿掉，讓搜尋改用新的全站期間
window.addEventListener('mw-period', () => {
  const strip = (q) => {
    const sp = new URLSearchParams(q || '');
    for (const k of ['range', 'from', 'to', 'page']) sp.delete(k);
    return sp.toString();
  };
  if (sessionStorage.getItem('mw-search')) sessionStorage.setItem('mw-search', strip(sessionStorage.getItem('mw-search')));
  const { s, param } = route();
  if (s.key === 'search' && param.includes('=')) history.replaceState(null, '', `#search/${strip(param)}`);
  render();
  measureTopbar();
});
// 左上角 LOGO 回到今日；已在今日時重新整理並捲回頂端
$('.brand-home').addEventListener('click', (e) => {
  e.preventDefault();
  go('today');
  window.scrollTo({ top: 0 });
});
initUser().finally(render);
