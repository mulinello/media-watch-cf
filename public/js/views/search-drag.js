// 搜尋結果的拖放：把文章拖到畫面底部的投放區，收藏、加入提案或直接改判定。
// 滑鼠：按住移動 6px 即開始拖。手指：長按 250ms（有震動回饋時會震一下）再拖；長按前就滑動視為捲動，不干擾。
// 用 Pointer Events 自己做，不用 HTML5 DnD（手機瀏覽器不支援）。外來文字一律 textContent。
import { el } from '../dom.js';

const LONG_PRESS = 250;
const MOUSE_SLOP = 6;
const TOUCH_SLOP = 8;

/**
 * @param table   結果表格（委派監聽 tr.search-row）
 * @param getItem (tr) => 文章物件
 * @param targets [{ key, label, cls, accept(item) => bool, drop(item) => Promise }]
 */
export function enableDrag(table, getItem, targets) {
  let pending = null; // { tr, x, y, timer, pointerId, touch }
  let drag = null; // { item, ghost, dock, over }

  // 標題連結也可以拖（手指最常按的就是標題）；拖完要擋掉那一次點擊，免得同時開新分頁
  const isControl = (t) => t.closest('button, input, select, textarea, label');
  let justDragged = false;

  function start(tr, e) {
    const item = getItem(tr);
    if (!item) return;
    const usable = targets.filter((t) => t.accept(item));
    if (!usable.length) return;
    const ghost = el('div', { class: 'search-ghost', 'aria-hidden': 'true' }, item.title);
    const zones = usable.map((t) => el('div', { class: `search-drop ${t.cls || ''}`.trim(), 'data-key': t.key }, t.label));
    const dock = el('div', { class: 'search-dock', role: 'region', 'aria-label': '放開以執行' }, el('p', { class: 'label' }, '拖到下方放開'), el('div', { class: 'search-dock-zones' }, ...zones));
    document.body.append(ghost, dock);
    tr.classList.add('search-dragging');
    document.documentElement.classList.add('search-drag-active');
    window.getSelection()?.removeAllRanges();
    drag = { tr, item, ghost, dock, over: null, targets: usable };
    navigator.vibrate?.(15);
    move(e.clientX, e.clientY);
  }

  function move(x, y) {
    if (!drag) return;
    drag.ghost.style.transform = `translate(${x + 12}px, ${y + 12}px)`;
    const hit = document.elementFromPoint(x, y)?.closest('.search-drop');
    if (hit !== drag.over) {
      drag.over?.classList.remove('over');
      hit?.classList.add('over');
      drag.over = hit || null;
    }
  }

  async function end(cancelled) {
    if (!drag) return;
    const { tr, item, ghost, dock, over } = drag;
    drag = null;
    justDragged = true;
    setTimeout(() => (justDragged = false), 0);
    tr.classList.remove('search-dragging');
    document.documentElement.classList.remove('search-drag-active');
    ghost.remove();
    if (cancelled || !over) {
      dock.remove();
      return;
    }
    const t = targets.find((x) => x.key === over.dataset.key);
    over.classList.add('busy');
    try {
      await t.drop(item, tr);
      dock.classList.add('done');
    } catch (e) {
      console.error('拖放動作失敗', e);
      over.textContent = `失敗：${e.message}`;
      over.classList.add('error');
      await new Promise((r) => setTimeout(r, 1800));
    }
    setTimeout(() => dock.remove(), 250);
  }

  table.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || drag) return;
    const tr = e.target.closest('tr.search-row');
    if (!tr || isControl(e.target)) return;
    const touch = e.pointerType !== 'mouse';
    pending = { tr, x: e.clientX, y: e.clientY, pointerId: e.pointerId, touch };
    if (touch) {
      pending.timer = setTimeout(() => {
        if (!pending) return;
        const p = pending;
        pending = null;
        start(p.tr, { clientX: p.x, clientY: p.y });
      }, LONG_PRESS);
    }
  });
  window.addEventListener('pointermove', (e) => {
    if (drag) return move(e.clientX, e.clientY);
    if (!pending || e.pointerId !== pending.pointerId) return;
    const d = Math.hypot(e.clientX - pending.x, e.clientY - pending.y);
    if (pending.touch) {
      if (d > TOUCH_SLOP) clearTimeout(pending.timer), (pending = null); // 長按前就滑動：當成捲動
    } else if (d > MOUSE_SLOP) {
      const p = pending;
      pending = null;
      start(p.tr, e);
    }
  });
  // 拖曳中擋掉手機的捲動（touchmove 才能 preventDefault）
  window.addEventListener(
    'touchmove',
    (e) => {
      if (drag) e.preventDefault();
    },
    { passive: false }
  );
  window.addEventListener('pointerup', () => {
    if (pending) clearTimeout(pending.timer), (pending = null);
    end(false);
  });
  window.addEventListener('pointercancel', () => {
    if (pending) clearTimeout(pending.timer), (pending = null);
    end(true);
  });
  window.addEventListener('keydown', (e) => e.key === 'Escape' && end(true));
  table.addEventListener(
    'click',
    (e) => {
      if (justDragged) e.preventDefault(), e.stopPropagation();
    },
    true
  );
  // 滑鼠拖標題時不要觸發瀏覽器原生的連結拖曳
  table.addEventListener('dragstart', (e) => {
    if (e.target.closest?.('tr.search-row')) e.preventDefault();
  });
  // 手指長按時不要跳出系統選單；滑鼠右鍵照常
  table.addEventListener('contextmenu', (e) => {
    if ((pending?.touch || drag) && e.target.closest('tr.search-row')) e.preventDefault();
  });
}

/** 右下角提示，可帶一個動作（例：復原） */
export function toast(text, action) {
  document.querySelector('.search-toast')?.remove();
  const t = el('div', { class: 'search-toast', role: 'status' }, el('span', {}, text));
  if (action) {
    t.append(
      el(
        'button',
        {
          type: 'button',
          class: 'search-link',
          onclick: async () => {
            t.remove();
            try {
              await action.run();
            } catch (e) {
              console.error('復原失敗', e);
              toast(`復原失敗：${e.message}`);
            }
          },
        },
        action.label
      )
    );
  }
  document.body.append(t);
  setTimeout(() => t.remove(), action ? 6000 : 2600);
}
