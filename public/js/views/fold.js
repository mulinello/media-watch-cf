// 收合區塊：次要資訊預設收起，需要時再展開（原生 details，鍵盤與讀屏可用）。
import { el } from '../dom.js';

export function fold(title, content, { open = false, onopen } = {}) {
  const d = el('details', { class: 'fold', open: open || null }, el('summary', {}, title), content);
  if (onopen) {
    let done = false;
    d.addEventListener('toggle', () => {
      if (d.open && !done) (done = true), onopen();
    });
    if (open) (done = true), onopen();
  }
  return d;
}
