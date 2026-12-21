// 作者名冊：歸類待判定作者，歸類後伺服器立即重判他的文章
import { el, td, table, empty, safeUrl } from '../dom.js';
import { searchHref } from '../drill.js';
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
      // 作者名連到媒體的作者頁（有才連），篇數連到搜尋頁列出他的全部文章，範例標題連到原文
      td('作者', p.author_url && safeUrl(p.author_url) !== '#' ? el('a', { href: safeUrl(p.author_url), target: '_blank', rel: 'noopener noreferrer', title: '開啟媒體上的作者頁' }, el('strong', {}, p.name)) : el('strong', {}, p.name)),
      td('媒體', sources[p.source] || p.source, 'nowrap'),
      td('篇數', el('a', { class: 'num', href: searchHref({ verdict: ['sponsored', 'exec', 'suspect', 'editorial'], range: '', source: p.source, author: p.name }), title: '在搜尋頁看他的全部文章' }, `${p.n} 篇`), 'nowrap'),
      td('範例標題', p.url && safeUrl(p.url) !== '#' ? el('a', { href: safeUrl(p.url), target: '_blank', rel: 'noopener noreferrer' }, p.sample || p.url) : p.sample || '', 'muted'),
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
