// 每日摘要通知：Slack（Incoming Webhook）與 Email（Resend API）。
// 金鑰、webhook 網址、收件人都放 Worker Secret，不寫進 repo；沒設定的管道自動略過。
//   SLACK_WEBHOOK_URL   Slack Incoming Webhook 網址（https://hooks.slack.com/services/...）
//   RESEND_API_KEY      Resend API 金鑰（只需 Sending access）
//   NOTIFY_EMAIL_TO     收件人，多人用逗號分隔（最多 10 位）
// 寄件人、儀表板網址在 config/settings.json 的 notify（D1 state.settings 可覆寫）。

const LABEL = { sponsored: '確定廣編', exec: '高層專訪' };
const MAX = { sponsored: 15, radar: 8, issues: 8 };

const http = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Slack mrkdwn 只需跳脫 & < >；連結文字裡的 | 會截斷，換成全形
const slackText = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const slackLink = (url, text) => (http(url) ? `<${http(url).replace(/[<>|]/g, encodeURIComponent)}|${slackText(text).replace(/\|/g, '｜')}>` : slackText(text));

/**
 * 組出摘要內容。純函式，方便測試。
 * fresh：今天新出現的文章（含 verdict、source、title、url、clients）；advertisers：文章 id → 廣告主
 * radar：重點客戶的產業新聞（client 篩過）；issues：健康警示
 */
export function buildDigest({ day, fresh = [], advertisers = {}, radar = [], issues = [], settings }) {
  const name = (s) => settings.sources?.[s]?.name || s;
  const sponsored = fresh.filter((h) => h.verdict === 'sponsored');
  const exec = fresh.filter((h) => h.verdict === 'exec');
  const suspect = fresh.filter((h) => h.verdict === 'suspect').length;
  const items = [...sponsored, ...exec].slice(0, MAX.sponsored).map((h) => ({
    label: LABEL[h.verdict],
    media: name(h.source),
    title: h.title || '(無標題)',
    url: http(h.url),
    advertiser: advertisers[h.id] || '',
    clients: h.clients || [],
  }));
  const news = radar.slice(0, MAX.radar).map((r) => ({
    clients: r.clients || [],
    title: r.title || '(無標題)',
    source: r.source_name || '',
    importance: r.importance || '',
    url: http(r.url),
  }));
  const counts = { sponsored: sponsored.length, exec: exec.length, suspect, radar: radar.length, issues: issues.length };
  const hasContent = items.length > 0 || news.length > 0 || issues.length > 0;
  const headline = `確定廣編 ${counts.sponsored} 篇、高層專訪 ${counts.exec} 篇、疑似 ${counts.suspect} 篇；重點客戶新聞 ${counts.radar} 則${issues.length ? `；系統警示 ${issues.length} 項` : ''}`;
  return {
    day,
    subject: `競媒廣編雷達 ${day}｜確定廣編 ${counts.sponsored} 篇${issues.length ? `，警示 ${issues.length} 項` : ''}`,
    headline,
    counts,
    items,
    news,
    issues: issues.slice(0, MAX.issues),
    more: { items: sponsored.length + exec.length - items.length, news: radar.length - news.length, issues: issues.length - Math.min(issues.length, MAX.issues) },
    dashboard: http(settings.notify?.dashboardUrl),
    hasContent,
  };
}

const itemLine = (i) => [i.media, i.advertiser && `廣告主 ${i.advertiser}`, i.clients.length && `客戶 ${i.clients.join('、')}`].filter(Boolean).join('｜');

export function slackPayload(d) {
  const lines = [`*競媒廣編雷達 ${d.day}*`, d.headline];
  if (d.items.length) {
    lines.push('', '*今日新廣編*');
    for (const i of d.items) lines.push(`• 【${i.label}】${slackLink(i.url, i.title)}\n    ${slackText(itemLine(i))}`);
    if (d.more.items > 0) lines.push(`另有 ${d.more.items} 篇，請見儀表板`);
  }
  if (d.news.length) {
    lines.push('', '*重點客戶動態*');
    for (const n of d.news) lines.push(`• ${slackText(n.clients.join('、'))}：${slackLink(n.url, n.title)}${n.source ? `（${slackText(n.source)}）` : ''}`);
    if (d.more.news > 0) lines.push(`另有 ${d.more.news} 則`);
  }
  if (d.issues.length) {
    lines.push('', '*系統警示*');
    for (const x of d.issues) lines.push(`• ${slackText(x)}`);
  }
  if (d.dashboard) lines.push('', slackLink(d.dashboard, '開啟儀表板'));
  const text = lines.join('\n').slice(0, 39000);
  return { text, unfurl_links: false, unfurl_media: false };
}

