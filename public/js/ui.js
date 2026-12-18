// 共用元件：頁首、分頁籤、文章卡片、對話框（提案、人工更正、情報）。外來文字一律 textContent。
import { el, icon, tag, safeUrl, fmtDate, LABEL } from './dom.js';
import { api } from './api.js';
import { can, me } from './me.js';

/** 頁首：小標、標題、說明，右側放動作 */
export function pageHead(title, sub, ...right) {
  return el(
    'header',
    { class: 'page-head' },
    el('div', {}, el('p', { class: 'kicker' }, 'The Intelligence Desk'), el('h1', {}, title), sub ? el('p', { class: 'sub' }, sub) : null),
    right.length ? el('div', { class: 'page-tools' }, ...right) : null
  );
}

/** 分頁籤：[{ key, label, count }]，目前的以 aria-current 標示 */
export function tabs(items, cur, onPick) {
  return el(
    'nav',
    { class: 'tabs', 'aria-label': '子分頁' },
    ...items.map((t) =>
      el(
        'a',
        { href: t.href || '#', 'aria-current': t.key === cur ? 'page' : null, onclick: onPick ? (e) => (e.preventDefault(), onPick(t.key)) : null },
        t.label,
        t.count ? el('span', { class: 'count num' }, String(t.count)) : null
      )
    )
  );
}

/** 依搜尋詞把文字切成「一般／命中」片段；命中用 <mark>，全部經 textContent */
export function highlight(text, terms = []) {
  const s = String(text || '');
  const ts = [...new Set(terms.map((t) => String(t).trim()).filter((t) => t.length))].sort((a, b) => b.length - a.length);
  if (!ts.length || !s) return [s];
  const low = s.toLowerCase();
  const out = [];
  let i = 0;
  while (i < s.length) {
    const hit = ts.find((t) => low.startsWith(t.toLowerCase(), i)); // 已依長度排序，先比長詞
    if (hit) {
      out.push(el('mark', {}, s.slice(i, i + hit.length)));
      i += hit.length;
      continue;
    }
    let j = i + 1;
    while (j < s.length && !ts.some((t) => low.startsWith(t.toLowerCase(), j))) j++;
    out.push(s.slice(i, j));
    i = j;
  }
  return out;
}

export const chip = (text, cls = '') => el('span', { class: `chip ${cls}`.trim() }, text);

/** 收藏星號 */
export function starButton(item, savedIds) {
  const b = el('button', { type: 'button', class: 'icon-btn', 'aria-pressed': String(savedIds.has(item.id)), 'aria-label': `收藏：${item.title}` }, el('span', { class: 'off' }, icon('star')), el('span', { class: 'on' }, icon('star', { filled: true })));
  b.addEventListener('click', async () => {
    const on = savedIds.has(item.id);
    b.disabled = true;
    try {
      await api('/api/save', { id: item.id, action: on ? 'remove' : 'add' });
      on ? savedIds.delete(item.id) : savedIds.add(item.id);
      b.setAttribute('aria-pressed', String(!on));
    } catch (e) {
      console.error('收藏失敗', e);
      b.title = `收藏失敗：${e.message}`;
    } finally {
      b.disabled = false;
    }
  });
  return b;
}

/**
 * 文章卡片：媒體、判定、日期、作者 → 標題 → 摘要 → 判定依據 → 廣告主與客戶 → 動作
 * opts: { names, terms, savedIds, onChange }
 */
