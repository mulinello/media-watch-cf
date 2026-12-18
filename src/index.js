// Worker 進入點：HTTP（儀表板 API）、cron（每日掃描與收尾）、佇列（分塊抓取）。
import { authenticate, authenticatePage } from './auth.js';
import { DB } from './db.js';
import { startScan, handleDiscover, handleFetch, reclassifyAuthor, makeRuntime, startReclassify, handleReclassify } from './pipeline.js';
import { summarizeAdvertisers } from './core/advertisers.js';
import { summarizeStats, parseRange, statsCsv } from './core/stats.js';
import { campaignsByAdvertiser } from './core/campaigns.js';
import { buildDashboard, dashRange, timelineCampaigns } from './core/dashboard.js';
import { finalize, summary, overview } from './report.js';
import SETTINGS from '../config/settings.json' with { type: 'json' };
import { validateClients, clean } from './validate.js';
import { parseQuery, parseFilters, MAX_PAGE } from './core/search.js';
import { splitAdvertisers, VERDICT_LABEL } from './core/overrides.js';
import { reclassifyIds } from './pipeline.js';
import { radarApi } from './radar/api.js';
import { startRadar, handleRadar } from './radar/pipeline.js';

const SEC = {
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...SEC } });
const text = (t, status = 200) => new Response(t, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...SEC } });

