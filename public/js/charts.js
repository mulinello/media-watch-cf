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
const txt = (str, attrs) => {
  const t = s('text', attrs);
  t.textContent = str;
  return t;
};

// 媒體固定配色：依設定檔順序，不隨篩選重排
export const mediaColor = (i) => `var(--c-media-${(i % 5) + 1})`;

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

/** y 軸上限：4 格、每格 1／2／5 × 10ⁿ，刻度都是整數 */
function niceMax(v) {
  const raw = Math.max(1, v / 4);
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * p).find((x) => x >= raw);
  return Math.max(1, Math.ceil(step)) * 4;
}
// 上緣圓角的柱子（底部貼基線保持直角）
function topRounded(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * 每日（週）堆疊柱狀圖。timeline: [{ key, end, bySource, total, partial }]
 * 容器寬度變動時重畫；回傳的節點直接放進版面。
 */
export function stackedBars(timeline, sourceIds, names, { bucket = 'day', height = 240 } = {}) {
  const box = el('div', { class: 'viz-plot' });
  const draw = () => {
    const W = Math.max(280, box.clientWidth || 600);
    const H = height;
    const m = { t: 12, r: 8, b: 28, l: 32 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const max = niceMax(Math.max(1, ...timeline.map((d) => d.total)));
    const n = timeline.length;
    const slot = iw / n;
    const bw = Math.min(48, Math.max(4, slot * 0.68));
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'viz', role: 'img', 'aria-label': `${bucket === 'week' ? '每週' : '每日'}確定廣編篇數，依媒體堆疊` });
    // 收錄前的區段：淡底＋文字說明
    const firstFull = timeline.findIndex((d) => !d.partial);
    const partialEnd = firstFull === -1 ? n : firstFull;
    if (partialEnd > 0) {
      svg.append(s('rect', { x: m.l, y: m.t, width: partialEnd * slot, height: ih, class: 'viz-partial' }));
      if (partialEnd * slot > 72) svg.append(txt('收錄前，只含回補舊文', { x: m.l + 6, y: m.t + 14, class: 'viz-note' }));
    }
    // 格線與 y 刻度
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i;
      const y = m.t + ih - (v / max) * ih;
      svg.append(s('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, class: i === 0 ? 'viz-base' : 'viz-grid' }));
      svg.append(txt(String(Math.round(v)), { x: m.l - 6, y: y + 4, class: 'viz-tick', 'text-anchor': 'end' }));
    }
    // x 標籤：最多約 8 個，避免重疊
    const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 64))));
    timeline.forEach((d, i) => {
      const cx = m.l + slot * i + slot / 2;
      if (i % every === 0 || i === n - 1) {
        if (i !== n - 1 && n - 1 - i < every) return;
        svg.append(txt(d.key.slice(5).replace('-', '/'), { x: cx, y: H - 8, class: 'viz-tick', 'text-anchor': 'middle' }));
      }
      // 色塊由下往上疊，相鄰色塊留 2px
      let y = m.t + ih;
      const segs = sourceIds.map((sid, si) => [sid, si, d.bySource[sid] || 0]).filter(([, , v]) => v > 0);
      segs.forEach(([, si, v], k) => {
        const h = (v / max) * ih;
        const gap = k > 0 ? 2 : 0;
        const top = k === segs.length - 1;
        const y0 = y - h;
        const hh = Math.max(1, h - gap);
        svg.append(top ? s('path', { d: topRounded(cx - bw / 2, y0, bw, hh, 4), fill: mediaColor(si), class: d.partial ? 'faded' : null }) : s('rect', { x: cx - bw / 2, y: y0, width: bw, height: hh, fill: mediaColor(si), class: d.partial ? 'faded' : null }));
        y = y0;
      });
      if (d.total > 0 && n <= 16) svg.append(txt(String(d.total), { x: cx, y: y - 6, class: 'viz-val', 'text-anchor': 'middle' }));
      // 懸停熱區比柱子大：整格
      const hit = s('rect', { x: m.l + slot * i, y: m.t, width: slot, height: ih, class: 'viz-hit', tabindex: '0', 'aria-label': `${d.key} 共 ${d.total} 篇` });
      const label = bucket === 'week' ? `${d.key.slice(5).replace('-', '/')}–${d.end.slice(5).replace('-', '/')} 這週` : d.key.replace(/-/g, '/');
      const rows = [...sourceIds.map((sid, si) => [mediaColor(si), names[sid] || sid, d.bySource[sid] || 0]).reverse(), [null, '合計', d.total]];
      hit.addEventListener('pointermove', (e) => showTip(e, d.partial ? `${label}（收錄前）` : label, rows));
      hit.addEventListener('pointerleave', hideTip);
      hit.addEventListener('focus', (e) => {
        const r = e.target.getBoundingClientRect();
        showTip({ clientX: r.right, clientY: r.top }, label, rows);
      });
      hit.addEventListener('blur', hideTip);
      svg.append(hit);
    });
    box.replaceChildren(svg);
  };
  let last = 0;
  new ResizeObserver(() => {
    if (Math.abs((box.clientWidth || 0) - last) < 4) return;
    last = box.clientWidth;
    draw();
  }).observe(box);
  return box;
}

/** 圖例：色塊＋名稱 */
export function legend(items) {
  return el('ul', { class: 'viz-legend' }, ...items.map(([color, name]) => el('li', {}, el('i', { class: 'sw', style: `background:${color}` }), name)));
}

/**
 * 橫條排行（HTML 版，字級跟著三段字級走）。
 * rows: [{ label, sub?, value, parts?: [[color, n, name]], color?, tag? }]
 */
export function barList(rows, { max = null, unit = '篇' } = {}) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  return el(
    'ol',
    { class: 'barlist' },
    ...rows.map((r) => {
      const parts = r.parts || [[r.color || 'var(--c-accent)', r.value, '']];
      const bar = el('span', { class: 'track' }, ...parts.filter(([, v]) => v > 0).map(([c, v]) => el('i', { style: `width:${(v / top) * 100}%;background:${c}` })));
      const li = el('li', {}, el('span', { class: 'name' }, r.label, r.tag || null, r.sub ? el('span', { class: 'label' }, r.sub) : null), bar, el('span', { class: 'v num' }, String(r.value)));
      const tipRows = parts.length > 1 ? parts.map(([c, v, name]) => [c, name, v]) : [[parts[0][0], r.sub || unit, r.value]];
      li.addEventListener('pointermove', (e) => showTip(e, r.label, tipRows));
      li.addEventListener('pointerleave', hideTip);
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