export function emailBody(d) {
  const a = (url, text) => (url ? `<a href="${esc(url)}" style="color:#c2410c;text-decoration:none">${esc(text)}</a>` : esc(text));
  const h2 = (t) => `<h2 style="font-size:15px;margin:24px 0 8px;color:#111">${esc(t)}</h2>`;
  const li = (inner) => `<li style="margin:0 0 10px;line-height:1.6">${inner}</li>`;
  const muted = (t) => `<div style="color:#666;font-size:13px">${esc(t)}</div>`;
  const parts = [
    `<div style="font-family:-apple-system,'PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif;max-width:640px;margin:0 auto;padding:16px;color:#222;font-size:14px">`,
    `<h1 style="font-size:18px;margin:0 0 6px">競媒廣編雷達 ${esc(d.day)}</h1>`,
    `<p style="margin:0;color:#444">${esc(d.headline)}</p>`,
  ];
  const text = [`競媒廣編雷達 ${d.day}`, d.headline];
  if (d.items.length) {
    parts.push(h2('今日新廣編'), '<ul style="padding-left:18px;margin:0">');
    text.push('', '今日新廣編');
    for (const i of d.items) {
      parts.push(li(`【${esc(i.label)}】${a(i.url, i.title)}${muted(itemLine(i))}`));
      text.push(`・【${i.label}】${i.title}｜${itemLine(i)}`, `  ${i.url}`);
    }
    parts.push('</ul>');
    if (d.more.items > 0) (parts.push(muted(`另有 ${d.more.items} 篇，請見儀表板`)), text.push(`另有 ${d.more.items} 篇，請見儀表板`));
  }
  if (d.news.length) {
    parts.push(h2('重點客戶動態'), '<ul style="padding-left:18px;margin:0">');
    text.push('', '重點客戶動態');
    for (const n of d.news) {
      parts.push(li(`${esc(n.clients.join('、'))}：${a(n.url, n.title)}${n.source ? muted(n.source) : ''}`));
      text.push(`・${n.clients.join('、')}：${n.title}${n.source ? `（${n.source}）` : ''}`, `  ${n.url}`);
    }
    parts.push('</ul>');
    if (d.more.news > 0) (parts.push(muted(`另有 ${d.more.news} 則`)), text.push(`另有 ${d.more.news} 則`));
  }
  if (d.issues.length) {
    parts.push(h2('系統警示'), '<ul style="padding-left:18px;margin:0">');
    text.push('', '系統警示');
    for (const x of d.issues) (parts.push(li(esc(x))), text.push(`・${x}`));
    parts.push('</ul>');
  }
  if (d.dashboard) {
    parts.push(`<p style="margin:24px 0 0">${a(d.dashboard, '開啟儀表板')}</p>`);
    text.push('', `儀表板：${d.dashboard}`);
  }
  parts.push(`<p style="margin:24px 0 0;color:#999;font-size:12px">這封信由競媒廣編雷達每日自動寄出。</p></div>`);
  return { html: parts.join(''), text: text.join('\n') };
}

/** 收件人：逗號或分號分隔，只留看起來像 email 的，最多 10 位 */
export function recipients(raw) {
  return [...new Set(String(raw || '').split(/[,;\s]+/).map((s) => s.trim()).filter((s) => /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(s)))].slice(0, 10);
}

export const SLACK_HOOK = /^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\//;

export async function sendSlack(env, d, f = fetch) {
  const hook = String(env.SLACK_WEBHOOK_URL || '').trim();
  if (!hook) return 'skipped';
  if (!SLACK_HOOK.test(hook)) return 'invalid webhook';
  const r = await f(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(slackPayload(d)) });
  return r.ok ? 'sent' : `failed ${r.status}`;
}

export async function sendEmail(env, d, settings, f = fetch) {
  const to = recipients(env.NOTIFY_EMAIL_TO);
  if (!env.RESEND_API_KEY || !to.length) return 'skipped';
  const from = settings.notify?.email?.from;
  if (!from) return 'no sender';
  const { html, text } = emailBody(d);
  const r = await f('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': `digest-${d.day}-${d.test ? Date.now() : 'daily'}` },
    body: JSON.stringify({ from, to, subject: d.subject, html, text }),
  });
  return r.ok ? 'sent' : `failed ${r.status}`;
}

/** 兩個管道各自送，一邊失敗不影響另一邊 */
export async function sendDigest(env, d, settings, f = fetch) {
  const safe = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      return `error ${String(e?.message || e).slice(0, 80)}`;
    }
  };
  const out = {};
  out.slack = settings.notify?.slack === false ? 'off' : await safe(() => sendSlack(env, d, f));
  out.email = settings.notify?.email?.enabled === false ? 'off' : await safe(() => sendEmail(env, d, settings, f));
  return out;
}