const PAGE_HEADERS = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
function deniedPage(a) {
  const msg = { 401: '請先以 Google 帳號登入。', 403: '這個帳號沒有使用權限，請聯絡管理者加入名單。', 503: '系統尚未設定 Google 登入。' }[a.status] || a.error;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><html lang="zh-Hant-TW"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>競媒廣編雷達</title><body style="font-family:system-ui,sans-serif;padding:48px;color:#151715;background:#F7F7F4"><h1 style="font-size:20px">競媒廣編雷達</h1><p>${esc(msg)}</p><p style="color:#6B716B;font-size:14px">${esc(a.error)}</p><p><a href="/cdn-cgi/access/logout">換一個帳號登入</a></p></body></html>`;
  return new Response(html, { status: a.status, headers: { 'content-type': 'text/html; charset=utf-8', ...SEC, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });
}

const SOURCE_IDS = Object.keys(SETTINGS.sources);

async function readJson(req, maxBytes = 200000) {
  // 只收 application/json：跨站表單送不出這種請求，等於擋掉 CSRF
  if (!(req.headers.get('content-type') || '').startsWith('application/json')) throw Object.assign(new Error('需要 application/json'), { status: 415 });
  const origin = req.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(req.url).host) throw Object.assign(new Error('來源不符'), { status: 403 });
  const body = await req.text();
  if (body.length > maxBytes) throw Object.assign(new Error('內容過大'), { status: 413 });
  return JSON.parse(body);
}

async function api(req, env, url, a = {}) {
  const db = new DB(env.DB);
  const p = url.pathname;
  const m = req.method;
  const radar = await radarApi(req, env, url, { json, readJson, user: a });
  if (radar) return radar;
  if (p === '/api/summary' && m === 'GET') return text(await summary(env));
  if (p === '/api/data' && m === 'GET') {
    const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || SETTINGS.windowDays));
    const ctx = await db.loadContext();
    return json({
      hits: await db.hits({ days }),
      pendingAuthors: await db.pendingAuthors({}),
      clients: ctx.clients,
      sources: Object.fromEntries(SOURCE_IDS.map((s) => [s, SETTINGS.sources[s].name])),
    });
  }
  if (p === '/api/overview' && m === 'GET') return json(await overview(env));
  if (p === '/api/runs' && m === 'GET') return json(await db.runs(14));
  if (p === '/api/saved' && m === 'GET') return json(await db.saved());
  if (p === '/api/save' && m === 'POST') {
    const b = await readJson(req);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return json({ error: '格式不正確' }, 400);
    const id = clean(b.id, 300);
    if (!id) return json({ error: '缺少 id' }, 400);
    await db.save(id, b.action === 'remove');
    return json({ ok: true });
  }
  if (p === '/api/author' && m === 'POST') {
    const b = await readJson(req);
    const name = clean(b.name, 60);
    if (!name || !['journalist', 'sponsored', 'reset'].includes(b.status)) return json({ error: '需要 name 與 status（journalist／sponsored／reset）' }, 400);
    await db.setAuthor(name, b.status);
    return json({ ok: true, reclassified: await reclassifyAuthor(env, name) });
  }
  if (p === '/api/clients' && m === 'GET') return json((await db.loadContext()).clients);
  if (p === '/api/clients' && m === 'POST') {
    const b = await readJson(req, 500000);
    const err = validateClients(b);
    if (err) return json({ error: err }, 400);
    await db.setState('clients', b);
    // 客戶名單影響產業標籤與廣告主歸戶，存檔後自動重判全庫
    return json({ ok: true, reclassify: await startReclassify(env, '客戶名單更新') });
  }
  if (p === '/api/reclassify' && m === 'GET') return json((await db.getState('reclassify')) || { status: 'idle' });
  if (p === '/api/reclassify' && m === 'POST') {
    await readJson(req);
    return json(await startReclassify(env, '手動重判'));
  }
  if (p === '/api/advertisers' && m === 'GET') {
    return json({ advertisers: summarizeAdvertisers(await db.ledgerGroups()), sources: Object.fromEntries(SOURCE_IDS.map((s) => [s, SETTINGS.sources[s].name])) });
  }
  if ((p === '/api/stats' || p === '/api/stats.csv') && m === 'GET') {
    const range = parseRange(url.searchParams.get('from'), url.searchParams.get('to'));
    if (range.error) return json({ error: range.error }, 400);
    const names = Object.fromEntries(SOURCE_IDS.map((s) => [s, SETTINGS.sources[s].name]));
    const stats = summarizeStats(await db.ledgerRange(range.from, range.to), SOURCE_IDS);
    if (p === '/api/stats.csv') {
      return new Response(statsCsv(stats, names, range), {
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="media-watch-${range.from}_${range.to}.csv"`, 'cache-control': 'no-store', ...SEC },
      });
    }
    return json({ range, names, ...stats });
  }
  // 檔期推估：不帶 name 時回近 days 天（預設 365）各家檔期摘要；帶 name 時回該家全部檔期與文章
  if (p === '/api/campaigns' && m === 'GET') {
    const name = clean(url.searchParams.get('name'), 80);
    if (name) {
      const [a] = campaignsByAdvertiser(await db.ledgerForCampaigns({ advertiser: name }));
      return json(a || { name, campaigns: [] });
    }
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 365, 7), 730);
    const since = new Date(Date.now() + 8 * 3600e3 - days * 86400e3).toISOString().slice(0, 10);
    const list = campaignsByAdvertiser(await db.ledgerForCampaigns({ since }));
    return json({ since, advertisers: list.map((a) => ({ ...a, campaigns: a.campaigns.map(({ articles: _a, ...c }) => c) })) });
  }
  // 總覽儀表板：近 days 天（7／30／90）的廣編量、趨勢、各家、廣告主與產業
  if (p === '/api/dashboard' && m === 'GET') {
    const days = [7, 30, 90].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
    const range = dashRange(days);
    // 檔期往前多抓 21 天，期間開頭的檔期才不會被切掉起點
    const campSince = new Date(Date.parse(`${range.from}T00:00:00Z`) - 21 * 86400e3).toISOString().slice(0, 10);
    const [rows, spans, coverageStart, campRows] = await Promise.all([db.ledgerSince(range.prevFrom), db.advertiserSpans(), db.coverageStart(), db.ledgerForCampaigns({ since: campSince })]);
    return json({
      ...buildDashboard({ rows, advertisersAll: spans, range, sourceIds: SOURCE_IDS, coverageStart }),
      campaigns: timelineCampaigns(campaignsByAdvertiser(campRows), range),
      names: Object.fromEntries(SOURCE_IDS.map((s) => [s, SETTINGS.sources[s].name])),
    });
  }
  if (p === '/api/advertiser' && m === 'GET') {
    const name = clean(url.searchParams.get('name'), 80);
    if (!name) return json({ error: '缺少 name' }, 400);
    return json(await db.ledgerArticles(name));
  }
  if (p === '/api/scan' && m === 'POST') {
    const b = await readJson(req);
    const only = Array.isArray(b.only) ? b.only.filter((s) => SOURCE_IDS.includes(s)) : null;
    // 手動掃描每小時最多一次，避免誤觸造成對方網站負擔
    const last = (await db.getState('manual-scan'))?.at || 0;
    if (Date.now() - last < 3600e3) return json({ error: '一小時內已手動掃描過' }, 429);
    await db.setState('manual-scan', { at: Date.now() });
    return json({ ok: true, queued: await startScan(env, only?.length ? only : null) });
  }
  if (p === '/api/finalize' && m === 'POST') {
    await readJson(req);
    return json(await finalize(env));
  }
  if (p === '/api/export' && m === 'GET') {
    const rows = await db.saved();
    const fmt = url.searchParams.get('format');
    if (fmt === 'csv') {
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const head = ['媒體', '判定', '日期', '標題', '作者', '客戶', '網址'];
      const body = rows.map((r) => [SETTINGS.sources[r.source]?.name, r.verdict, r.date, r.title, r.author, (r.clients || []).join('、'), r.url].map(esc).join(','));
      return new Response('﻿' + [head.join(','), ...body].join('\n'), {
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="saved.csv"', ...SEC },
      });
    }
    return text(rows.map((r) => `- ${SETTINGS.sources[r.source]?.name}｜${r.title}｜${r.author || ''}\n  ${r.url}`).join('\n'));
  }
  return json({ error: 'not found' }, 404);
}

