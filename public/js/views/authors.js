// 作者名冊：歸類待判定作者，歸類後伺服器立即重判他的文章
import { el, td, table, empty } from '../dom.js';
import { api } from '../api.js';

export default async function authors({ refreshNav, store }) {
  const data = await api('/api/data');
  const { sources } = data;
  let left = data.pendingAuthors.length;
  const head = el('h2', {}, `待判定作者 ${left} 位`);
  const sync = () => {
    head.textContent = `待判定作者 ${left} 位`;
    store.counts.authors = left;
    refreshNav();
  };
  if (!left) return el('div', {}, head, empty('沒有待判定的作者', '新的作者會在每日掃描後出現。近 30 天出現 3 篇以上且從未命中廣編訊號的作者，每天中午會自動歸為記者。'));

  const rows = data.pendingAuthors.map((p) => {
    const msg = el('span', { class: 'inline-msg', role: 'status' });
    const act = (status) => async (e) => {
      const btns = e.target.closest('td').querySelectorAll('button');
      btns.forEach((b) => (b.disabled = true));
      try {
        const r = await api('/api/author', { name: p.name, status });
        tr.replaceChildren(td('作者', p.name), td('結果', el('span', { class: 'inline-msg ok' }, `已歸為${status === 'journalist' ? '記者' : '廣編'}，重判 ${r.reclassified} 篇`)));
        left -= 1;
        sync();
      } catch (err) {
        console.error('歸類失敗', err);
        msg.className = 'inline-msg error';
        msg.textContent = `歸類失敗：${err.message}`;
        btns.forEach((b) => (b.disabled = false));
      }
    };
    const tr = el(
      'tr',
      {},
      td('作者', el('strong', {}, p.name)),
      td('媒體', sources[p.source] || p.source, 'nowrap'),
      td('篇數', el('span', { class: 'num' }, `${p.n} 篇`), 'nowrap'),
      td('範例標題', p.sample || '', 'muted'),
      td(
        null,
        [
          el('button', { type: 'button', class: 'btn', onclick: act('journalist'), 'aria-label': `${p.name} 是記者` }, '是記者'),
          ' ',
          el('button', { type: 'button', class: 'btn', onclick: act('sponsored'), 'aria-label': `${p.name} 是廣編` }, '是廣編'),
          ' ',
          msg,
        ],
        'actions'
      )
    );
    return tr;
  });
  return el('div', {}, head, el('p', { class: 'lead' }, '點選後會立刻重判這位作者近 30 天的文章，並寫入名冊，下次掃描自動套用。'), table(['作者', '媒體', '篇數', '範例標題', '歸類'], rows));
}
