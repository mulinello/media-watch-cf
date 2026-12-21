// 每日收尾：自動歸類常見作者、清除過期資料、產生日報並推 LINE。
// summary() 是給 AI 助理讀的精簡摘要（50 行以內），避免把整份資料讀進對話耗 token。
import { makeRuntime, reclassifyAuthor, today } from './pipeline.js';
import { campaignsByAdvertiser } from './core/campaigns.js';
import { summarizeAdvertisers } from './core/advertisers.js';
import { RadarDB } from './radar/db.js';
import { buildDigest, sendDigest } from './notify.js';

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
  const pruned = await db.prune(settings.retentionDays, settings.archiveDays);
  const last = (await db.getState('report:last'))?.at || new Date(Date.now() - 86400e3).toISOString();
  const fresh = await db.newSince(last);
  const issues = healthIssues(await db.runs(4), settings, await blockedToday(db, settings));
  const text = reportText(fresh, settings, issues);
  let line = 'skipped';
  // 有新發現或系統異常才推；兩者都沒有就不打擾
  if (settings.notify?.line && env.LINE_CHANNEL_TOKEN && env.LINE_USER_ID && (fresh.length || issues.length)) line = await pushLine(env, text);
  // Slack 與 Email 摘要：沒設定 Secret 的管道自動略過；沒有新廣編、客戶新聞與警示就不寄
  let digest = { slack: 'skipped', email: 'skipped' };
  try {
    const d = await digestFor(env, db, settings, fresh, issues);
    if (d.hasContent || settings.notify?.alwaysSend) digest = await sendDigest(env, d, settings);
  } catch (e) {
    digest = { error: String(e?.message || e).slice(0, 120) };
  }
  await db.setState('report:last', { at: new Date().toISOString(), text, count: fresh.length });
  await db.logRun(today(), '*', 'finalize', { autoJournalist: auto.length, pruned, fresh: fresh.length, line, ...prefix(digest) }, []);
  return { auto, pruned, fresh: fresh.length, line, digest };
}

const prefix = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`notify_${k}`, v]));

/** 組今天的摘要：新廣編與廣告主、近一天重點客戶新聞、健康警示 */
export async function digestFor(env, db, settings, fresh, issues) {
  const shown = fresh.filter((h) => h.verdict === 'sponsored' || h.verdict === 'exec');
  const advertisers = shown.length ? await db.advertisersOf(shown.map((h) => h.id)) : {};
  let radar = [];
  try {
    radar = (await new RadarDB(env.DB).list({ days: 1, client: '__any', limit: 30 })).items;
  } catch {
    radar = []; // 產業雷達表不存在（舊資料庫）時只送廣編
  }
  return buildDigest({ day: today(), fresh, advertisers, radar, issues, settings });
}

/** 管理員手動測試：用近 24 小時的資料各寄一次，標題標明測試；回傳各管道是否已設定與結果（不回傳任何金鑰） */
export async function testDigest(env) {
  const rt = await makeRuntime(env);
  const { db, settings } = rt;
  const fresh = await db.newSince(new Date(Date.now() - 86400e3).toISOString());
  const issues = healthIssues(await db.runs(4), settings, await blockedToday(db, settings));
  const d = await digestFor(env, db, settings, fresh, issues);
  d.test = true;
  d.subject = `測試｜${d.subject}`;
  d.headline = `這是測試訊息。${d.headline}`;
  return {
    configured: { slack: !!env.SLACK_WEBHOOK_URL, email: !!(env.RESEND_API_KEY && env.NOTIFY_EMAIL_TO) },
    result: await sendDigest(env, d, settings),
  };
}

async function blockedToday(db, settings) {
  const out = [];
  for (const s of Object.keys(settings.sources)) if (await db.getState(`blocked:${s}:${today()}`)) out.push(settings.sources[s].name);
  return out;
}

/**
 * 健康檢查：從執行紀錄找出需要人注意的異常。純函式，方便測試。
 * runs: 近幾天的 runs 列（stats、warnings 已解析）；blocked: 今天被擋的媒體名稱
 */
