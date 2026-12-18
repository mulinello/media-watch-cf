// 拖放指派：Pointer Events，滑鼠與手指都能用。
// 兩種操作：①按住業務卡片拖到客戶列放開；②點一下業務卡片（選取），再點客戶列。
// 鍵盤與讀屏仍可用總表格子按鈕，拖放只是更快的方式。
import { el } from '../dom.js';
import { reducedMotion } from '../charts.js';

let docClick = null;
const MOVE = 6; // 移動超過這個距離才算拖曳，否則當作點選

/**
 * chips：[{ key, label, sub }]
 * targetOf(node)：回傳放開位置對應的目標元素（例如客戶列），沒有回 null
 * onDrop(key, target)：放開或點選後執行，回傳 Promise
 */
export function dragTray(chips, { hint, targetOf, onDrop }) {
  let picked = null;
  const status = el('span', { class: 'label', role: 'status', 'aria-live': 'polite' }, hint);
  const tray = el('div', { class: 'dnd-tray' }, status, el('div', { class: 'dnd-chips' }));
  const box = tray.lastChild;

  const setPicked = (chip) => {
    for (const c of box.children) c.setAttribute('aria-pressed', String(c === chip));
    picked = chip;
    status.textContent = chip ? `已選 ${chip.dataset.label}，點客戶列即可指派；再點一次卡片取消` : hint;
    document.body.classList.toggle('dnd-picking', !!chip);
  };

  // 點選模式：選了業務後點客戶列。document 上只掛一個，重建總表時換掉舊的
  if (docClick) document.removeEventListener('click', docClick, true);
  docClick = (e) => {
    if (!tray.isConnected) {
      document.removeEventListener('click', docClick, true);
      docClick = null;
      return;
    }
    if (!picked) return;
    if (e.target.closest('.dnd-chip, a, button, select, input, summary')) return;
    const t = targetOf(e.target);
    if (!t) return;
    e.preventDefault();
    const key = picked.dataset.key;
    setPicked(null);
    onDrop(key, t);
  };
  document.addEventListener('click', docClick, true);

  for (const c of chips) {
    const chip = el('button', { type: 'button', class: 'dnd-chip', 'data-key': c.key, 'data-label': c.label, 'aria-pressed': 'false' }, el('b', {}, c.label), c.sub ? el('span', { class: 'label' }, c.sub) : null);
    box.append(chip);
    chip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const x0 = e.clientX;
      const y0 = e.clientY;
      let ghost = null;
      let over = null;
      let raf = 0;
      let lastY = y0;
      chip.setPointerCapture(e.pointerId);
      // 拖到畫面上下緣時自動捲動
      const edgeScroll = () => {
        const edge = 72;
        const dy = lastY < edge ? -14 : lastY > innerHeight - edge ? 14 : 0;
        if (dy) scrollBy(0, dy);
        raf = requestAnimationFrame(edgeScroll);
      };
      const move = (ev) => {
        lastY = ev.clientY;
        if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) < MOVE) return;
        if (!ghost) {
          ghost = el('div', { class: 'dnd-ghost' }, chip.dataset.label);
          document.body.append(ghost);
          chip.classList.add('dragging');
          raf = requestAnimationFrame(edgeScroll);
        }
        ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
        const t = targetOf(document.elementFromPoint(ev.clientX, ev.clientY));
        if (t !== over) {
          over?.classList.remove('dnd-over');
          t?.classList.add('dnd-over');
          over = t;
        }
      };
      const end = (ev) => {
        chip.removeEventListener('pointermove', move);
        chip.removeEventListener('pointerup', end);
        chip.removeEventListener('pointercancel', end);
        cancelAnimationFrame(raf);
        chip.classList.remove('dragging');
        over?.classList.remove('dnd-over');
        if (!ghost) {
          // 沒拖動：切換點選
          setPicked(picked === chip ? null : chip);
          return;
        }
        ghost.remove();
        if (ev.type === 'pointerup' && over) onDrop(chip.dataset.key, over);
      };
      chip.addEventListener('pointermove', move);
      chip.addEventListener('pointerup', end);
      chip.addEventListener('pointercancel', end);
    });
    // 鍵盤 Enter／空白鍵觸發的 click 也走點選模式
    chip.addEventListener('click', (e) => {
      if (e.detail === 0) setPicked(picked === chip ? null : chip);
    });
  }
  return tray;
}

/** 指派成功後的列：短暫亮起 */
export function flash(node) {
  if (reducedMotion()) return;
  node.classList.remove('flash');
  void node.offsetWidth;
  node.classList.add('flash');
}
