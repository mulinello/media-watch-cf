// 產業雷達（市場 › 產業雷達）：官方與新聞來源每日蒐集的產業情報，依產業、期間、客戶、重要性、關鍵字篩選。
// 每則展開看已知事實、來源證據、分析推論、提案切角、拜訪可問。外框（頁首、子頁籤）由 main.js 畫，這裡從篩選列開始。
// 篩選條件寫在網址 #market/industry/<查詢字串>，可直接分享給同事。
import { el, td, table, safeUrl, fmtDate, empty, icon } from '../dom.js';
import { api } from '../api.js';
import { barList, sparkline, countUp, reducedMotion } from '../charts.js';
import { period, periodQuery, setPeriod } from '../period.js';

// 動態：Web Animations API，不需另寫 CSS；使用者關閉動態效果時略過
const motion = (node, frames, o) => (reducedMotion() || !node.animate ? null : node.animate(frames, { duration: 220, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'backwards', ...o }));
// 拖放：情報列可拖到其他頁面的放置區（例如提案），資料格式 application/x-radar-item（JSON）
export const RADAR_DRAG_TYPE = 'application/x-radar-item';

// 類型圖示：與 dom.js icon() 同規格（16×16、1.5 線寬、currentColor），只在這一頁用
const NS = 'http://www.w3.org/2000/svg';
const TYPE_PATHS = {
  官方消息: 'M2 14h12M3 6h10M8 2L2.5 5h11zM4 6v6M8 6v6M12 6v6',
  新聞: 'M2.5 3h9v10h-9zM11.5 6h2v6a1 1 0 0 1-2 0M4.5 5.5h5M4.5 8h5M4.5 10.5h3',
  活動: 'M2.5 3.5h11v10h-11zM2.5 6.5h11M5 2v3M11 2v3',
  Campaign: 'M2.5 6.5h3l6-3v9l-6-3h-3zM5 9.5l1 4',
};
function typeIcon(type) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'i');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', type);
  const t = document.createElementNS(NS, 'title');
  t.textContent = type;
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', TYPE_PATHS[type] || TYPE_PATHS['官方消息']);
  for (const [k, v] of Object.entries({ fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) p.setAttribute(k, v);
  svg.append(t, p);
  return svg;
}
const card = (title, aside, ...body) => el('section', { class: 'card' }, el('header', { class: 'card-h' }, el('h3', {}, title), aside || null), ...body);
function kpi(label, value, unit, foot) {
  return el('section', { class: 'card kpi' }, el('h3', {}, label), el('p', { class: 'kpi-v' }, countUp(el('span', { class: 'num' }), value), el('span', { class: 'unit' }, unit)), el('div', { class: 'kpi-foot' }, foot));
}

const PAGE = 100;
const DAYS = [7, 30, 90];

export default async function radar(ctx = {}) {
  // 拖放：有共用的 drag.js（Pointer Events，滑鼠與手指長按都能拖到「加入提案」）就用它，沒有就退回 HTML5 拖放
  const [meta, dragMod] = await Promise.all([api('/api/radar/meta'), import('../drag.js').catch(() => null)]);
  const init = new URLSearchParams(ctx.param || '');
  const f = {
    industry: init.get('industry') || '',
    client: init.get('client') || '',
    importance: init.get('importance') || '',
    type: init.get('type') || '',
    q: init.get('q') || '',
  };

  const opt = (v, t, cur) => el('option', { value: v, selected: cur === v ? true : null }, t);
  // 產業：括號內為近 7 天則數
  const fInd = el('select', { 'aria-label': '產業' }, opt('', '全部產業', f.industry), ...meta.industries.map((x) => opt(x.name, `${x.name}（近 7 天 ${x.week}）`, f.industry)));
  fInd.addEventListener('input', () => ((f.industry = fInd.value), load()));

  const dayBtns = DAYS.map((d) => {
    // 期間與頂欄同步：改這裡等於改全站期間，頁面會依新期間重畫
    const b = el('button', { type: 'button', 'aria-pressed': String(String(d) === period().key) }, `近 ${d} 天`);
    b.addEventListener('click', () => setPeriod({ key: String(d) }));
    return b;
  });
  const dayBar = el('div', { class: 'seg', role: 'group', 'aria-label': '期間' }, ...dayBtns);

  const fClient = el('select', { 'aria-label': '客戶' }, opt('', '全部客戶', f.client), opt('__any', '只看重點客戶相關', f.client), ...meta.clients.map((c) => opt(c.name, c.name, f.client)));
  const fImp = el('select', { 'aria-label': '重要性' }, opt('', '全部重要性', f.importance), opt('高', '重要性高', f.importance), opt('一般', '重要性一般', f.importance));
  const fType = el('select', { 'aria-label': '類型' }, opt('', '全部類型', f.type), ...['官方消息', '新聞', '活動', 'Campaign'].map((t) => opt(t, t, f.type)));
  const fQ = el('input', { type: 'search', placeholder: '搜尋議題、客戶、關鍵字', 'aria-label': '搜尋', value: f.q });
  const count = el('span', { class: 'label', role: 'status' });
  const holder = el('div');
  let seq = 0; // 快速切換篩選時，只採用最後一次請求的結果
  let loading = false;
  let dataQs = ''; // 目前畫面資料對應的查詢；「再顯示」只在同一查詢下接續
  let timer = null;

  fClient.addEventListener('input', () => ((f.client = fClient.value), load()));
  fImp.addEventListener('input', () => ((f.importance = fImp.value), load()));
  fType.addEventListener('input', () => ((f.type = fType.value), load()));
  fQ.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => ((f.q = fQ.value.trim()), load()), 300);
  });

  const section = (label, text) => (text ? [el('dt', { class: 'label' }, label), el('dd', {}, text)] : []);
  const detail = (it) =>
    el(
      'dl',
      {},
      ...section('Topic', it.topic),
      ...section('已知事實／摘要', it.facts),
      ...section('來源證據', it.evidence),
      ...section('分析推論', it.inference),
      ...section('提案切角', it.angle),
      ...(it.questions?.length ? [el('dt', { class: 'label' }, '拜訪可問'), el('dd', {}, el('ul', { class: 'plain' }, ...it.questions.map((q) => el('li', {}, q))))] : []),
      ...section('活動／重要日期', it.event_date),
      ...section('類型與判定', [it.type, it.verdict, it.source_name].filter(Boolean).join('｜')),
      it.fetch_status && it.fetch_status !== 'ok' ? el('dd', { class: 'label' }, '沒讀到原文頁，只有列表標題，請點標題查看原文。') : null,
      it.ai_status === 'done'
        ? el('dd', { class: 'label' }, 'AI 摘要：由模型依原文整理，數字與引述請以原文為準。')
        : el('dd', { class: 'label' }, it.ai_status === 'failed' ? '自動摘要失敗，以上為原文前段。' : '尚未做自動摘要，以上為原文前段。')
    );

  const toggle = (it, btn, row) => {
    const next = row.nextElementSibling;
    if (next?.classList.contains('detail')) {
      btn.setAttribute('aria-expanded', 'false');
      const a = motion(next, [{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: 'forwards' });
      if (a) a.onfinish = () => next.remove();
      else next.remove();
      return;
    }
    btn.setAttribute('aria-expanded', 'true');
    const box = detail(it);
    row.after(el('tr', { class: 'detail' }, el('td', { colspan: '4' }, box)));
    motion(box, [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }]);
  };

  let data = { items: [], total: 0 };
  const draw = () => {
    count.textContent = `${period().label} · ${data.total} 則`;
    if (!data.items.length) {
      holder.replaceChildren(empty('沒有符合條件的情報', meta.lastRun ? '放寬產業、期間或清除搜尋字。' : '產業雷達還沒有執行過。每日 08:30 自動蒐集，或按「立即蒐集」。'));
      return;
    }
    const rows = data.items.map((it) => {
      const more = el('button', { type: 'button', class: 'btn', 'aria-expanded': 'false', 'aria-label': `展開：${it.title}` }, '摘要');
      const tr = el(
        'tr',
        {},
        td('日期', el('span', { class: 'num' }, fmtDate(it.date || it.first_seen)), 'nowrap'),
        td(
          '情報',
          [
            typeIcon(it.type),
            ' ',
            it.importance === '高' ? el('span', { class: 'tag exec', title: '重要性高' }, '高') : null,
            it.importance === '高' ? ' ' : null,
            el('a', { href: safeUrl(it.url), target: '_blank', rel: 'noopener noreferrer' }, it.title),
            el('span', { class: 'why' }, [it.source_name, (it.clients || []).filter((c) => c !== it.source_name).join('、')].filter(Boolean).join('｜')),
          ],
          'title'
        ),
        td('產業', it.industry || '—', 'nowrap'),
        td(null, more, 'actions')
      );
      more.addEventListener('click', () => toggle(it, more, tr));
      // 手指操作：點整列任一處（連結以外）就展開，不必瞄準小按鈕
      tr.addEventListener('click', (e) => {
        if (e.target.closest('a, button')) return;
        toggle(it, more, tr);
      });
      tr.style.cursor = 'pointer';
      // 拖放：把情報拖到「加入提案」，帶入標題、客戶、產業、切角與來源
      const proposal = () => ({ title: it.topic || it.title, client: it.clients?.[0] || '', industry: it.industry || '', angle: it.angle || '', sources: [{ title: it.title, url: it.url }] });
      if (dragMod?.draggable) dragMod.draggable(tr, { label: it.title, payload: proposal });
      else {
        tr.draggable = true;
        tr.addEventListener('dragstart', (e) => {
          e.dataTransfer.effectAllowed = 'copy';
          e.dataTransfer.setData(RADAR_DRAG_TYPE, JSON.stringify({ id: it.id, date: it.date, ...proposal() }));
          e.dataTransfer.setData('text/uri-list', it.url);
          e.dataTransfer.setData('text/plain', `${it.title}\n${it.url}`);
        });
      }
      return tr;
    });
    const moreBtn = data.total > data.items.length ? el('button', { type: 'button', class: 'btn more', disabled: loading ? '' : null, onclick: () => load(true) }, `再顯示 ${Math.min(PAGE, data.total - data.items.length)} 則`) : null;
    holder.replaceChildren(...[table(['日期', '情報', '產業', ''], rows), moreBtn].filter(Boolean));
    // 列表依序淡入，前 12 列錯開出場
    rows.slice(0, 12).forEach((tr, i) => motion(tr, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { delay: i * 30 }));
  };

  // append：「再顯示」用 offset 接著往下讀，不受單次 300 則上限影響
  async function load(append = false) {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    // 篩選條件寫回網址，不觸發重新整理；期間由頂欄決定，不寫進網址
    if (/^#market\/industry/.test(location.hash)) history.replaceState(null, '', `#market/industry${qs.toString() ? `/${qs}` : ''}`);
    const pq = periodQuery([...DAYS, 180]);
    if (append && (loading || qs.toString() !== dataQs)) append = false; // 篩選已變，改從頭載入
    const my = ++seq;
    const offset = append ? data.items.length : 0;
    loading = true;
    holder.querySelectorAll('button.more').forEach((b) => (b.disabled = true));
    count.textContent = '載入中';
    try {
      const r = await api(`/api/radar/items?${qs}${qs.toString() ? '&' : ''}${pq}&limit=${PAGE}&offset=${offset}`);
      if (my !== seq) return;
      loading = false;
      data = append ? { ...r, items: [...data.items, ...r.items] } : r;
      dataQs = qs.toString();
      draw();
    } catch (e) {
      if (my !== seq) return;
      loading = false;
      console.error('產業雷達載入失敗', e);
      holder.replaceChildren(el('div', { class: 'notice error', role: 'alert' }, `載入失敗：${e.message}`));
    }
  }

  // 狀態列：來源數、上次執行、今日 AI 摘要用量；手動蒐集每小時一次
  const enabled = meta.sources.filter((s) => s.enabled);
  const runMsg = el('span', { class: 'inline-msg', role: 'status' });
  const runBtn = el('button', { type: 'button', class: 'btn' }, icon('refresh'), '立即蒐集');
  runBtn.addEventListener('click', async () => {
    runBtn.disabled = true;
    try {
      const r = await api('/api/radar/run', {});
      runMsg.className = 'inline-msg ok';
      runMsg.textContent = `已排入 ${r.queued.length} 個來源，約 1 至 3 分鐘後重新整理`;
    } catch (e) {
      runMsg.className = 'inline-msg error';
      runMsg.textContent = e.message;
      runBtn.disabled = false;
    }
  });
  const last = meta.lastRun?.at ? new Date(meta.lastRun.at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '尚未執行';
  const status = el(
    'p',
    { class: 'label' },
    `每日 08:30 自動蒐集 ${enabled.length} 個官方來源（${enabled.map((s) => s.name).join('、')}）。上次執行：${last}。`,
    meta.ai.enabled ? `今日自動摘要 ${meta.ai.usedToday}／${meta.ai.dailyMax} 則。` : '自動摘要未啟用，顯示原文前段。',
    meta.canRun ? [' ', runBtn, ' ', runMsg] : null
  );

  // 常用篩選（期間、產業、搜尋）放外面；客戶、重要性、類型與來源狀態預設收合
  const extra = [f.client, f.importance, f.type].filter(Boolean).length;
  const extraBox = el('details', { open: extra ? true : null }, el('summary', { class: 'label' }, '更多篩選與來源狀態'), el('div', { class: 'filters' }, fClient, fImp, fType), status);

  // 總覽：KPI＋近 7 天各產業（點一下就篩選）＋重點客戶動態
  const ov = meta.overview || { total: 0, high: 0, withClient: 0, daily: [], byClient: {}, byType: {} };
  const activeInd = meta.industries.filter((x) => x.week).length;
  const kpis = el(
    'div',
    { class: 'kpis' },
    kpi('近 7 天情報', ov.total, '則', [el('span', { class: 'delta' }, '近 14 天每日則數'), sparkline(ov.daily.map((x) => x.n))]),
    kpi('重要性高', ov.high, '則', el('span', { class: 'delta' }, '法說、營收、政策、合作或點名客戶')),
    kpi('重點客戶相關', ov.withClient, '則', el('span', { class: 'delta' }, `${Object.keys(ov.byClient).length} 家客戶有新動態`)),
    kpi('有動態的產業', activeInd, `／${meta.industries.length}`, el('span', { class: 'delta' }, '近 7 天至少一則'))
  );
  const indRows = [...meta.industries].sort((a, b) => b.week - a.week);
  const indList = barList(
    indRows.map((x) => ({ label: x.name, value: x.week, parts: [['var(--c-ink)', x.high, '重要性高'], ['var(--c-line-strong)', x.week - x.high, '一般']] })),
    { unit: '則' }
  );
  // 點產業列就套用篩選，再點一次取消
  [...indList.children].forEach((li, i) => {
    li.style.cursor = 'pointer';
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    li.setAttribute('aria-label', `只看${indRows[i].name}`);
    const pickInd = () => {
      f.industry = f.industry === indRows[i].name ? '' : indRows[i].name;
      fInd.value = f.industry;
      load();
    };
    li.addEventListener('click', pickInd);
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pickInd();
      }
    });
  });
  const topClients = Object.entries(ov.byClient).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const clientList = topClients.length
    ? barList(topClients.map(([name, n]) => ({ label: name, value: n, color: 'var(--c-accent)' })), { unit: '則' })
    : el('p', { class: 'label' }, '近 7 天沒有重點客戶的新消息');
  const typeLine = el('p', { class: 'label' }, ...Object.entries(ov.byType).flatMap(([t, n]) => [typeIcon(t), ` ${t} ${n}\u3000`]));
  const overview = el(
    'div',
    {},
    kpis,
    el(
      'div',
      { class: 'grid' },
      el('div', { class: 'span-8' }, card('近 7 天各產業', el('span', { class: 'label' }, '深色為重要性高，點產業可篩選'), indList, typeLine)),
      el('div', { class: 'span-4' }, card('重點客戶動態', el('span', { class: 'label' }, '近 7 天'), clientList))
    )
  );

  await load();
  return el('div', {}, overview, el('div', { class: 'filters' }, dayBar, fInd, fQ, count), extraBox, holder);
}
