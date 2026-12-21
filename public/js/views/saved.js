// 已收藏：永久保留，可匯出當提案佐證
import { el, td, table, tag, safeUrl, fmtDate, icon, empty } from '../dom.js';
import { api } from '../api.js';

export default async function saved() {
  const rows = await api('/api/saved');
  const head = el('h2', {}, `已收藏 ${rows.length} 篇`);
  if (!rows.length) return el('div', {}, head, empty('還沒有收藏', '在「搜尋」或「市場／最新廣編」按星號收藏，收藏的文章不受 30 天視窗清除。'));
  const exp = (fmt, text) => el('a', { class: 'btn', href: `/api/export?format=${fmt}`, download: `競媒廣編收藏.${fmt === 'csv' ? 'csv' : 'md'}` }, icon('download'), text);
  return el(
    'div',
    {},
    head,
    el('div', { class: 'filters' }, exp('csv', '匯出 CSV'), exp('md', '匯出 Markdown')),
    table(
      ['判定', '標題', '作者', '發布', '收藏於'],
      rows.map((h) =>
        el(
          'tr',
          {},
          td('判定', tag(h.verdict), 'nowrap'),
          td('標題', el('a', { href: safeUrl(h.url), target: '_blank', rel: 'noopener noreferrer' }, h.title), 'title'),
          td('作者', h.author && h.authorUrl && safeUrl(h.authorUrl) !== '#' ? el('a', { href: safeUrl(h.authorUrl), target: '_blank', rel: 'noopener noreferrer', title: '開啟媒體上的作者頁' }, h.author) : h.author || '—'),
          td('發布', el('span', { class: 'num' }, fmtDate(h.date)), 'nowrap'),
          td('收藏於', el('span', { class: 'num' }, fmtDate(h.savedAt)), 'nowrap')
        )
      )
    )
  );
}
