// 每日收尾：自動歸類常見作者、清除過期資料、產生日報並推 LINE。
// summary() 是給 AI 助理讀的精簡摘要（50 行以內），避免把整份資料讀進對話耗 token。
import { makeRuntime, reclassifyAuthor, today } from './pipeline.js';

const LABEL = { sponsored: '確定廣編', exec: '高層專訪', suspect: '疑似廣編', editorial: '一般報導' };

export async function finalize(env) {
  const rt = await makeRuntime(env);
  const { db, settings } = rt;
  const aj = settings.autoJournalist;
  let auto = [];
  if (aj?.enabled) {
    auto = (await db.autoJournalistCandidates(aj)).slice(0, 30);
    for (const name of auto) {
      await db.setAuthor(name, 'auto');
      await reclassifyAuthor(env, name);
    }
  }
  const pruned = await db.prune(settings.retentionDays);
  const last = (await db.getState('report:last'))?.at || new Date(Date.now() - 86400e3).toISOString();
  const fresh = await db.newSince(last);
  const text = reportText(fresh, settings, await blockedToday(db, settings));
  let line = 'skipped';
  if (settings.notify?.line && env.LINE_CHANNEL_TOKEN && env.LINE_USER_ID && fresh.length) line = await pushLine(env, text);
  await db.setState('report:last', { at: new Date().toISOString(), text, count: fresh.length });
  await db.logRun(today(), '*', 'finalize', { autoJournalist: auto.length, pruned, fresh: fresh.length, line }, []);
  return { auto, pruned, fresh: fresh.length, line };
}

async function blockedToday(db, settings) {
  const out = [];
  for (const s of Object.keys(settings.sources)) if (await db.getState(`blocked:${s}:${today()}`)) out.push(settings.sources[s].name);
  return out;
}

export function reportText(fresh, settings, blocked = []) {
  const name = (s) => settings.sources[s]?.name || s;
  const n = (v) => fresh.filter((h) => h.verdict === v).length;
  const lines = [`競媒廣編雷達 ${today()}`, `新出現 ${fresh.length} 篇：確定 ${n('sponsored')}、高層專訪 ${n('exec')}、疑似 ${n('suspect')}`];
  const top = fresh.filter((h) => h.verdict !== 'suspect').slice(0, settings.notify?.maxItems || 30);
  for (const h of top) lines.push(`【${LABEL[h.verdict]}】${name(h.source)}｜${h.title}${h.clients?.length ? `｜${h.clients.join('、')}` : ''}\n${h.url}`);
  if (blocked.length) lines.push(`注意：今天被擋或無法抓取：${blocked.join('、')}`);
  return lines.join('\n');
}

async function pushLine(env, text) {
  const r = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.LINE_CHANNEL_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ to: env.LINE_USER_ID, messages: [{ type: 'text', text: text.slice(0, 4900) }] }),
  });
  return r.ok ? 'sent' : `failed ${r.status}`;
}

/** 純文字摘要，固定 50 行以內 */
export async function summary(env) {
  const rt = await makeRuntime(env);
  const { db, settings } = rt;
  const hits = await db.hits({ days: settings.windowDays });
  const pending = await db.pendingAuthors({ limit: 10 });
  const runs = await db.runs(2);
  const out = [`競媒廣編雷達摘要（近 ${settings.windowDays} 天，${today()}）`];
  for (const s of Object.keys(settings.sources)) {
    const h = hits.filter((x) => x.source === s);
    const c = (v) => h.filter((x) => x.verdict === v).length;
    out.push(`${settings.sources[s].name}：確定 ${c('sponsored')}、高層 ${c('exec')}、疑似 ${c('suspect')}`);
  }
  const clientCount = new Map();
  for (const h of hits.filter((x) => x.verdict === 'sponsored')) for (const c of h.clients) clientCount.set(c, (clientCount.get(c) || 0) + 1);
  const topClients = [...clientCount].sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (topClients.length) out.push('確定廣編最多的客戶：' + topClients.map(([c, n]) => `${c} ${n}`).join('、'));
  out.push(`待判定作者前 10：${pending.map((p) => `${p.name}(${p.n})`).join('、') || '無'}`);
  const lastBy = new Map();
  for (const r of runs) if (!lastBy.has(r.source + r.stage)) lastBy.set(r.source + r.stage, r);
  for (const r of [...lastBy.values()].slice(0, 15)) {
    out.push(`[${r.day} ${r.stage}] ${r.source}：${JSON.stringify(r.stats).slice(0, 120)}${r.warnings.length ? `｜警告：${r.warnings.slice(0, 2).join('；').slice(0, 120)}` : ''}`);
  }
  const rep = await db.getState('report:last');
  if (rep) out.push(`上次日報：${rep.at}，${rep.count} 篇`);
  return out.slice(0, 50).join('\n');
}

/** 儀表板首頁「今天要處理」：今日新增、待判定作者、各家今日執行狀態 */
export async function overview(env) {
  const rt = await makeRuntime(env);
  const { db, settings } = rt;
  const day = today();
  const dayStart = new Date(`${day}T00:00:00+08:00`).toISOString();
  const fresh = await db.newSince(dayStart);
  const pending = await db.pendingAuthors({ limit: 200 });
  const runs = (await db.runs(1)).filter((r) => r.day === day);
  const sources = {};
  for (const s of Object.keys(settings.sources)) {
    const rs = runs.filter((r) => r.source === s);
    const sum = (k) => rs.filter((r) => r.stage === 'fetch').reduce((a, r) => a + (r.stats[k] || 0), 0);
    const disc = rs.find((r) => r.stage === 'discover');
    sources[s] = {
      name: settings.sources[s].name,
      ran: rs.length > 0,
      listed: disc?.stats.listed ?? null,
      fresh: disc?.stats.fresh ?? null,
      stored: sum('stored'),
      kept: sum('kept'),
      errors: sum('errors'),
      blocked: !!(await db.getState(`blocked:${s}:${day}`)),
      warnings: rs.flatMap((r) => r.warnings).slice(0, 5),
    };
  }
  const browser = (await db.getState(`browser:${new Date().toISOString().slice(0, 10)}`))?.seconds || 0;
  return {
    day,
    fresh: { sponsored: fresh.filter((h) => h.verdict === 'sponsored'), exec: fresh.filter((h) => h.verdict === 'exec'), suspect: fresh.filter((h) => h.verdict === 'suspect').length },
    pendingAuthors: pending.length,
    sources,
    browser: { used: browser, budget: settings.browser?.dailySecondsBudget ?? 480 },
    report: await db.getState('report:last'),
  };
}
