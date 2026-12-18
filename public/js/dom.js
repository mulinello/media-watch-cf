// DOM 小工具與 inline SVG 圖示。外來文字一律以 textContent 寫入，不用 innerHTML。
export const $ = (sel, root = document) => root.querySelector(sel);

export function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    // CSP 不允許 style 屬性；經 CSSOM 設定不受限
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}

const NS = 'http://www.w3.org/2000/svg';
const PATHS = {
  star: 'M8 1.5l1.9 4 4.4.5-3.3 3 .9 4.3L8 11.1l-3.9 2.2.9-4.3-3.3-3 4.4-.5z',
  menu: 'M2 4h12M2 8h12M2 12h12',
  close: 'M3 3l10 10M13 3L3 13',
  external: 'M9 2h5v5M14 2L7 9M12 9v4H3V4h4',
  download: 'M8 2v8M4.5 6.5L8 10l3.5-3.5M2 13h12',
  plus: 'M8 3v10M3 8h10',
  trash: 'M3 4h10M6 4V2.5h4V4M4.5 4l.7 9.5h5.6l.7-9.5',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5V5h-2.5',
  search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.6 10.6L14 14',
  edit: 'M10.5 2.5l3 3L6 13H3v-3z',
};
/** filled：實心（收藏的「已收藏」圖層） */
export function icon(name, { filled = false, cls = '' } = {}) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('class', `i ${cls}`.trim());
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', PATHS[name]);
  p.setAttribute('fill', filled ? 'currentColor' : 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.5');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  s.append(p);
  return s;
}

export const LABEL = { sponsored: '確定廣編', exec: '高層專訪', suspect: '疑似廣編', editorial: '一般報導' };
export const tag = (verdict) => el('span', { class: `tag ${verdict}` }, LABEL[verdict] || verdict);
export const safeUrl = (u) => (/^https:\/\//.test(u || '') ? u : '#');
export const fmtDate = (d) => (d ? String(d).slice(0, 10) : '日期不詳');

export function skeleton(lines = 6) {
  return el('div', { 'aria-busy': 'true', 'aria-label': '載入中' }, el('div', { class: 'progress' }), ...Array.from({ length: lines }, () => el('div', { class: 'skeleton' })));
}
export function empty(title, hint) {
  return el('div', { class: 'empty' }, el('strong', {}, title), hint);
}
export function errorBox(err, retry) {
  return el('div', { class: 'notice error', role: 'alert' }, `載入失敗：${err.message}`, ' ', retry && el('button', { type: 'button', class: 'btn', onclick: retry }, icon('refresh'), '重試'));
}
/** 表格：rows 為 [{ cells: [[label, node, class?]], attrs }]；手機版用 data-label 轉卡片 */
export function table(headers, rows, cls = '') {
  return el(
    'table',
    { class: `table ${cls}`.trim() },
    el('thead', {}, el('tr', {}, ...headers.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...rows)
  );
}
export const td = (label, content, cls) => {
  const blank = content == null || content === '' || (Array.isArray(content) && !content.length);
  return el('td', { 'data-label': label || null, class: [cls, blank ? 'blank' : ''].filter(Boolean).join(' ') || null }, content);
};
