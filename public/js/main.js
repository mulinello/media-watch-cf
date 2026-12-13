// 進入點：分頁切換、字級、頂欄高度、登入者顯示。各分頁內容在 views/*.js。
import { $, el, icon, skeleton, errorBox } from './dom.js';
import { api } from './api.js';
import today from './views/today.js';
import hits from './views/hits.js';
import authors from './views/authors.js';
import clients from './views/clients.js';
import saved from './views/saved.js';
import runs from './views/runs.js';
import advertisers from './views/advertisers.js';
import stats from './views/stats.js';

const VIEWS = { today, hits, advertisers, stats, authors, clients, saved, runs };
const TITLES = { today: '今日', hits: '監控', advertisers: '廣告主', stats: '統計', authors: '作者名冊', clients: '客戶名單', saved: '已收藏', runs: '執行紀錄' };
export const store = { counts: {} };

function current() {
  const k = location.hash.slice(1);
  return VIEWS[k] ? k : 'today';
}

function renderNav() {
  const nav = $('#nav');
  const cur = current();
  nav.replaceChildren(
    ...Object.entries(TITLES).map(([k, t]) =>
      el(
        'button',
        { type: 'button', 'aria-current': k === cur ? 'page' : null, onclick: () => go(k) },
        t,
        store.counts[k] ? el('span', { class: 'count num' }, String(store.counts[k])) : null
      )
    )
  );
}

export function go(k) {
  if (location.hash !== `#${k}`) location.hash = k;
  else render();
  $('#nav').classList.remove('open');
  $('#menuBtn').setAttribute('aria-expanded', 'false');
}

export async function render() {
  renderNav();
  const k = current();
  document.title = `${TITLES[k]}｜競媒廣編雷達`;
  const main = $('#main');
  main.replaceChildren(skeleton());
  const t0 = Date.now();
  const timer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    if (s >= 8) main.querySelector('[aria-busy]')?.setAttribute('aria-label', `載入中，已等待 ${s} 秒`);
  }, 1000);
  try {
    const view = await VIEWS[k]({ go, refreshNav: renderNav, store });
    if (current() === k) main.replaceChildren(view);
  } catch (e) {
    console.error(`分頁 ${k} 載入失敗`, e);
    main.replaceChildren(errorBox(e, render));
  } finally {
    clearInterval(timer);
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

function initMenu() {
  const b = $('#menuBtn');
  b.append(icon('menu'));
  b.addEventListener('click', () => {
    const open = $('#nav').classList.toggle('open');
    b.setAttribute('aria-expanded', String(open));
  });
}

async function initUser() {
  try {
    const me = await api('/api/me');
    $('#user').replaceChildren(me.user, '　', el('a', { href: '/cdn-cgi/access/logout' }, '登出'));
  } catch (e) {
    console.warn('取不到登入者資訊', e);
    $('#user').textContent = '登入資訊未取得';
  }
}

$('#day').textContent = new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' });
initScale();
initMenu();
measureTopbar();
window.addEventListener('resize', measureTopbar);
window.addEventListener('hashchange', render);
initUser();
render();
