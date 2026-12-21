// 儀表板圖表：純 SVG＋DOM，無外部套件。色值只用 tokens.css 變數；外來文字一律 textContent。
// 規則（dataviz 規範）：一個 y 軸、細格線、柱頂 4px 圓角、色塊之間 2px 間隙、懸停顯示數字、圖例＋數字表，不單靠顏色辨識。
import { el } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
function s(tag, attrs = {}, ...kids) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    // 填色用 CSS 變數，經 CSSOM 設定（CSP 擋 style 屬性，屬性值也不吃 var()）
    if (k === 'fill' && String(v).startsWith('var(')) n.style.fill = v;
    else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
}

// 動畫：每個元素帶 --i（出場順序），CSS 依此錯開延遲；prefers-reduced-motion 時 CSS 直接關掉
const seq = (node, i) => (node.style.setProperty('--i', String(i)), node);
export const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** KPI 數字由 0 跳到目標值，只在 once 為 true 時跑 */
export function countUp(node, to, { once = true, ms = 700 } = {}) {
  node.textContent = String(to);
  if (!once || reducedMotion() || to <= 0) return node;
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / ms);
    node.textContent = String(Math.round(to * (1 - (1 - p) ** 3)));
    if (p < 1) requestAnimationFrame(step);
  };
  node.textContent = '0';
  requestAnimationFrame(step);
  return node;
}

// 熱度方格的色階：單一色相（遠見綠）由淺到深，0 為底色。5 階
const LEVELS = [0, 18, 38, 62, 85, 100];
function level(v, max) {
  if (!v) return 0;
  return Math.min(5, Math.max(1, Math.ceil((v / max) * 5)));
}
const heatFill = (lv) => (lv ? `color-mix(in srgb, var(--c-accent) ${LEVELS[lv]}%, var(--c-surface))` : 'var(--c-bg)');

// 懸停提示：全頁共用一個
let tipEl;
function tip() {
  if (!tipEl) {
    tipEl = el('div', { class: 'viz-tip', role: 'tooltip' });
    document.body.append(tipEl);
  }
  return tipEl;
}
export function showTip(evt, title, rows) {
  const t = tip();
  t.replaceChildren(el('strong', {}, title), ...rows.map(([sw, label, val]) => el('div', { class: 'row' }, sw ? el('i', { class: 'sw', style: `background:${sw}` }) : el('i', { class: 'sw blank' }), el('span', {}, label), el('b', { class: 'num' }, String(val)))));
  t.classList.add('on');
  const r = t.getBoundingClientRect();
  let x = evt.clientX + 14;
  let y = evt.clientY + 14;
  if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - 14;
  if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - 14;
  t.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
}
export function hideTip() {
  tipEl?.classList.remove('on');
}

/** 圖例：色塊＋名稱 */
/**
 * 讓圖表元素可點：滑鼠點、Enter 都跳到 href（搜尋頁的篩選結果）。
 * 元素裡的連結與按鈕照常運作，不會被攔下。
 */
export function drill(node, href, label) {
  if (!node || !href) return node;
  node.classList.add('drill');
  node.tabIndex = 0;
  node.setAttribute('role', 'link');
  if (label) node.setAttribute('aria-label', label);
  const go = () => {
    hideTip();
    location.hash = href;
  };
  node.addEventListener('click', (e) => {
    if (e.target.closest('a, button, input, select') && e.target.closest('a, button, input, select') !== node) return;
    go();
  });
  node.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      go();
    }
  });
  return node;
}

export function legend(items) {
  return el('ul', { class: 'viz-legend' }, ...items.map(([color, name]) => el('li', {}, el('i', { class: 'sw', style: `background:${color}` }), name)));
}

/**
 * 媒體×日（週）熱度方格。列＝媒體、欄＝日期，格內數字＝當日確定廣編篇數，列尾＝期間合計。
 * timeline: [{ key, end, bySource, total, partial }]
 */