export function articleCard(h, { names = {}, terms = [], savedIds = new Set(), onChange } = {}) {
  const adv = h.advertisers || [];
  const meta = el(
    'div',
    { class: 'card-meta' },
    el('span', { class: `media m-${h.source}` }, names[h.source] || h.source),
    tag(h.verdict),
    h.override ? chip('人工更正', 'warn') : null,
    el('span', { class: 'num' }, fmtDate(h.date)),
    h.author ? el('span', {}, '文／', ...highlight(h.author, terms)) : null,
    ...(h.industries || []).map((i) => el('span', { class: 'label' }, i))
  );
  const reasons = (h.reasons || []).slice(0, 4);
  const evid = reasons.length ? el('div', { class: 'evidence' }, el('span', { class: 'label' }, '判定依據'), ...reasons.map((r) => chip(r))) : null;
  const who =
    adv.length || h.clients?.length
      ? el(
          'div',
          { class: 'evidence' },
          adv.length ? el('span', { class: 'label' }, '廣告主') : null,
          ...adv.map((a) => chip(a.name, a.isClient ? 'client' : '')),
          h.clients?.length ? el('span', { class: 'label' }, '提及客戶') : null,
          ...(h.clients || []).map((c) => el('a', { class: 'chip link', href: `#clients/${encodeURIComponent(c)}` }, c))
        )
      : null;
  const actions = el(
    'div',
    { class: 'card-actions' },
    el('button', { type: 'button', class: 'linkbtn', onclick: () => openProposal({ title: h.title, client: h.clients?.[0] || adv[0]?.name || '', industry: h.industries?.[0] || '', sources: [{ title: h.title, url: h.url, articleId: h.id }] }) }, icon('plus'), '加入提案機會'),
    can('sales') ? el('button', { type: 'button', class: 'linkbtn', onclick: () => openOverride(h, onChange) }, '更正判定') : null,
    h.override ? el('span', { class: 'label' }, `由 ${h.override.by} 更正${h.override.note ? `：${h.override.note}` : ''}`) : null
  );
  return el(
    'article',
    { class: `card art v-${h.verdict}` },
    el('div', { class: 'card-main' }, meta, el('h3', {}, el('a', { href: safeUrl(h.url), target: '_blank', rel: 'noopener noreferrer' }, ...highlight(h.title, terms))), h.summary ? el('p', { class: 'summary' }, ...highlight(h.summary, terms)) : null, evid, who, actions),
    el('div', { class: 'card-side' }, starButton(h, savedIds), el('span', { class: 'score num', title: '判定分數' }, String(h.score ?? '')))
  );
}

// ---------- 對話框 ----------
function dialog(title, body, onSubmit, submitLabel = '儲存') {
  const msg = el('p', { class: 'inline-msg', role: 'status' });
  const submit = el('button', { type: 'submit', class: 'btn primary' }, submitLabel);
  const d = el('dialog', { class: 'dlg' });
  const form = el(
    'form',
    { method: 'dialog' },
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
export const field = (label, input, hint) => el('label', { class: 'fld' }, el('span', { class: 'label' }, label), input, hint ? el('span', { class: 'label hint' }, hint) : null);
export const input = (value = '', attrs = {}) => el('input', { class: 'field', value: value ?? '', ...attrs });
export const textarea = (value = '', attrs = {}) => {
  const t = el('textarea', { class: 'field', rows: '4', ...attrs });
  t.value = value ?? '';
  return t;
};
export const select = (value, options, attrs = {}) => el('select', { class: 'field', ...attrs }, ...options.map(([v, t]) => el('option', { value: v, selected: v === value ? true : null }, t)));

export const STATUS = { idea: '構想', researching: '研究中', pitched: '已提案', won: '成交', lost: '未成交', dropped: '暫緩' };
export const INTEL_KIND = { official: '官方消息', news: '新聞', event: '活動', partnership: '合作紀錄', other: '其他' };

/** 新增或編輯提案。p 可只帶部分欄位（從文章或情報帶入） */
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
      el('p', { class: 'label' }, '提案只有你自己、主管與管理者看得到。'),
      sources.length ? el('div', { class: 'fld' }, el('span', { class: 'label' }, '來源'), el('ul', { class: 'plain' }, ...sources.map((s) => el('li', {}, el('a', { href: safeUrl(s.url), target: '_blank', rel: 'noopener noreferrer' }, s.title || s.url))))) : null,
      p.owner && p.owner !== me.user ? el('p', { class: 'label' }, `建立者：${p.owner}`) : null,
    ].filter(Boolean),
    async () => {
      const r = await api('/api/proposals', {
        id: p.id,
        title: f.title.value,
        client: f.client.value,
        industry: f.industry.value,
        angle: f.angle.value,
        next_step: f.next.value,
        status: f.status.value,
        due: f.due.value || null,
        sources,
      });
      toast(p.id ? '提案已更新' : '已加入提案機會');
      onSaved?.(r.proposal);
    }
  );
}