// ---------- 精準搜尋與人工更正 ----------
const VERDICTS = ['sponsored', 'exec', 'suspect', 'editorial'];
// 角色由多人使用版加入（src/auth.js 的 can）；角色未上線前，登入者都可以更正，並記下是誰改的
const mayCorrect = (a) => !a.role || ['admin', 'gm', 'vp', 'sales'].includes(a.role);
// 副總經理以上可看更正說明與更正清單（多人版合併前沒有角色，登入者都是管理者）
const mayManage = (a) => !a.role || ['admin', 'gm', 'vp'].includes(a.role);
const CSV_MAX = 2000;
/** 一般業務只看到「已人工更正」與更正者，看不到更正說明 */
function redact(item, a) {
  if (!item || mayManage(a)) return item;
  return { ...item, override: item.override ? { ...item.override, note: null } : item.override, reasons: (item.reasons || []).filter((x) => !String(x).startsWith('說明：')) };
}

/** 索引尚未建立（剛部署）時自動排一次全庫重判補齊；回傳目前進度給前端顯示 */
async function searchIndexStatus(env, db) {
  if (await db.getState('search:ready')) return null;
  let st = await db.getState('reclassify');
  const stale = !st || st.status !== 'running' || Date.now() - Date.parse(st.updatedAt) > 15 * 60e3;
  if (stale) st = await startReclassify(env, '建立全文索引');
  return { done: st.done || 0, total: st.total || 0 };
}

