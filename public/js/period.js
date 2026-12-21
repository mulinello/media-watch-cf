// 全站期間：頂欄日曆選定的起訖（台北日期），今日、產業雷達、競媒統計、搜尋、使用狀況都讀這裡。
// 只存在這次瀏覽（sessionStorage）：每次開啟都從近 7 天開始，同一次瀏覽中換頁保持所選。「近 N 天」「本月」「上個月」每次讀取時依今天重算，隔天打開不會停在舊日期。
import { el, icon } from './dom.js';

const KEY = 'mw-period';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ROLLING = [7, 30, 90, 180];
// 沒選過期間時的預設：近 7 天（Stephen 指定）
const DEFAULT = '7';
export const PRESETS = [
  { key: '7', label: '近 7 天' },
  { key: '30', label: '近 30 天' },
  { key: '90', label: '近 90 天' },
  { key: 'month', label: '本月' },
  { key: 'lastMonth', label: '上個月' },
];

const tpe = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
const shift = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
const short = (d, withYear) => (withYear ? d.replace(/-/g, '/') : d.slice(5).replace('-', '/'));
const valid = (d) => DAY.test(d || '') && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));

/** 期間設定 → { key, from, to, days?, label }。days 只在「近 N 天」時有，頁面可沿用原本的 days 參數 */
export function resolve(p, now = Date.now()) {
  const today = tpe(now);
  const key = String(p?.key || DEFAULT);
  if (ROLLING.includes(Number(key)) && /^\d+$/.test(key)) {
    const n = Number(key);
    return { key, days: n, from: shift(today, -(n - 1)), to: today, label: `近 ${n} 天` };
  }
  if (key === 'month') return { key, from: `${today.slice(0, 8)}01`, to: today, label: '本月' };
  if (key === 'lastMonth') {
    const to = shift(`${today.slice(0, 8)}01`, -1);
    return { key, from: `${to.slice(0, 8)}01`, to, label: '上個月' };
  }
  if (key === 'custom' && valid(p.from) && valid(p.to)) {
    const [from, to] = p.from <= p.to ? [p.from, p.to] : [p.to, p.from];
    const y = from.slice(0, 4) !== to.slice(0, 4) || from.slice(0, 4) !== today.slice(0, 4);
    return { key, from, to, label: from === to ? short(from, y) : `${short(from, y)}–${short(to, y)}` };
  }
  return resolve({ key: DEFAULT }, now);
}

function read() {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || 'null');
  } catch {
    return null;
  }
}

// 舊版把期間存在 localStorage，會蓋掉預設；清掉
try {
  localStorage.removeItem(KEY);
} catch {
  /* 無法存取就略過 */
}

/** 目前的全站期間 */
export const period = () => resolve(read());

/** 改全站期間，並通知頂欄與目前頁面重畫 */
export function setPeriod(p) {
  const r = resolve(p);
  try {
    sessionStorage.setItem(KEY, JSON.stringify(r.key === 'custom' ? { key: 'custom', from: r.from, to: r.to } : { key: r.key }));
  } catch (e) {
    console.warn('期間偏好無法儲存，本次仍生效', e);
  }
  window.dispatchEvent(new CustomEvent('mw-period', { detail: r }));
}

/** API 查詢字串：期間是頁面支援的「近 N 天」就用 days（保留原本的前期比較），否則帶起訖 */
export function periodQuery(days = []) {
  const r = period();
  return r.days && days.includes(r.days) ? `days=${r.days}` : `from=${r.from}&to=${r.to}`;
}

/** 頂欄的期間按鈕與日曆面板 */
export function initPeriodPicker(host) {
  const label = el('span', { class: 'period-label' });
  const btn = el('button', { type: 'button', class: 'period-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', title: '全站期間' }, icon('calendar'), label);
  const fFrom = el('input', { type: 'date', 'aria-label': '開始日期' });
  const fTo = el('input', { type: 'date', 'aria-label': '結束日期' });
  const msg = el('p', { class: 'inline-msg error', role: 'alert' });
  const chips = PRESETS.map((x) => el('button', { type: 'button', class: 'period-chip', 'data-key': x.key, onclick: () => (setPeriod({ key: x.key }), close()) }, x.label));
  const apply = el('button', { type: 'submit', class: 'btn primary' }, '套用');
  const form = el(
    'form',
    { class: 'period-custom' },
    el('label', {}, el('span', { class: 'label' }, '起'), fFrom),
    el('label', {}, el('span', { class: 'label' }, '迄'), fTo),
    apply
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!valid(fFrom.value) || !valid(fTo.value)) return void (msg.textContent = '請選擇起迄日期');
    if (fFrom.value > fTo.value) return void (msg.textContent = '開始日期晚於結束日期');
    if (Date.parse(fTo.value) - Date.parse(fFrom.value) > 400 * 86400e3) return void (msg.textContent = '期間最長 400 天');
    setPeriod({ key: 'custom', from: fFrom.value, to: fTo.value });
    close();
  });
  const pop = el(
    'div',
    { class: 'period-pop', role: 'dialog', 'aria-label': '選擇期間', hidden: true },
    el('p', { class: 'label' }, '快速選擇'),
    el('div', { class: 'period-chips' }, ...chips),
    el('p', { class: 'label' }, '自訂起迄'),
    form,
    msg,
    el('p', { class: 'label period-note' }, '套用到今日、產業雷達、競媒統計、搜尋與使用狀況')
  );

  function sync() {
    const r = period();
    label.textContent = r.label;
    btn.setAttribute('aria-label', `全站期間：${r.label}（${r.from} 到 ${r.to}），點選更改`);
    for (const c of chips) c.setAttribute('aria-pressed', String(c.dataset.key === r.key));
    fFrom.value = r.from;
    fTo.value = r.to;
    fFrom.max = fTo.max = tpe(Date.now());
  }
  function open() {
    sync();
    msg.textContent = '';
    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    (pop.querySelector('[aria-pressed="true"]') || chips[0]).focus();
  }
  function close(focus = false) {
    if (pop.hidden) return;
    pop.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (focus) btn.focus();
  }
  btn.addEventListener('click', () => (pop.hidden ? open() : close()));
  document.addEventListener('pointerdown', (e) => {
    if (!pop.hidden && !host.contains(e.target)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) close(true);
  });
  window.addEventListener('mw-period', sync);
  host.replaceChildren(btn, pop);
  sync();
}
