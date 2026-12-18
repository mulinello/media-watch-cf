// 共用小元件：標籤、提示、表單欄位、對話框、提案對話框。外來文字一律 textContent。
import { el, icon, safeUrl } from './dom.js';
import { api } from './api.js';
import { me } from './me.js';

/** 收合區塊：非必看的資訊預設收起，展開狀態記在本機，下次照使用者習慣 */
export function fold(key, title, ...kids) {
  let open = false;
  try {
    open = localStorage.getItem(`mw-fold-${key}`) === '1';
  } catch {
    open = false;
  }
  const d = el('details', { class: 'fold', open: open || null }, el('summary', {}, title), ...kids);
  d.addEventListener('toggle', () => {
    try {
      localStorage.setItem(`mw-fold-${key}`, d.open ? '1' : '0');
    } catch {
      // 存不了只影響下次預設
    }
  });
  return d;
}

export const chip = (text, cls = '') => el('span', { class: `chip ${cls}`.trim() }, text);

/** 畫面下方短暫提示 */
export function toast(text) {
  const t = el('div', { class: 'toast', role: 'status' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}

export const field = (label, control, hint) => el('label', { class: 'fld' }, el('span', { class: 'label' }, label), control, hint ? el('span', { class: 'label hint' }, hint) : null);
export const input = (value = '', attrs = {}) => el('input', { class: 'field', value: value ?? '', ...attrs });
export const textarea = (value = '', attrs = {}) => {
  const t = el('textarea', { class: 'field', rows: '4', ...attrs });
  t.value = value ?? '';
  return t;
};
export const select = (value, options, attrs = {}) => el('select', { class: 'field', ...attrs }, ...options.map(([v, t]) => el('option', { value: v, selected: v === value ? true : null }, t)));

/** 對話框：送出成功才關，失敗在底部顯示原因 */
export function dialog(title, body, onSubmit, submitLabel = '儲存') {
  const msg = el('p', { class: 'inline-msg', role: 'status' });
  const submit = el('button', { type: 'submit', class: 'btn primary' }, submitLabel);
  const d = el('dialog', { class: 'dlg', 'aria-label': title });
  const form = el(
    'form',
    {},
    el('header', {}, el('h2', {}, title), el('button', { type: 'button', class: 'icon-btn', 'aria-label': '關閉', onclick: () => d.close() }, icon('close'))),
    el('div', { class: 'dlg-body' }, ...body),
    el('footer', {}, msg, el('button', { type: 'button', class: 'btn', onclick: () => d.close() }, '取消'), submit)
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    msg.className = 'inline-msg';
    msg.textContent = '儲存中…';
    try {
      await onSubmit();
      d.close();
    } catch (err) {
      msg.className = 'inline-msg error';
      msg.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });
  d.append(form);
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}

export const STATUS = { idea: '構想', researching: '研究中', pitched: '已提案', won: '成交', lost: '未成交', dropped: '暫緩' };
export const OPEN_STATUS = ['idea', 'researching', 'pitched'];

/** 新增或編輯提案。p 可只帶部分欄位（從文章、客戶頁帶入） */
export function openProposal(p = {}, onSaved) {
  const f = {
    title: input(p.title, { required: true, maxlength: '120' }),
    client: input(p.client, { maxlength: '40', list: 'dl-clients' }),
    industry: input(p.industry, { maxlength: '20' }),
    angle: textarea(p.angle, { maxlength: '2000' }),
    next: textarea(p.next_step, { rows: '2', maxlength: '500' }),
    status: select(p.status || 'idea', Object.entries(STATUS)),
    due: input(p.due, { type: 'date' }),
  };
  const sources = p.sources || [];
  return dialog(
    p.id ? '編輯提案' : '新增提案機會',
    [
      field('題目', f.title),
      el('div', { class: 'fld-row' }, field('目標客戶', f.client), field('產業', f.industry)),
      field('切入理由', f.angle, '為什麼現在找這家談、有什麼根據'),
      field('下一步', f.next),
      el('div', { class: 'fld-row' }, field('進度', f.status), field('預計日期', f.due)),
      el('p', { class: 'label' }, '提案只有你自己、你的主管與系統管理員看得到。'),
      sources.length ? el('div', { class: 'fld' }, el('span', { class: 'label' }, '來源'), el('ul', { class: 'plain' }, ...sources.map((s) => el('li', {}, el('a', { href: safeUrl(s.url), target: '_blank', rel: 'noopener noreferrer' }, s.title || s.url))))) : null,
      p.owner && p.owner !== me.user ? el('p', { class: 'label' }, `建立者：${p.owner}`) : null,
    ].filter(Boolean),
    async () => {
      // 修改既有提案要帶上次讀到的 updated_at；別人先改過時伺服器回 409，不覆蓋他的修改
      const r = await api('/api/proposals', {
        id: p.id,
        updated_at: p.id ? p.updated_at : undefined,
        title: f.title.value,
        client: f.client.value,
        industry: f.industry.value,
        angle: f.angle.value,
        next_step: f.next.value,
        status: f.status.value,
        due: f.due.value || null,
        sources,
      }).catch((e) => {
        if (e.status !== 409) throw e;
        onSaved?.(); // 背景重讀清單，重新開啟就是最新內容
        throw new Error('別人剛更新了這筆提案，這次沒有存。你的修改還在畫面上，請先複製需要的內容，關閉後重新開啟再改。');
      });
      toast(p.id ? '提案已更新' : '已加入提案機會');
      onSaved?.(r.proposal);
    }
  );
}

/** 客戶名稱清單（提案對話框的自動完成） */
export function clientDatalist(names) {
  document.getElementById('dl-clients')?.remove();
  document.body.append(el('datalist', { id: 'dl-clients' }, ...names.map((n) => el('option', { value: n }))));
}

export const timeTw = (iso) => (iso ? new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');

// 提案漏斗：構想 → 研究中 → 已提案 → 成交，未成交與暫緩另列；數字一眼看出卡在哪一段
const STAGES = [['idea', 'bulb'], ['researching', 'search'], ['pitched', 'megaphone'], ['won', 'check']];
export function pipeline(list) {
  const n = (k) => list.filter((p) => p.status === k).length;
  const top = Math.max(1, ...STAGES.map(([k]) => n(k)));
  const closed = n('lost') + n('dropped');
  return el(
    'ol',
    { class: 'pipeline', 'aria-label': '提案進度分布' },
    ...STAGES.map(([k, ic]) =>
      el(
        'li',
        { class: k === 'won' ? 'won' : null },
        el('span', { class: 'p-h' }, icon(ic), STATUS[k]),
        el('span', { class: 'p-n num' }, String(n(k))),
        el('span', { class: 'p-bar' }, el('i', { style: `width:${(n(k) / top) * 100}%` }))
      )
    ),
    el('li', { class: 'closed' }, el('span', { class: 'p-h' }, icon('close'), '未成交與暫緩'), el('span', { class: 'p-n num' }, String(closed)), el('span', { class: 'p-bar' }))
  );
}