export function heatmap(timeline, sourceIds, names, { bucket = 'day', link = null } = {}) {
  const max = Math.max(1, ...timeline.flatMap((d) => sourceIds.map((sid) => d.bySource[sid] || 0)));
  const n = timeline.length;
  const grid = el('div', { class: `heat anim ${n > 16 ? 'dense' : ''}`.trim(), role: 'table', 'aria-label': `${bucket === 'week' ? '每週' : '每日'}確定廣編篇數，依媒體` });
  grid.style.setProperty('--cols', String(n));
  const fmt = (k) => k.slice(5).replace('-', '/');
  const every = Math.max(1, Math.ceil(n / 10));
  // 表頭：日期
  grid.append(el('span', { class: 'h-corner', role: 'columnheader' }, '媒體'));
  timeline.forEach((d, i) => grid.append(el('span', { class: `h-day ${d.partial ? 'partial' : ''}`.trim(), role: 'columnheader' }, i % every === 0 || i === n - 1 ? fmt(d.key) : '')));
  grid.append(el('span', { class: 'h-total', role: 'columnheader' }, '合計'));
  sourceIds.forEach((sid) => {
    const total = timeline.reduce((a, d) => a + (d.bySource[sid] || 0), 0);
    grid.append(drill(el('span', { class: 'r-name', role: 'rowheader' }, names[sid] || sid), link?.(sid, null), `看${names[sid] || sid}這段期間的文章`));
    timeline.forEach((d, i) => {
      const v = d.bySource[sid] || 0;
      const lv = level(v, max);
      const cell = seq(el('span', { class: `cell lv${lv} ${d.partial ? 'partial' : ''}`.trim(), role: 'cell', tabindex: v ? '0' : null, 'aria-label': `${names[sid]} ${d.key} ${v} 篇` }, v ? String(v) : ''), i);
      cell.style.background = heatFill(lv);
      const label = bucket === 'week' ? `${fmt(d.key)}–${fmt(d.end)} 這週` : d.key.replace(/-/g, '/');
      const rows = [[heatFill(lv), names[sid], v], [null, '當日五家合計', d.total]];
      cell.addEventListener('pointermove', (e) => showTip(e, d.partial ? `${label}（收錄前）` : label, rows));
      cell.addEventListener('pointerleave', hideTip);
      if (v) drill(cell, link?.(sid, d), `${names[sid]} ${label} ${v} 篇，看文章`);
      grid.append(cell);
    });
    grid.append(total ? drill(el('span', { class: 'r-total num', role: 'cell' }, String(total)), link?.(sid, null), `${names[sid] || sid} 合計 ${total} 篇，看文章`) : el('span', { class: 'r-total num', role: 'cell' }, '0'));
  });
  // 末列：每日合計
  grid.append(el('span', { class: 'r-name sum', role: 'rowheader' }, '合計'));
  timeline.forEach((d) => {
    const c = el('span', { class: `c-sum num ${d.partial ? 'partial' : ''}`.trim(), role: 'cell' }, d.total ? String(d.total) : '');
    grid.append(d.total ? drill(c, link?.(null, d), `${d.key} 五家合計 ${d.total} 篇，看文章`) : c);
  });
  const all = timeline.reduce((a, d) => a + d.total, 0);
  grid.append(drill(el('span', { class: 'r-total num sum', role: 'cell' }, String(all)), all ? link?.(null, null) : null, `期間合計 ${all} 篇，看文章`));
  const scale = el('div', { class: 'heat-scale label' }, '少', ...[1, 2, 3, 4, 5].map((lv) => {
    const sw = el('i', { class: 'sw' });
    sw.style.background = heatFill(lv);
    return sw;
  }), '多', `（每格最多 ${max} 篇）`);
  return el('div', { class: 'heat-wrap' }, grid, scale);
}

// 手機窄欄用的媒體簡稱
const SHORT = { storm: '風傳', bt: '今周', bw: '商周', cw: '天下', wealth: '財訊' };

