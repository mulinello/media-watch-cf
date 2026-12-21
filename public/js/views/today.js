// 首頁（總覽）：KPI、今天要處理、各家趨勢與產業分布一定顯示；廣告主矩陣、檔期、今日清單與五家狀態收在可展開區塊
import { el, td, table, safeUrl, icon } from '../dom.js';
import { api } from '../api.js';
import { heatmap, dotMatrix, gantt, legend, barList, sparkline, countUp, drill } from '../charts.js';
import { searchHref } from '../drill.js';
import { fold } from '../ui.js';
import { period, periodQuery, setPeriod } from '../period.js';

const RANGES = [7, 30, 90];
let animated = false; // KPI 數字只在第一次載入時跳動

function todoItems(o, go) {
  const src = Object.entries(o.sources);
  const blocked = src.filter(([, s]) => s.blocked);
  const notRun = src.filter(([, s]) => !s.ran);
  const warned = src.filter(([, s]) => !s.blocked && s.warnings.length);
  const items = [];
  if (o.fresh.sponsored.length) items.push({ n: o.fresh.sponsored.length, what: '篇新的確定廣編', hint: '看客戶與產業，決定要不要納入提案', act: ['查看', () => go('hits')], ic: 'megaphone' });
  if (o.fresh.exec.length) items.push({ n: o.fresh.exec.length, what: '篇新的高層專訪', hint: '可能是置入專訪，需人工看過', act: ['查看', () => go('hits')], ic: 'user' });
  if (o.pendingAuthors) items.push({ n: o.pendingAuthors, what: '位作者待判定', hint: '歸類後會立刻重判他的文章，疑似量會下降', act: ['去歸類', () => go('authors')], ic: 'edit' });
  if (blocked.length) items.push({ n: blocked.length, what: `家今天被擋：${blocked.map(([, s]) => s.name).join('、')}`, hint: '已停止當天抓取，不會重試；連續數天被擋要調整抓取方式', act: ['執行紀錄', () => go('runs')], bad: true });
  const hourTpe = Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei', hour: 'numeric', hour12: false }));
  if (notRun.length && hourTpe >= 11) items.push({ n: notRun.length, what: `家今天尚未執行：${notRun.map(([, s]) => s.name).join('、')}`, hint: '09:00 排程應已完成；可能是排程或佇列異常', act: ['執行紀錄', () => go('runs')], bad: true });
  for (const h of o.health || []) items.push({ n: '!', what: h, hint: '系統自動檢查執行紀錄發現的異常，日報也會列出', act: ['執行紀錄', () => go('runs')], bad: true });
  if (o.reclassify?.status === 'running') items.push({ n: `${o.reclassify.done}`, what: `／${o.reclassify.total} 篇重判中`, hint: o.reclassify.reason, act: ['重新整理', () => go('today')], ic: 'refresh' });
  if (warned.length) items.push({ n: warned.length, what: `家有警告：${warned.map(([, s]) => s.name).join('、')}`, hint: warned[0][1].warnings[0], act: ['執行紀錄', () => go('runs')], bad: true });
  return items;
}

function todoList(items) {
  const list = el('ol', { class: 'todo compact' });
  if (!items.length) {
    list.append(el('li', { class: 'ok' }, el('span', { class: 'n num' }, icon('check')), el('span', { class: 'what' }, '今天沒有要處理的事', el('span', { class: 'label' }, '已檢查新增廣編、待判定作者、被擋與警告、批次與失敗率')), el('span')));
  }
  for (const it of items) {
    list.append(el('li', { class: it.bad ? 'bad' : null }, el('span', { class: 'n num' }, icon(it.bad ? 'alert' : it.ic || 'check'), String(it.n === '!' ? '' : it.n)), el('span', { class: 'what' }, it.what, it.hint && el('span', { class: 'label' }, it.hint)), el('button', { type: 'button', class: 'btn', onclick: it.act[1] }, it.act[0])));
  }
  return list;
}

// 與前一期比較；前一期資料不完整時明講，不顯示假的 0
function delta(k) {
  if (k.prev == null) return el('span', { class: 'delta muted' }, '前期資料不足，暫不比較');
  const d = k.value - k.prev;
  const sign = d > 0 ? '▲' : d < 0 ? '▼' : '＝';
  return el('span', { class: 'delta' }, `${sign} ${Math.abs(d)}`, el('span', { class: 'muted' }, ` / 前期 ${k.prev}`));
}

function kpi(ic, label, value, unit, sub, spark, href, hint) {
  const n = countUp(el('span', { class: 'num' }), value, { once: !animated });
  const card = el('section', { class: 'card kpi' }, el('h3', {}, el('span', { class: 'kpi-ic' }, icon(ic)), label, href ? el('span', { class: 'kpi-go', 'aria-hidden': 'true' }, '明細 ›') : null), el('p', { class: 'kpi-v' }, n, el('span', { class: 'unit' }, unit)), el('div', { class: 'kpi-foot' }, sub, spark));
  return drill(card, href, hint);
}