async function searchApi(req, env, url, a) {
  const p = url.pathname;
  const m = req.method;
  if (!['/api/search', '/api/search.csv', '/api/override', '/api/overrides'].includes(p)) return null;
  const db = new DB(env.DB);
  const names = Object.fromEntries(SOURCE_IDS.map((s) => [s, SETTINGS.sources[s].name]));

  if (p === '/api/search' && m === 'GET') {
    const f = parseFilters(url.searchParams, SOURCE_IDS);
    const q = parseQuery(f.q);
    // 分面要掃較多列：有關鍵字、指定企業或作者時才算
    const facets = !!(q.match || q.likes.length || f.advertiser || f.client || f.author || f.corrected);
    const [r, indexing] = await Promise.all([db.search(f, q, { facets }), searchIndexStatus(env, db)]);
    return json({ ...r, items: r.items.map((x) => redact(x, a)), page: f.page, size: f.size, maxPage: MAX_PAGE, csvMax: CSV_MAX, dropped: q.dropped, terms: q.terms, names, indexing });
  }
  if (p === '/api/search.csv' && m === 'GET') {
    // 一句查完（不算總數、不分頁），整次請求只用一次 D1 查詢；上限 2000 筆，畫面上會先提示
    const f = { ...parseFilters(url.searchParams, SOURCE_IDS), page: 1, size: CSV_MAX };
    const q = parseQuery(f.q);
    const all = (await db.search(f, q, { facets: false, count: false })).items.map((r) => redact(r, a));
    // 外來標題可能以 = + - @ 開頭，Excel 會當成公式執行：前面補單引號
    const esc = (v) => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
    const head = ['媒體', '判定', '日期', '標題', '作者', '廣告主', '產業', '提及客戶', '判定依據', '人工更正', '網址'];
    const body = all.map((r) =>
      [names[r.source], VERDICT_LABEL[r.verdict], r.date?.slice(0, 10), r.title, r.author, r.advertisers.map((x) => x.name).join('、'), r.industries.join('、'), r.clients.join('、'), r.reasons.join('；'), r.override ? r.override.by : '', r.url]
        .map(esc)
        .join(',')
    );
    return new Response('\ufeff' + [head.join(','), ...body].join('\n'), {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="media-watch-search.csv"', 'cache-control': 'no-store', ...SEC },
    });
  }
  // 更正清單含更正者與說明，只給主管以上
  if (p === '/api/overrides' && m === 'GET') {
    if (!mayManage(a)) return json({ error: '這個帳號不能看更正清單' }, 403);
    return json(await db.recentOverrides(100));
  }

  // 人工更正：判定與廣告主。clear 為取消更正、回到規則判定
  if (p === '/api/override' && m === 'POST') {
    if (!mayCorrect(a)) return json({ error: '這個帳號不能更正判定' }, 403);
    const b = await readJson(req);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return json({ error: '格式不正確' }, 400);
    const id = clean(b.id, 300);
    const art = id && (await db.articleById(id));
    if (!art) return json({ error: '找不到文章' }, 404);
    if (b.clear === true) await db.clearOverride(id);
    else {
      const verdict = b.verdict == null || b.verdict === '' ? null : VERDICTS.includes(b.verdict) ? b.verdict : undefined;
      if (verdict === undefined) return json({ error: '判定值不正確' }, 400);
      const advertiser = splitAdvertisers(clean(b.advertiser, 200)).join('、') || null;
      if (!verdict && !advertiser) return json({ error: '請選擇正確判定或填入廣告主' }, 400);
      // 沒帶 note 表示沿用資料庫當下的說明
      await db.setOverride(id, { verdict, advertiser, note: clean(b.note, 200) || null, keepNote: b.note === undefined }, a.user);
    }
    // 立即重判這一篇（帳本、全文索引一起更新）；之後的掃描與全庫重判也會沿用
    await reclassifyIds(env, [id]);
    const [r] = (await db.search({ ...parseFilters(new URLSearchParams(), SOURCE_IDS), idEq: id }, parseQuery(''), { facets: false, count: false })).items;
    return json({ ok: true, article: redact(r || (await db.articleById(id)), a) });
  }
  return json({ error: 'method not allowed' }, 405);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) {
      // 儀表板本身也要登入才看得到：靜態檔一律先過這裡（wrangler.jsonc run_worker_first: true）
      const a = await authenticatePage(req, env);
      if (!a.user) return deniedPage(a);
      const res = env.ASSETS ? await env.ASSETS.fetch(req) : text('not found', 404);
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(PAGE_HEADERS)) out.headers.set(k, v);
      return out;
    }
    const a = await authenticate(req, env);
    if (!a.user) return json({ error: a.error }, a.status);
    try {
      if (url.pathname === '/api/me' && req.method === 'GET') return json({ user: a.user, via: a.via });
      return (await searchApi(req, env, url, a)) || (await api(req, env, url, a));
    } catch (e) {
      const status = e.status || (e instanceof SyntaxError ? 400 : 500);
      if (status === 500) console.error(e);
      return json({ error: status === 500 ? '伺服器錯誤' : e.message }, status);
    }
  },

  async scheduled(event, env, ctx) {
    // wrangler.jsonc：01:00 UTC（台北 09:00）掃描，04:00 UTC（台北 12:00）收尾與推播
    // 00:30 UTC（台北 08:30）產業雷達
    if (event.cron === env.CRON_FINALIZE) ctx.waitUntil(finalize(env));
    else if (event.cron === env.CRON_RADAR) ctx.waitUntil(startRadar(env));
    else ctx.waitUntil(startScan(env));
  },

  async queue(batch, env) {
    for (const msg of batch.messages) {
      try {
        if (msg.body.type === 'discover') await handleDiscover(env, msg.body);
        else if (msg.body.type === 'fetch') await handleFetch(env, msg.body);
        else if (msg.body.type === 'reclassify') await handleReclassify(env, msg.body);
        else if (msg.body.type?.startsWith('radar-')) await handleRadar(env, msg.body);
        msg.ack();
      } catch (e) {
        console.error(e);
        // 只重試一次（max_retries），不對同一批網址反覆請求
        msg.retry();
      }
    }
  },
};

export { makeRuntime };