export function healthIssues(runs, settings, blocked = [], { day = today(), now = Date.now() } = {}) {
  const out = blocked.map((n) => `${n}今天被擋，已停止當天抓取`);
  for (const [id, s] of Object.entries(settings.sources)) {
    if (!s.enabled) continue;
    const mine = runs.filter((r) => r.source === id);
    const todays = mine.filter((r) => r.day === day);
    const disc = todays.find((r) => r.stage === 'discover');
    if (disc && disc.stats.listed === 0 && !blocked.includes(s.name)) out.push(`${s.name}今天清單是 0 篇，網站可能改版或擋下`);
    // 佇列批次沒跑完：多半是超過免費方案的 CPU 或外部請求上限，訊息重試後被丟棄
    const fetches = todays.filter((r) => r.stage === 'fetch' && !r.stats.retry).length;
    // 進了 dead-letter queue 的批次另外列，不重複算成「沒有完成」
    const dead = todays.filter((r) => r.stage === 'dlq');
    const deadFetch = dead.filter((r) => r.stats.type === 'fetch');
    if (dead.length) out.push(`${s.name}有 ${dead.reduce((a, r) => a + (r.stats.failed || 1), 0)} ${deadFetch.length ? '篇' : '則工作'}重試後仍失敗，已留底（可能超過平台 CPU 或請求上限）`);
    const missing = (disc?.stats.chunks || 0) - fetches - deadFetch.length;
    if (disc && missing > 0 && now - Date.parse(disc.at) > 30 * 60e3) out.push(`${s.name}有 ${missing} 批沒有完成（可能超過 CPU 或請求上限）`);
    const f = todays.filter((r) => r.stage === 'fetch');
    const items = f.reduce((a, r) => a + (r.stats.items || 0), 0);
    const errors = f.reduce((a, r) => a + (r.stats.errors || 0), 0);
    if (items >= 10 && errors / items > 0.3) out.push(`${s.name}今天 ${errors}／${items} 篇抓取失敗`);
    const redirects = [...new Set(todays.flatMap((r) => r.stats.redirectBlocked || []))];
    if (redirects.length) out.push(`${s.name}有 ${redirects.length} 個轉址被白名單擋下，若是合法跨站轉址請補白名單：${redirects.slice(0, 3).join('；')}`);
    const days = new Set(mine.map((r) => r.day));
    const kept = mine.filter((r) => r.stage === 'fetch').reduce((a, r) => a + (r.stats.kept || 0), 0);
    if (days.size >= 3 && kept === 0) out.push(`${s.name}連續 ${days.size} 天沒有收錄任何文章`);
  }
  // 不屬於單一媒體的工作（全庫重判、產業雷達）進了 dead-letter queue
  const other = runs.filter((r) => r.day === day && r.stage === 'dlq' && !settings.sources[r.source]);
  if (other.length) {
    const types = [...new Set(other.map((r) => (String(r.source).startsWith('radar:') ? '產業雷達' : r.stats.type === 'reclassify' ? '全庫重判' : r.stats.type || '其他')))];
    out.push(`${types.join('、')}有 ${other.length} 則佇列工作重試後仍失敗，已留底（可能超過平台 CPU 或請求上限）`);
  }
  return out;
}

export function reportText(fresh, settings, issues = []) {
  const name = (s) => settings.sources[s]?.name || s;
  const n = (v) => fresh.filter((h) => h.verdict === v).length;
  const lines = [`競媒廣編雷達 ${today()}`, `新出現 ${fresh.length} 篇：確定 ${n('sponsored')}、高層專訪 ${n('exec')}、疑似 ${n('suspect')}`];
  const top = fresh.filter((h) => h.verdict !== 'suspect').slice(0, settings.notify?.maxItems || 30);
  for (const h of top) lines.push(`【${LABEL[h.verdict]}】${name(h.source)}｜${h.title}${h.clients?.length ? `｜${h.clients.join('、')}` : ''}\n${h.url}`);
  if (issues.length) lines.push('需要注意：', ...issues.map((x) => `・${x}`));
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
  const adv = summarizeAdvertisers(await db.ledgerGroups());
  const pick = (f) => adv.filter((a) => a.flags.includes(f)).slice(0, 8).map((a) => `${a.name}(${a.total})`).join('、') || '無';
  out.push(`新進廣告主：${pick('new')}`, `換媒體：${pick('switch')}`, `名單外企業：${pick('candidate')}`);
  const since = new Date(Date.now() + 8 * 3600e3 - 120 * 86400e3).toISOString().slice(0, 10);
  const running = campaignsByAdvertiser(await db.ledgerForCampaigns({ since }))
    .flatMap((x) => x.campaigns.filter((c) => c.active).map((c) => ({ name: x.name, ...c })))
    .sort((x, y) => y.n - x.n);
  out.push(`進行中檔期 ${running.length} 檔：${running.slice(0, 8).map((c) => `${c.name}「${c.theme.slice(0, 12)}」${c.start.slice(5)}起${c.n}篇`).join('、') || '無'}`);
  const issues = healthIssues(runs, settings);
  if (issues.length) out.push(`異常：${issues.slice(0, 5).join('；')}`);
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
  const blockedNames = Object.values(sources).filter((s) => s.blocked).map((s) => s.name);
  return {
    health: healthIssues(await db.runs(4), settings, blockedNames).filter((x) => !blockedNames.some((n) => x.startsWith(`${n}今天被擋`))),
    reclassify: await db.getState('reclassify'),
    day,
    fresh: { sponsored: fresh.filter((h) => h.verdict === 'sponsored'), exec: fresh.filter((h) => h.verdict === 'exec'), suspect: fresh.filter((h) => h.verdict === 'suspect').length },
    pendingAuthors: pending.length,
    sources,
    browser: { used: browser, budget: settings.browser?.dailySecondsBudget ?? 480 },
    report: await db.getState('report:last'),
  };
}
