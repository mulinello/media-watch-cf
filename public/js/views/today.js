// 首頁：今天要處理的事，加上五家今日執行狀態
import { el, td, table, safeUrl, icon } from '../dom.js';
import { api } from '../api.js';

export default async function today({ go, refreshNav, store }) {
  const o = await api('/api/overview');
  store.counts.authors = o.pendingAuthors;
  refreshNav();
  const src = Object.entries(o.sources);
  const blocked = src.filter(([, s]) => s.blocked);
  const notRun = src.filter(([, s]) => !s.ran);
  const warned = src.filter(([, s]) => !s.blocked && s.warnings.length);

  const items = [];
  if (o.fresh.sponsored.length) items.push({ n: o.fresh.sponsored.length, what: '篇新的確定廣編', hint: '看客戶與產業，決定要不要納入提案', act: ['查看', () => go('hits')] });
  if (o.fresh.exec.length) items.push({ n: o.fresh.exec.length, what: '篇新的高層專訪', hint: '可能是置入專訪，需人工看過', act: ['查看', () => go('hits')] });
  if (o.pendingAuthors) items.push({ n: o.pendingAuthors, what: '位作者待判定', hint: '歸類後會立刻重判他的文章，疑似量會下降', act: ['去歸類', () => go('authors')] });
  if (blocked.length) items.push({ n: blocked.length, what: `家今天被擋：${blocked.map(([, s]) => s.name).join('、')}`, hint: '已停止當天抓取，不會重試；連續數天被擋要調整抓取方式', act: ['執行紀錄', () => go('runs')], bad: true });
  const hourTpe = Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei', hour: 'numeric', hour12: false }));
  if (notRun.length && hourTpe >= 11) items.push({ n: notRun.length, what: `家今天尚未執行：${notRun.map(([, s]) => s.name).join('、')}`, hint: '09:00 排程應已完成；可能是排程或佇列異常', act: ['執行紀錄', () => go('runs')], bad: true });
  for (const h of o.health || []) items.push({ n: '!', what: h, hint: '系統自動檢查執行紀錄發現的異常，日報也會列出', act: ['執行紀錄', () => go('runs')], bad: true });
  if (o.reclassify?.status === 'running') items.push({ n: `${o.reclassify.done}`, what: `／${o.reclassify.total} 篇重判中`, hint: o.reclassify.reason, act: ['重新整理', () => go('today')] });
  if (warned.length) items.push({ n: warned.length, what: `家有警告：${warned.map(([, s]) => s.name).join('、')}`, hint: warned[0][1].warnings[0], act: ['執行紀錄', () => go('runs')], bad: true });

  const list = el('ol', { class: 'todo' });
  if (!items.length) {
    list.append(
      el('li', { class: 'ok' }, el('span', { class: 'n num' }, '0'), el('span', { class: 'what' }, '今天沒有要處理的事', el('span', { class: 'label' }, '已檢查：今日新增廣編與高層專訪、待判定作者、五家被擋與警告、清單歸零、批次未完成、抓取失敗率、連續無收錄')), el('span'))
    );
  }
  for (const it of items) {
    list.append(
      el(
        'li',
        {},
        el('span', { class: 'n num' }, String(it.n)),
        el('span', { class: 'what' }, it.what, it.hint && el('span', { class: 'label' }, it.hint)),
        el('button', { type: 'button', class: 'btn', onclick: it.act[1] }, it.act[0])
      )
    );
  }

  const srcRows = src.map(([, s]) =>
    el(
      'tr',
      {},
      td('媒體', s.name),
      td('狀態', s.blocked ? el('span', { class: 'tag bad' }, '被擋') : !s.ran ? el('span', { class: 'tag editorial' }, '今天未執行') : s.errors || s.warnings.length ? el('span', { class: 'tag suspect' }, '有警告') : el('span', { class: 'tag good' }, '正常')),
      td('清單', s.listed == null ? '未取得' : el('span', { class: 'num' }, String(s.listed))),
      td('新網址', s.fresh == null ? '未取得' : el('span', { class: 'num' }, String(s.fresh))),
      td('收錄', el('span', { class: 'num' }, String(s.kept))),
      td('說明', s.warnings[0] || '', 'muted')
    )
  );

  const scanMsg = el('span', { class: 'inline-msg', role: 'status' });
  const scanBtn = el('button', { type: 'button', class: 'btn primary' }, icon('refresh'), '立即掃描');
  scanBtn.addEventListener('click', async () => {
    scanBtn.disabled = true;
    try {
      const r = await api('/api/scan', {});
      scanMsg.className = 'inline-msg ok';
      scanMsg.textContent = `已排入：${r.queued.length} 家，約 10 分鐘後重新整理`;
    } catch (e) {
      scanMsg.className = 'inline-msg error';
      scanMsg.textContent = `無法掃描：${e.message}`;
      scanBtn.disabled = false;
    }
  });

  const sponsoredList = o.fresh.sponsored.slice(0, 10).map((h) => el('tr', {}, td('媒體', o.sources[h.source]?.name || h.source, 'nowrap'), td('標題', el('a', { href: safeUrl(h.url), target: '_blank', rel: 'noopener noreferrer' }, h.title), 'title'), td('客戶', (h.clients || []).join('、') || '—')));

  return el(
    'div',
    {},
    el('section', { class: 'section' }, el('h2', {}, `今天要處理 ${items.length} 件`), list),
    sponsoredList.length ? el('section', { class: 'section' }, el('h3', {}, '今日新增的確定廣編'), table(['媒體', '標題', '客戶'], sponsoredList)) : null,
    el(
      'section',
      { class: 'section' },
      el('div', { class: 'filters' }, el('h3', { style: null }, '五家今日狀態'), el('span', { class: 'spacer' }), scanMsg, scanBtn),
      table(['媒體', '狀態', '清單', '新網址', '收錄', '說明'], srcRows),
      el('p', { class: 'label' }, `Browser Run 今日用量 ${o.browser.used} ／ ${o.browser.budget} 秒。每日 09:00 自動掃描，12:00 推送日報。`)
    )
  );
}