/**
 * 廣告主×媒體矩陣：點的面積＝篇數，客戶綠、名單外灰，點旁標數字。
 * advertisers: [{ name, isClient, industry, articles, bySource }]
 */
export function dotMatrix(advertisers, sourceIds, names, { link = null } = {}) {
  const max = Math.max(1, ...advertisers.flatMap((a) => Object.values(a.bySource || {})));
  const grid = el('div', { class: 'matrix anim', role: 'table', 'aria-label': '廣告主在各家媒體的廣編篇數' });
  grid.style.setProperty('--cols', String(sourceIds.length));
  grid.append(el('span', { class: 'h-corner', role: 'columnheader' }, '廣告主'), ...sourceIds.map((sid) => el('span', { class: 'h-media', role: 'columnheader', title: names[sid] || sid }, el('span', { class: 'full' }, names[sid] || sid), el('span', { class: 'short', 'aria-hidden': 'true' }, SHORT[sid] || (names[sid] || sid).slice(0, 2)))), el('span', { class: 'h-total', role: 'columnheader' }, '合計'));
  advertisers.forEach((a, r) => {
    grid.append(drill(el('span', { class: 'r-name', role: 'rowheader' }, el('b', {}, a.name), el('span', { class: 'label' }, `${a.isClient ? '客戶' : '名單外'}・${a.industry || '未分類'}`)), link?.(a, null), `看${a.name}的廣編`));
    sourceIds.forEach((sid, c) => {
      const v = a.bySource?.[sid] || 0;
      const cell = el('span', { class: 'm-cell', role: 'cell', 'aria-label': `${a.name} 在 ${names[sid]} ${v} 篇` });
      if (v) {
        const d = 10 + Math.sqrt(v / max) * 22;
        const dot = seq(el('i', { class: `dot ${a.isClient ? 'client' : 'outside'}` }), r + c);
        dot.style.width = `${d}px`;
        dot.style.height = `${d}px`;
        // 點置中對齊欄標題，數字掛在點旁（手機在點下方），不影響置中
        cell.append(el('span', { class: 'dotwrap' }, dot, el('span', { class: 'num' }, String(v))));
        cell.addEventListener('pointermove', (e) => showTip(e, a.name, [[a.isClient ? 'var(--c-accent)' : 'var(--c-line-strong)', names[sid], v], [null, '五家合計', a.articles]]));
        cell.addEventListener('pointerleave', hideTip);
        drill(cell, link?.(a, sid), `${a.name} 在 ${names[sid]} ${v} 篇，看文章`);
      }
      grid.append(cell);
    });
    grid.append(drill(el('span', { class: 'r-total num', role: 'cell' }, String(a.articles)), link?.(a, null), `${a.name} 合計 ${a.articles} 篇，看文章`));
  });
  return grid;
}

/**
 * 檔期時間軸（甘特）：每列一檔，橫條＝起訖，進行中的右端開口。
 * items: [{ advertiser, isClient, start, end, n, exec, bySource, theme, active }]
 */
