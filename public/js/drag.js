// 拖放：滑鼠與手指共用 Pointer Events，不靠 HTML5 drag（手機不支援）。
// 卡片整張可拖；手指要先按住 250ms 才開始拖，避免和捲動搶手勢。鍵盤用左右鍵移到相鄰欄。
// 放下區：任何帶 data-drop 的元素。拖曳中把手指下方的放下區標成 .drop-over。
// 帶 payload 的拖曳（文章、新聞）會在畫面底部浮出「加入提案」放下區，放下就開新增提案對話框並帶入欄位。

const HOLD_MS = 250; // 手指長按門檻
const MOVE_PX = 6; // 滑鼠移動門檻

/**
 * @param {HTMLElement} card 可拖的卡片
 * @param {object} o
 * @param {(zone: string) => (void|Promise<void>)} o.onDrop 放到另一個區時呼叫，zone 為 data-drop 值
 * @param {() => string} o.current 目前所在區
 * @param {string[]} o.order 區的順序（鍵盤左右移動用）
 * @param {string} [o.label] 拖曳時跟著手指的文字（表格列用，避免複製整列）
 * @param {() => object} [o.payload] 提案欄位 { title, client, industry, angle, sources:[{title,url}] }；有給才出現「加入提案」放下區
 */
export function draggable(card, { onDrop = () => {}, current = () => null, order = [], payload = null, label = '' }) {
  card.classList.add('draggable');
  if (card.tabIndex < 0) card.tabIndex = 0;
  let start = null;
  let timer = 0;
  let ghost = null;
  let over = null;
  let offset = [0, 0];

  const zoneAt = (x, y) => {
    if (ghost) ghost.style.visibility = 'hidden';
    const z = document.elementFromPoint(x, y)?.closest('[data-drop]');
    if (ghost) ghost.style.visibility = '';
    return z;
  };

  const begin = (e) => {
    const r = card.getBoundingClientRect();
    offset = [e.clientX - r.left, e.clientY - r.top];
    if (label) {
      ghost = document.createElement('div');
      ghost.className = 'drag-ghost drag-chip';
      ghost.textContent = label;
      offset = [16, 16];
    } else {
      ghost = card.cloneNode(true);
      ghost.classList.add('drag-ghost');
      ghost.style.width = `${r.width}px`;
    }
    document.body.append(ghost);
    if (payload) document.body.append(dock());
    card.classList.add('drag-src');
    document.body.classList.add('dragging');
    navigator.vibrate?.(10);
    move(e);
  };

  const move = (e) => {
    if (!ghost) return;
    ghost.style.transform = `translate(${e.clientX - offset[0]}px, ${e.clientY - offset[1]}px) rotate(-2deg)`;
    const z = zoneAt(e.clientX, e.clientY);
    if (z !== over) {
      over?.classList.remove('drop-over');
      over = z;
      over?.classList.add('drop-over');
    }
    // 靠近視窗上下緣時自動捲動（手機上欄位是直排）
    const edge = 60;
    if (e.clientY < edge) window.scrollBy(0, -12);
    else if (e.clientY > innerHeight - edge) window.scrollBy(0, 12);
  };

  const end = async (e, cancel = false) => {
    clearTimeout(timer);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    card.removeEventListener('contextmenu', noMenu);
    start = null;
    if (!ghost) return;
    const zone = cancel ? null : over?.dataset.drop;
    over?.classList.remove('drop-over');
    over = null;
    ghost.remove();
    ghost = null;
    document.querySelector('.drag-dock')?.remove();
    card.classList.remove('drag-src');
    document.body.classList.remove('dragging');
    card.dataset.justDragged = '1';
    setTimeout(() => delete card.dataset.justDragged, 0);
    if (zone === DOCK) {
      const { openProposal } = await import('./ui.js');
      openProposal(payload());
    } else if (zone && zone !== current()) await onDrop(zone);
  };

  const onMove = (e) => {
    if (ghost) {
      e.preventDefault();
      move(e);
      return;
    }
    if (!start) return;
    const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
    if (start.touch) {
      if (dist > 10) end(e, true); // 長按前就移動：當作捲動
    } else if (dist > MOVE_PX) begin(e);
  };
  const onUp = (e) => end(e);
  const onCancel = (e) => end(e, true);
  const noMenu = (e) => e.preventDefault();

  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('a, button, input, select, textarea, summary')) return;
    start = { x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse' };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    if (start.touch) {
      card.addEventListener('contextmenu', noMenu);
      timer = setTimeout(() => {
        card.classList.add('drag-armed');
        begin(e);
      }, HOLD_MS);
    }
  });
  // 拖曳開始後禁止頁面捲動搶走手勢
  card.addEventListener('touchmove', (e) => ghost && e.preventDefault(), { passive: false });

  card.addEventListener('keydown', async (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = order.indexOf(current());
    const next = order[i + (e.key === 'ArrowRight' ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    await onDrop(next);
  });
}

const DOCK = '__proposal';
function dock() {
  const d = document.createElement('div');
  d.className = 'drag-dock';
  d.dataset.drop = DOCK;
  d.textContent = '放到這裡加入提案';
  return d;
}

/** 放下後的落定動畫：從舊位置滑到新位置（FLIP） */
export function settle(node, from) {
  if (!from || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const to = node.getBoundingClientRect();
  node.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.7,.3,1)' });
}
