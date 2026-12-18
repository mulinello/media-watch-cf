// 管理頁共用的視覺元件：線條圖示、KPI 卡、卡片。沿用總覽的 .kpis／.kpi／.card 樣式。
import { el } from '../dom.js';
import { countUp } from '../charts.js';

const NS = 'http://www.w3.org/2000/svg';
// 16×16 線條圖示，stroke 用 currentColor
const PATHS = {
  users: 'M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM1.5 14c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5M11 7.5a2 2 0 1 0 0-4M12 9.8c1.5.5 2.5 2 2.5 4.2',
  activity: 'M1.5 8h3l2-5 3 10 2-5h3',
  search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM14.5 14.5L10.6 10.6',
  building: 'M2.5 14.5V2.5h7v12M9.5 6.5h4v8M1 14.5h14M5 5h2M5 8h2M5 11h2',
  star: 'M8 1.5l1.9 4 4.4.5-3.3 3 .9 4.3L8 11.1l-3.9 2.2.9-4.3-3.3-3 4.4-.5z',
  alert: 'M8 1.8L15 14H1zM8 6.5v3.5M8 12v.2',
  check: 'M2.5 8.5l3.5 3.5 7.5-8',
  shield: 'M8 1.5l5.5 2v4.2c0 3.3-2.4 5.8-5.5 6.8-3.1-1-5.5-3.5-5.5-6.8V3.5z',
  crown: 'M2 12.5h12M2.5 11L1.5 4.5l3.5 3 3-4.5 3 4.5 3.5-3-1 6.5z',
  badge: 'M8 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM5 8.5L4 14.5l4-2 4 2-1-6',
  user: 'M8 7.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 14.5c0-3 2.7-5 6-5s6 2 6 5',
};
export function glyph(name, cls = '') {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('class', `i ${cls}`.trim());
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', PATHS[name]);
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.5');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  s.append(p);
  return s;
}

/** KPI 卡：圖示＋標題、大數字、底部說明或迷你趨勢 */
export function kpi(iconName, label, value, unit, foot = null, { warn = false } = {}) {
  const n = countUp(el('span', { class: 'num' }), value);
  return el('section', { class: `card kpi${warn ? ' is-warn' : ''}` }, el('h3', { class: 'kpi-h' }, glyph(iconName), label), el('p', { class: 'kpi-v' }, n, el('span', { class: 'unit' }, unit)), foot ? el('div', { class: 'kpi-foot' }, foot) : null);
}
export const kpis = (...cards) => el('div', { class: 'kpis' }, ...cards);
export const card = (title, ...body) => el('section', { class: 'card' }, el('div', { class: 'card-h' }, el('h3', {}, title)), ...body);
