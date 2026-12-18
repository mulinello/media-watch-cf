// 今日：上方是「我的客戶動態」（負責客戶的競媒廣編、提案到期），下方是競媒總覽儀表板。
// 客戶指派與提案的端點由多人使用版提供，產業新聞由產業雷達提供，還沒上線時略過該區。
import { el, td, table, fmtDate, safeUrl } from '../dom.js';
import { api, ApiError } from '../api.js';
import today from './today.js';
import { STATUS, OPEN_STATUS, openProposal } from '../ui.js';

const DUE_DAYS = 14;

async function optional(path) {
  try {
    return await api(path);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null; // 端點尚未上線
    throw e;
  }
}

function myClients(asg, go) {
  const mine = asg.scope === 'mine';
  const rows = [...asg.clients].filter((c) => c.lastAd || c.openProposals).sort((a, b) => String(b.lastAd || '').localeCompare(String(a.lastAd || '')) || b.ads90 - a.ads90).slice(0, 8);
  const title = mine ? `我負責的客戶 ${asg.clients.length} 家` : '客戶近期動態';
  const body = rows.length
    ? table(
        ['客戶', '近 90 天競媒廣編', '最近一篇', '進行中提案'],
        rows.map((c) =>
          el(
            'tr',
            {},
            td('客戶', el('a', { href: `#clients/${encodeURIComponent(c.name)}` }, c.name), 'title'),
            td('近 90 天競媒廣編', el('span', { class: 'num' }, String(c.ads90 || 0))),
            td('最近一篇', el('span', { class: 'num' }, c.lastAd ? fmtDate(c.lastAd) : '—'), 'nowrap'),
            td('進行中提案', el('span', { class: 'num' }, String(c.openProposals || 0)))
          )
        ),
        'compact'
      )
    : el('p', { class: 'label' }, mine && !asg.clients.length ? '還沒有指派給你的客戶，請主管在「管理／客戶 × 業務」指派。' : '負責客戶近 90 天沒有競媒廣編，也沒有進行中的提案。');
  return el('section', { class: 'card' }, el('div', { class: 'card-h' }, el('h3', {}, title), el('button', { type: 'button', class: 'btn', onclick: () => go('clients') }, '全部客戶')), body);
}

function dueSoon(list, go) {
  const now = Date.now();
  const rows = list
    .filter((p) => OPEN_STATUS.includes(p.status) && p.due && Date.parse(p.due) - now <= DUE_DAYS * 86400e3)
    .sort((a, b) => a.due.localeCompare(b.due))
    .slice(0, 8);
  const body = rows.length
    ? el(
        'ul',
        { class: 'todo compact' },
        ...rows.map((p) => {
          const late = Date.parse(p.due) < now - 86400e3;
          return el(
            'li',
            { class: late ? 'bad' : null },
            el('span', { class: 'n num' }, p.due.slice(5).replace('-', '/')),
            el('span', { class: 'what' }, p.title, el('span', { class: 'label' }, [p.client, STATUS[p.status], late ? '已過預計日期' : '', p.next_step ? `下一步：${p.next_step}` : ''].filter(Boolean).join(' · '))),
            el('button', { type: 'button', class: 'btn', onclick: () => openProposal(p, () => go('today')) }, '更新')
          );
        })
      )
    : el('p', { class: 'label' }, `未來 ${DUE_DAYS} 天沒有到期的提案。`);
  return el('section', { class: 'card' }, el('div', { class: 'card-h' }, el('h3', {}, `${DUE_DAYS} 天內到期的提案`), el('button', { type: 'button', class: 'btn', onclick: () => go('proposals') }, '全部提案')), body);
}

// 負責客戶近 7 天的產業新聞（產業雷達提供；只列雷達重點客戶名單上的客戶）
function clientNews(r, mine, go) {
  const body = r.items.length
    ? el(
        'ul',
        { class: 'plain news' },
        ...r.items.map((x) =>
          el(
            'li',
            {},
            el('span', { class: 'label num' }, fmtDate(x.date)),
            ' ',
            el('a', { href: safeUrl(x.url), target: '_blank', rel: 'noopener noreferrer' }, x.title),
            el('span', { class: 'label' }, ` ${[...(x.clients || []), x.source_name].filter(Boolean).join(' · ')}`)
          )
        )
      )
    : el('p', { class: 'label' }, '近 7 天沒有相關的產業新聞。');
  return el('section', { class: 'card' }, el('div', { class: 'card-h' }, el('h3', {}, mine ? '我負責客戶的產業新聞' : '客戶產業新聞'), el('span', { class: 'label' }, '近 7 天'), el('button', { type: 'button', class: 'btn', onclick: () => go('market/industry') }, '產業雷達')), body);
}

export default async function home(ctx) {
  const [asg, props, dash] = await Promise.all([optional('/api/assignments'), optional('/api/proposals'), today(ctx)]);
  const names = asg ? asg.clients.slice(0, 50).map((c) => c.name) : [];
  const news = names.length ? await optional(`/api/radar/items?clients=${encodeURIComponent(names.join(','))}&days=7&limit=5`).catch((e) => (console.warn('產業新聞取不到', e), null)) : null;
  const blocks = [asg ? myClients(asg, ctx.go) : null, props ? dueSoon(props, ctx.go) : null].filter(Boolean);
  if (!blocks.length) return dash;
  return el(
    'div',
    {},
    el('div', { class: 'grid home-top' }, ...blocks.map((b) => el('div', { class: blocks.length === 2 ? 'span-6' : 'span-12' }, b))),
    news?.items?.length ? el('div', { class: 'grid home-top' }, el('div', { class: 'span-12' }, clientNews(news, asg.scope === 'mine', ctx.go))) : null,
    dash
  );
}