/** 人工更正判定與廣告主 */
export function openOverride(h, onSaved) {
  const v = select(h.override?.verdict || '', [['', '不改判定（只補廣告主）'], ...Object.entries(LABEL)]);
  const adv = input(h.override?.advertiser || (h.advertisers || [])[0]?.name || '', { maxlength: '60', placeholder: '出錢的企業，例：全聯' });
  const note = input(h.override?.note || '', { maxlength: '200', placeholder: '例：內文有「廣告」標示' });
  const body = [
    el('p', { class: 'lead' }, h.title),
    el('p', { class: 'label' }, `目前：${LABEL[h.verdict]}。依據：${(h.reasons || []).join('；') || '—'}`),
    field('正確判定', v),
    field('廣告主', adv, '只有確定廣編、高層專訪會記入廣告主帳本'),
    field('說明', note),
  ];
  if (h.override) {
    body.push(
      el(
        'button',
        {
          type: 'button',
          class: 'btn',
          onclick: async (e) => {
            e.target.disabled = true;
            await api('/api/override', { id: h.id, clear: true });
            toast('已取消更正，回到規則判定');
            e.target.closest('dialog').close();
            onSaved?.();
          },
        },
        '取消更正'
      )
    );
  }
  return dialog('更正判定', body, async () => {
    await api('/api/override', { id: h.id, verdict: v.value || null, advertiser: adv.value, note: note.value });
    toast('已更正，之後掃描與重判都會沿用');
    onSaved?.();
  });
}

/** 新增或編輯團隊情報 */
export function openIntel(x = {}, industries = [], onSaved) {
  const f = {
    title: input(x.title, { required: true, maxlength: '200' }),
    industry: select(x.industry || industries[0] || '', industries.map((i) => [i, i])),
    kind: select(x.kind || 'news', Object.entries(INTEL_KIND)),
    url: input(x.url, { type: 'url', placeholder: 'https://', maxlength: '1000' }),
    date: input(x.date, { type: 'date' }),
    clients: input((x.clients || []).join('、'), { placeholder: '以頓號分隔，例：玉山金控、玉山銀行' }),
    facts: textarea(x.facts, { maxlength: '3000' }),
    inference: textarea(x.inference, { rows: '3', maxlength: '2000' }),
    angle: textarea(x.angle, { rows: '3', maxlength: '2000' }),
  };
  return dialog(
    x.id ? '編輯情報' : '新增情報',
    [
      field('標題', f.title),
      el('div', { class: 'fld-row' }, field('產業', f.industry), field('類型', f.kind), field('日期', f.date)),
      field('來源網址', f.url, '一律附原始來源'),
      field('關聯客戶', f.clients),
      field('已知事實', f.facts, '只寫來源上看得到的內容'),
      field('分析推論', f.inference, '標明是推論，不要寫成事實'),
      field('提案切角', f.angle),
    ],
    async () => {
      const r = await api('/api/intel', {
        id: x.id,
        title: f.title.value,
        industry: f.industry.value,
        kind: f.kind.value,
        url: f.url.value,
        date: f.date.value || null,
        clients: f.clients.value.split(/[、,，\s]+/).filter(Boolean),
        facts: f.facts.value,
        inference: f.inference.value,
        angle: f.angle.value,
      });
      toast('情報已儲存');
      onSaved?.(r.intel);
    }
  );
}

/** 右下角短暫提示 */
export function toast(text) {
  const t = el('div', { class: 'toast', role: 'status' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}

/** 客戶名稱清單（提案對話框的自動完成） */
export function clientDatalist(names) {
  document.getElementById('dl-clients')?.remove();
  document.body.append(el('datalist', { id: 'dl-clients' }, ...names.map((n) => el('option', { value: n }))));
}

export const timeTw = (iso) => (iso ? new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