function card(title, aside, ...body) {
  return el('section', { class: 'card' }, el('header', { class: 'card-h' }, el('h3', {}, title), aside || null), ...body);
}

function mediaTile(s) {
  const st = s.blocked ? el('span', { class: 'tag bad' }, '被擋') : !s.ran ? el('span', { class: 'tag editorial' }, '今天未執行') : s.errors || s.warnings.length ? el('span', { class: 'tag warn' }, '有警告') : el('span', { class: 'tag good' }, '正常');
  return el(
    'li',
    {},
    el('span', { class: 'm-name' }, s.name),
    st,
    el('span', { class: 'm-num' }, el('b', { class: 'num' }, String(s.kept)), el('span', { class: 'label' }, `收錄／新網址 ${s.fresh ?? '—'}／清單 ${s.listed ?? '—'}`)),
    s.warnings[0] ? el('span', { class: 'label m-warn' }, s.warnings[0]) : null
  );
}

export default async function today({ go, refreshNav, store }) {
  const [o, d] = await Promise.all([api('/api/overview'), api(`/api/dashboard?${periodQuery(RANGES)}`)]);
  store.counts.authors = o.pendingAuthors;
  refreshNav();
  const names = d.names;
  const ids = d.sources.map((x) => x.id);
  const r = d.range;
  const items = todoItems(o, go);

  const seg = el(
    'div',
    { class: 'seg', role: 'group', 'aria-label': '期間' },
    ...RANGES.map((n) =>
      el(
        'button',
        {
          type: 'button',
          'aria-pressed': String(String(n) === period().key),
          // 與頂欄期間同步：改這裡等於改全站期間
          onclick: () => setPeriod({ key: String(n) }),
        },
        `近 ${n} 天`
      )
    )
  );

  // 資料天數少時明講：趨勢與比較會隨資料累積才完整
  const covDays = r.coverageStart ? Math.round((Date.parse(r.to) - Date.parse(r.coverageStart)) / 86400e3) + 1 : 0;
  const note =
    r.coverageStart && r.coverageStart > r.from
      ? el('p', { class: 'notice' }, `系統自 ${r.coverageStart.replace(/-/g, '/')} 開始收錄，目前累積 ${covDays} 天。之前的日期只有各站清單上還留著的舊文，數量偏低；與前期的比較要等資料滿 ${r.days * 2} 天才會出現。`)
      : null;

  // 收錄滿 14 天才畫迷你趨勢線，之前改寫累積天數
  const spk = covDays >= 14 ? d.timeline.filter((t) => !t.partial).map((t) => t.total) : [];
  const k = d.kpi;
  // 點數字下鑽：帶同一段期間到搜尋頁
  const per = { from: r.from, to: r.to };
  const pct = Math.round((k.unidentified.share || 0) * 100);
  const kpis = el(
    'div',
    { class: 'kpis' },
    kpi('megaphone', '確定廣編', k.sponsored.value, '篇', delta(k.sponsored), spk.length ? sparkline(spk) : covDays ? el('span', { class: 'label' }, `已累積 ${covDays} 天`) : null, searchHref({ verdict: 'sponsored', ...per }), `確定廣編 ${k.sponsored.value} 篇，看是哪些媒體與文章`),
    kpi('user', '高層專訪', k.exec.value, '篇', delta(k.exec), null, searchHref({ verdict: 'exec', ...per }), `高層專訪 ${k.exec.value} 篇，看是哪些媒體與文章`),
    kpi('building', '廣告主', k.advertisers.value, '家', el('span', { class: 'delta' }, `客戶 ${k.advertisers.clients}・名單外 ${k.advertisers.outside}${k.advertisers.newcomers == null ? '' : `・本期新進 ${k.advertisers.newcomers}`}`, el('br'), el('span', { class: pct >= 30 ? 'warn' : 'muted' }, `另有 ${pct}% 的文章未辨識廣告主`)), null, '#clients/advertisers', `廣告主 ${k.advertisers.value} 家，看廣告主帳本`),
    kpi('calendar', '進行中檔期', k.activeCampaigns.value, '檔', el('span', { class: 'delta muted' }, '近 14 天仍有新文的廣告主'), null, '#clients/advertisers', `進行中檔期 ${k.activeCampaigns.value} 檔，看廣告主帳本`)
  );
  animated = true;

  const tl = d.timeline;
  const unitWord = r.bucket === 'week' ? '每週' : '每日';
  const trendTable = el(
    'details',
    { class: 'viz-table' },
    el('summary', {}, '看數字表'),
    table(
      ['日期', ...ids.map((s) => names[s]), '合計'],
      tl.filter((t) => t.total > 0).map((t) => el('tr', {}, td('日期', t.key, 'nowrap'), ...ids.map((s) => td(names[s], el('span', { class: 'num' }, String(t.bySource[s] || 0)))), td('合計', el('span', { class: 'num' }, String(t.total))))),
      'compact'
    )
  );
  const trend = card(
    `各家${unitWord}確定廣編`,
    el('span', { class: 'label' }, '格內數字＝篇數，顏色越深越多；點格子看文章'),
    tl.some((t) => t.total > 0) ? heatmap(tl, ids, names, { bucket: r.bucket, link: (sid, t) => searchHref({ verdict: 'sponsored', source: sid || undefined, from: t ? t.key : r.from, to: t ? t.end || t.key : r.to }) }) : el('div', { class: 'empty' }, el('strong', {}, '這段期間沒有確定廣編'), '換長一點的期間看看'),
    trendTable
  );

  const scanMsg = el('span', { class: 'inline-msg', role: 'status' });
  const scanBtn = el('button', { type: 'button', class: 'btn primary' }, icon('refresh'), '立即掃描');
  scanBtn.addEventListener('click', async () => {
    scanBtn.disabled = true;
    try {
      const res = await api('/api/scan', {});
      scanMsg.className = 'inline-msg ok';
      scanMsg.textContent = `已排入：${res.queued.length} 家，約 10 分鐘後重新整理`;
    } catch (e) {
      scanMsg.className = 'inline-msg error';
      scanMsg.textContent = `無法掃描：${e.message}`;
      scanBtn.disabled = false;
    }
  });

  const todo = card(`今天要處理 ${items.length} 件`, null, todoList(items));

  const advCard = card(
    '廣告主 × 媒體',
    el('span', { class: 'viz-legend-wrap' }, legend([
      ['var(--c-accent)', '客戶名單內'],
      ['var(--c-line-strong)', '名單外'],
    ]), el('button', { type: 'button', class: 'btn', onclick: () => go('advertisers') }, `全部 ${d.advertiserCount} 家`)),
    d.advertisers.length ? dotMatrix(d.advertisers, ids, names, { link: (a, sid) => searchHref({ verdict: ['sponsored', 'exec'], advertiser: a.name, source: sid || undefined, ...per }) }) : el('p', { class: 'label' }, '這段期間還沒有辨識出廣告主'),
    el('p', { class: 'label' }, `點越大篇數越多；依期間篇數排序，列出前 ${d.advertisers.length} 家。`)
  );

  const camp = d.campaigns || { items: [], total: 0 };
  const ganttCard = card(
    '檔期時間軸',
    el('span', { class: 'label' }, `期間內 ${camp.total} 檔${camp.total > camp.items.length ? `，列出 ${camp.items.length} 檔` : ''}；同一廣告主相隔 21 天內算同一檔`),
    camp.items.length ? gantt(camp.items, r, names, { link: (c) => searchHref({ verdict: ['sponsored', 'exec'], advertiser: c.advertiser, from: c.start, to: c.end }) }) : el('p', { class: 'label' }, '這段期間還沒有可推估的檔期（需辨識出廣告主）'),
    el('p', { class: 'label' }, '橘色為客戶、灰色為名單外；右端開口表示仍在進行。左端截斷表示檔期在期間前就開始。')
  );

  const indCard = card(
    '產業分布',
    null,
    d.industries.length ? barList(d.industries.slice(0, 10).map((x) => ({ label: x.name, value: x.articles, color: x.name === '未分類' ? 'var(--c-line-strong)' : 'var(--c-ink)', href: x.name === '未分類' ? null : searchHref({ verdict: 'sponsored', industry: x.name, ...per }) }))) : el('p', { class: 'label' }, '這段期間沒有資料')
  );

  const status = card(
    '五家今日狀態',
    el('div', { class: 'card-tools' }, scanMsg, scanBtn),
    el('ul', { class: 'media-tiles' }, ...Object.values(o.sources).map(mediaTile)),
    el('p', { class: 'label' }, `Browser Run 今日用量 ${o.browser.used} ／ ${o.browser.budget} 秒。每日 09:00 自動掃描，12:00 推送日報。`)
  );

  const fresh = o.fresh.sponsored.slice(0, 10).map((h) => el('tr', {}, td('媒體', o.sources[h.source]?.name || h.source, 'nowrap'), td('標題', el('a', { href: safeUrl(h.url), target: '_blank', rel: 'noopener noreferrer' }, h.title), 'title'), td('客戶', (h.clients || []).join('、') || '—')));

  return el(
    'div',
    { class: 'dash' },
    el('div', { class: 'dash-head' }, el('h2', {}, '總覽'), el('span', { class: 'label' }, `${r.from.replace(/-/g, '/')}–${r.to.replace(/-/g, '/')}，依刊出日`), el('span', { class: 'spacer' }), seg),
    kpis,
    todo,
    // 主圖表一定顯示；其餘預設收起，需要時展開
    note,
    el('div', { class: 'grid' }, el('div', { class: 'span-8' }, trend), el('div', { class: 'span-4' }, indCard)),
    fold('dash-charts', '廣告主 × 媒體與檔期時間軸', advCard, ganttCard),
    fresh.length ? fold('dash-fresh', `今日新增的確定廣編 ${fresh.length} 篇`, card('今日新增的確定廣編', null, table(['媒體', '標題', '客戶'], fresh))) : null,
    fold('dash-status', '五家抓取狀態', status)
  );
}
