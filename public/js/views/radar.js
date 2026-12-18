// 產業雷達（市場 › 產業雷達）：官方與新聞來源每日蒐集的產業情報，依產業、期間、客戶、重要性、關鍵字篩選。
// 每則展開看已知事實、來源證據、分析推論、提案切角、拜訪可問。外框（頁首、子頁籤）由 main.js 畫，這裡從篩選列開始。
// 篩選條件寫在網址 #market/industry/<查詢字串>，可直接分享給同事。
import { el, td, table, safeUrl, fmtDate, empty, icon } from '../dom.js';
import { api } from '../api.js';

const PAGE = 100;
const DAYS = [7, 30, 90];

export default async function radar(ctx = {}) {
  const meta = await api('/api/radar/meta');
  const init = new URLSearchParams(ctx.param || '');
  const f = {
    industry: init.get('industry') || '',
    days: DAYS.includes(Number(init.get('days'))) ? Number(init.get('days')) : 30,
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
    const b = el('button', { type: 'button', 'aria-pressed': String(f.days === d) }, `近 ${d} 天`);
    b.addEventListener('click', () => {
      f.days = d;
      for (const o of dayBar.children) o.setAttribute('aria-pressed', String(o === b));
      load();
    });
    return b;
  });
  const dayBar = el('div', { class: 'seg', role: 'group', 'aria-label': '期間' }, ...dayBtns);

  const fClient = el('select', { 'aria-label': '客戶' }, opt('', '全部客戶', f.client), opt('__any', '只看重點客戶相關', f.client), ...meta.clients.map((c) => opt(c.name, c.name, f.client)));
  const fImp = el('select', { 'aria-label': '重要性' }, opt('', '全部重要性', f.importance), opt('高', '重要性高', f.importance), opt('一般', '重要性一般', f.importance));
  const fType = el('select', { 'aria-label': '類型' }, opt('', '全部類型', f.type), ...['官方消息', '新聞', '活動', 'Campaign'].map((t) => opt(t, t, f.type)));
  const fQ = el('input', { type: 'search', placeholder: '搜尋議題、客戶、關鍵字', 'aria-label': '搜尋', value: f.q });
  const count = el('span', { class: 'label', role: 'status' });
  const holder = el('div');
  let shown = PAGE;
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
      it.ai_status === 'done' ? null : el('dd', { class: 'label' }, it.ai_status === 'failed' ? '自動摘要失敗，以上為原文前段。' : '尚未做自動摘要，以上為原文前段。')
    );

  const toggle = (it, btn, row) => {
    const next = row.nextElementSibling;
    if (next?.classList.contains('detail')) {
      next.remove();
      btn.setAttribute('aria-expanded', 'false');
      return;
    }
    btn.setAttribute('aria-expanded', 'true');
    row.after(el('tr', { class: 'detail' }, el('td', { colspan: '4' }, detail(it))));
  };

  let data = { items: [], total: 0 };
  const draw = () => {
    count.textContent = `${data.total} 則`;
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
      return tr;
    });
    const moreBtn = data.total > data.items.length ? el('button', { type: 'button', class: 'btn more', onclick: () => ((shown += PAGE), load()) }, `再顯示 ${Math.min(PAGE, data.total - data.items.length)} 則`) : null;
    holder.replaceChildren(...[table(['日期', '情報', '產業', ''], rows), moreBtn].filter(Boolean));
  };

  async function load() {
    const qs = new URLSearchParams(Object.entries({ ...f, days: String(f.days) }).filter(([, v]) => v));
    // 篩選條件寫回網址，不觸發重新整理
    if (/^#market\/industry/.test(location.hash)) history.replaceState(null, '', `#market/industry${qs.toString() ? `/${qs}` : ''}`);
    count.textContent = '載入中';
    try {
      data = await api(`/api/radar/items?${qs}&limit=${shown}`);
      draw();
    } catch (e) {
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
    ' ',
    runBtn,
    ' ',
    runMsg
  );

  await load();
  // 常用篩選（期間、產業、搜尋）放外面；客戶、重要性、類型與來源狀態預設收合
  const extra = [f.client, f.importance, f.type].filter(Boolean).length;
  const extraBox = el('details', { open: extra ? true : null }, el('summary', { class: 'label' }, '更多篩選與來源狀態'), el('div', { class: 'filters' }, fClient, fImp, fType), status);
  return el('div', {}, el('div', { class: 'filters' }, dayBar, fInd, fQ, count), extraBox, holder);
}
