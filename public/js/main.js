// 進入點：左側四大區（客戶筆記、產業雷達、競媒海巡、提案機會）＋依角色出現的管理頁。
// 網址格式 #區/子頁/參數，例：#watch/search、#clients/全聯。各頁內容在 views/*.js。
import { $, el, icon, skeleton, errorBox } from './dom.js';
import { api } from './api.js';
import { me, can, ROLE_LABEL } from './me.js';
import { pageHead, tabs } from './ui.js';
import search from './views/search.js';
import today from './views/today.js';
import advertisers from './views/advertisers.js';
import stats from './views/stats.js';
import authors from './views/authors.js';
import clientsList from './views/clients.js';
import saved from './views/saved.js';
import runs from './views/runs.js';
import clientdesk from './views/clientdesk.js';
import industry from './views/industry.js';
import proposals from './views/proposals.js';
import assign from './views/assign.js';
import usage from './views/usage.js';
import team from './views/team.js';

// 競媒海巡的子頁（原本的八個分頁收在這裡）
const WATCH = [
  { key: 'search', label: '搜尋廣編', view: search },
  { key: 'today', label: '總覽', view: today },
  { key: 'advertisers', label: '廣告主', view: advertisers },
  { key: 'stats', label: '統計', view: stats },
  { key: 'authors', label: '作者名冊', view: authors },
  { key: 'list', label: '客戶名單', view: clientsList },
  { key: 'saved', label: '我的收藏', view: saved },
  { key: 'runs', label: '執行紀錄', view: runs },
];
const SECTIONS = [
  { key: 'clients', label: '客戶筆記', icon: 'note', view: clientdesk },
  { key: 'industry', label: '產業雷達', icon: 'radar', view: industry },
  { key: 'watch', label: '競媒海巡', icon: 'layers' },
  { key: 'proposals', label: '提案機會', icon: 'doc', view: proposals },
  { key: 'assign', label: () => (can('supervisor') ? '客戶 × 業務' : '我的客戶'), icon: 'grid', view: assign },
  { key: 'usage', label: '使用狀況', icon: 'chart', view: usage, need: 'supervisor' },
  { key: 'team', label: '帳號管理', icon: 'users', view: team, need: 'admin' },
];
// 改版前的分頁名稱（舊書籤與各頁內的 go('hits') 等）
const LEGACY = { hits: 'watch/search', today: 'watch/today', advertisers: 'watch/advertisers', stats: 'watch/stats', authors: 'watch/authors', clients: 'watch/list', saved: 'watch/saved', runs: 'watch/runs' };
export const store = { counts: {} };

function route() {
  const raw = decodeURIComponent(location.hash.slice(1));
  const [sec, sub, ...rest] = (LEGACY[raw] || raw).split('/');
  const s = SECTIONS.find((x) => x.key === sec && (!x.need || can(x.need)));
  if (!s) return { s: SECTIONS[2], sub: 'search', param: '' };
  if (s.key === 'watch') return { s, sub: WATCH.some((w) => w.key === sub) ? sub : 'search', param: rest.join('/') };
  return { s, sub: '', param: [sub, ...rest].filter(Boolean).join('/') };
}
const labelOf = (s) => (typeof s.label === 'function' ? s.label() : s.label);

function renderNav() {
  const { s: cur } = route();
  $('#nav').replaceChildren(
    ...SECTIONS.filter((s) => !s.need || can(s.need)).map((s) =>
      el('a', { href: `#${s.key}`, 'aria-current': s.key === cur.key ? 'page' : null, onclick: () => closeMenu() }, el('span', { class: `nav-ic ic-${s.key}` }, icon(s.icon)), labelOf(s))
    )
  );
}

/** go('watch/today')、go('hits')（舊名）、go('clients/全聯') */
export function go(k) {
  const target = `#${LEGACY[k] || k}`;
  if (decodeURIComponent(location.hash) !== target) location.hash = target;
  else render();
  closeMenu();
}
function closeMenu() {
  $('#sidebar').classList.remove('open');
  $('#menuBtn').setAttribute('aria-expanded', 'false');
}

let seq = 0;
export async function render() {
  const my = ++seq;
  renderNav();
  const { s, sub, param } = route();
  const w = WATCH.find((x) => x.key === sub);
  document.title = `${s.key === 'watch' ? w.label : labelOf(s)}｜業務情報戰情室`;
  const main = $('#main');
  const head =
    s.key === 'watch'
      ? [
          pageHead('競媒海巡', '追蹤風傳媒、今周刊、商業周刊、天下雜誌、財訊的廣編、高層專訪與品牌合作。'),
          tabs(
            WATCH.map((x) => ({ key: x.key, label: x.label, href: `#watch/${x.key}`, count: store.counts[x.key] })),
            sub
          ),
        ]
      : [];
  main.replaceChildren(...head, skeleton());
  const t0 = Date.now();
  const timer = setInterval(() => {
    const sec = Math.round((Date.now() - t0) / 1000);
    if (sec >= 8) main.querySelector('[aria-busy]')?.setAttribute('aria-label', `載入中，已等待 ${sec} 秒`);
  }, 1000);
  try {
    const view = await (w ? w.view : s.view)({ go, refreshNav: () => (renderNav(), refreshTabs()), store, param });
    if (my === seq) main.replaceChildren(...head, view);
  } catch (e) {
    console.error(`頁面 ${s.key}/${sub} 載入失敗`, e);
    if (my === seq) main.replaceChildren(...head, errorBox(e, render));
  } finally {
    clearInterval(timer);
  }
}
function refreshTabs() {
  const t = $('#main .tabs');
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
    })
  );
  sync();
}

function initMenu() {
  const b = $('#menuBtn');
  b.append(icon('menu'));
  b.addEventListener('click', () => {
    const open = $('#sidebar').classList.toggle('open');
    b.setAttribute('aria-expanded', String(open));
  });
}

async function initUser() {
  try {
    Object.assign(me, await api('/api/me'));
    $('#user').replaceChildren(
      el('span', { class: 'u-name' }, me.name || me.user),
      el('span', { class: 'u-role' }, ROLE_LABEL[me.role] || me.role, me.name ? ` · ${me.user}` : ''),
      el('a', { href: '/cdn-cgi/access/logout' }, '登出')
    );
  } catch (e) {
    console.warn('取不到登入者資訊', e);
    $('#user').textContent = '登入資訊未取得';
  }
}

initScale();
initMenu();
window.addEventListener('hashchange', render);
// 先拿到角色，選單才知道要不要出現管理頁
initUser().finally(render);
