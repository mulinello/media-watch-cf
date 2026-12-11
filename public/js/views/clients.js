// 客戶名單：依產業逐筆編輯，不再直接改 JSON。儲存時整份送出，伺服器再驗一次。
import { el, td, table, icon } from '../dom.js';
import { api } from '../api.js';

export default async function clients() {
  const data = structuredClone(await api('/api/clients'));
  let cur = 0;
  let dirty = false;
  const msg = el('div', { role: 'status' });
  const holder = el('div');
  const pick = el('select', { 'aria-label': '產業' });
  const saveBtn = el('button', { type: 'button', class: 'btn primary' }, '儲存全部變更');

  const fillPick = () =>
    pick.replaceChildren(...data.industries.map((ind, i) => el('option', { value: String(i), selected: i === cur ? true : null }, `${ind.name}（${ind.clients.length}）`)));

  const markDirty = () => {
    dirty = true;
    msg.replaceChildren(el('div', { class: 'notice' }, '有尚未儲存的變更。'));
  };

  // 前端先檢查，列出每一項問題；伺服器 validateClients 會再檢查一次
  const problems = () => {
    const out = [];
    for (const ind of data.industries) {
      const seen = new Set();
      for (const c of ind.clients) {
        const n = c.name.trim();
        if (!n) out.push(`${ind.name}：有一列客戶名稱空白`);
        else if (n.length < 2) out.push(`${ind.name}：「${n}」太短，容易誤判`);
        if (seen.has(n)) out.push(`${ind.name}：「${n}」重複`);
        seen.add(n);
      }
    }
    return out;
  };

  const draw = () => {
    fillPick();
    const ind = data.industries[cur];
    const rows = ind.clients.map((c, i) => {
      const name = el('input', { type: 'text', value: c.name, 'aria-label': `第 ${i + 1} 列客戶名稱`, maxlength: '40' });
      const alias = el('input', { type: 'text', value: (c.aliases || []).join('、'), 'aria-label': `第 ${i + 1} 列別名，以頓號分隔` });
      name.addEventListener('input', () => ((c.name = name.value), markDirty()));
      alias.addEventListener('input', () => {
        c.aliases = alias.value.split(/[、,，]/).map((x) => x.trim()).filter(Boolean);
        markDirty();
      });
      const del = el('button', { type: 'button', class: 'icon-btn', 'aria-label': `刪除 ${c.name}` }, icon('trash'));
      del.addEventListener('click', () => {
        ind.clients.splice(i, 1);
        markDirty();
        draw();
      });
      return el('tr', {}, td('客戶', name), td('別名', alias), td(null, del, 'actions'));
    });
    const add = el('button', { type: 'button', class: 'btn more' }, icon('plus'), '新增客戶');
    add.addEventListener('click', () => {
      ind.clients.push({ name: '', aliases: [] });
      markDirty();
      draw();
      holder.querySelector('tbody tr:last-child input')?.focus();
    });
    holder.replaceChildren(
      el('p', { class: 'label' }, ind.strict ? '此產業為嚴格比對：一般報導中，品牌要出現在標題或作者欄，或摘要出現兩次以上才算。' : '包含比對：標題、摘要、作者欄出現任一名稱即算。常用詞請寫完整品牌名。'),
      table(['客戶名稱', '別名（頓號分隔）', ''], rows),
      add
    );
  };

  pick.addEventListener('change', () => {
    cur = Number(pick.value);
    draw();
  });
  saveBtn.addEventListener('click', async () => {
    const p = problems();
    if (p.length) {
      msg.replaceChildren(el('div', { class: 'notice error', role: 'alert' }, el('strong', {}, `還有 ${p.length} 個問題，未儲存：`), el('ul', {}, ...p.slice(0, 20).map((x) => el('li', {}, x)))));
      return;
    }
    saveBtn.disabled = true;
    try {
      data.industries.forEach((ind) => ind.clients.forEach((c) => (c.name = c.name.trim())));
      await api('/api/clients', data);
      dirty = false;
      msg.replaceChildren(el('div', { class: 'notice ok' }, '已儲存，下次掃描生效。'));
    } catch (e) {
      console.error('客戶名單儲存失敗', e);
      msg.replaceChildren(el('div', { class: 'notice error', role: 'alert' }, `儲存失敗：${e.message}`));
    } finally {
      saveBtn.disabled = false;
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault();
  });
  draw();
  const total = data.industries.reduce((a, i) => a + i.clients.length, 0);
  return el('div', {}, el('h2', {}, `客戶名單 ${data.industries.length} 個產業、${total} 家`), el('div', { class: 'filters' }, pick, el('span', { class: 'spacer' }), saveBtn), msg, holder);
}