export function gantt(items, range, names, { link = null } = {}) {
  const t = (d) => Date.parse(`${d}T00:00:00Z`);
  const t0 = t(range.from);
  const span = t(range.to) - t0 + 86400e3;
  const pos = (d) => Math.min(100, Math.max(0, ((t(d) - t0) / span) * 100));
  const fmt = (d) => d.slice(5).replace('-', '/');
  const ticks = [0, 0.25, 0.5, 0.75].map((p) => new Date(t0 + p * span).toISOString().slice(0, 10));
  const box = el('div', { class: 'gantt anim' });
  box.append(el('div', { class: 'g-row g-axis' }, el('span'), el('span', { class: 'g-track' }, ...ticks.map((d) => {
    const tk = el('span', { class: 'g-tick label' }, fmt(d));
    tk.style.left = `${pos(d)}%`;
    return tk;
  }), (() => {
    const tk = el('span', { class: 'g-tick end label' }, fmt(range.to));
    tk.style.right = '0';
    return tk;
  })())));
  items.forEach((c, i) => {
    const left = pos(c.start < range.from ? range.from : c.start);
    const right = pos(c.end) + (100 / (span / 86400e3));
    const bar = seq(el('span', { class: `g-bar ${c.isClient ? 'client' : 'outside'} ${c.active ? 'active' : ''} ${c.start < range.from ? 'cut' : ''}`.trim() }), i);
    bar.style.left = `${left}%`;
    bar.style.width = `${Math.max(1.2, right - left)}%`;
    const media = Object.entries(c.bySource || {}).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${names[s] || s} ${n}`);
    const rows = [[null, '走期', `${fmt(c.start)}–${fmt(c.end)}`], [null, '篇數', c.n], ...(c.exec ? [[null, '其中高層專訪', c.exec]] : []), ...media.map((m) => [null, m.replace(/ \d+$/, ''), m.match(/\d+$/)[0]])];
    const row = el(
      'div',
      { class: 'g-row' },
      el('span', { class: 'g-name' }, el('b', {}, c.advertiser), c.active ? el('span', { class: 'tag accent' }, '進行中') : null, el('span', { class: 'label' }, `${c.theme ? `${c.theme}・` : ''}${c.n} 篇・${Object.keys(c.bySource || {}).length} 家媒體`)),
      el('span', { class: 'g-track' }, bar)
    );
    row.addEventListener('pointermove', (e) => showTip(e, `${c.advertiser}${c.theme ? `：${c.theme}` : ''}`, rows));
    row.addEventListener('pointerleave', hideTip);
    drill(row, link?.(c), `${c.advertiser} 這一檔 ${c.n} 篇，看文章`);
    box.append(row);
  });
  return box;
}

/**
 * 橫條排行（HTML 版，字級跟著三段字級走）。
 * rows: [{ label, sub?, value, parts?: [[color, n, name]], color?, tag? }]
 */
export function barList(rows, { max = null, unit = '篇' } = {}) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  return el(
    'ol',
    { class: 'barlist anim' },
    ...rows.map((r, i) => {
      const parts = r.parts || [[r.color || 'var(--c-accent)', r.value, '']];
      const bar = seq(el('span', { class: 'track' }, ...parts.filter(([, v]) => v > 0).map(([c, v]) => el('i', { style: `width:${(v / top) * 100}%;background:${c}` }))), i);
      const li = el('li', {}, el('span', { class: 'name' }, r.label, r.tag || null, r.sub ? el('span', { class: 'label' }, r.sub) : null), bar, el('span', { class: 'v num' }, String(r.value)));
      const tipRows = parts.length > 1 ? parts.map(([c, v, name]) => [c, name, v]) : [[parts[0][0], r.sub || unit, r.value]];
      li.addEventListener('pointermove', (e) => showTip(e, typeof r.label === 'string' ? r.label : r.label.textContent, tipRows));
      li.addEventListener('pointerleave', hideTip);
      if (r.href) drill(li, r.href, `${typeof r.label === 'string' ? r.label : r.label.textContent} ${r.value}${unit}，看明細`);
      return li;
    })
  );
}

/** KPI 卡片的迷你趨勢線 */
export function sparkline(values, { w = 120, h = 32 } = {}) {
  if (values.length < 2) return null;
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * (w - 4) + 2, h - 3 - (v / max) * (h - 6)]);
  const [lx, ly] = pts[pts.length - 1];
  return s(
    'svg',
    { width: w, height: h, viewBox: `0 0 ${w} ${h}`, class: 'spark', 'aria-hidden': 'true' },
    s('polyline', { points: pts.map((p) => p.join(',')).join(' '), fill: 'none' }),
    s('circle', { cx: lx, cy: ly, r: 3 })
  );
}
