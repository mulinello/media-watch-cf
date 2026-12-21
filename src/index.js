// Worker 進入點：HTTP（儀表板 API）、cron（每日掃描與收尾）、佇列（分塊抓取）。
import { authenticate, authenticatePage, can, forgetUser, ROLES } from './auth.js';
import { DB, newId } from './db.js';
import { startScan, handleDiscover, handleFetch, reclassifyAuthor, makeRuntime, startReclassify, handleReclassify } from './pipeline.js';
import { summarizeAdvertisers } from './core/advertisers.js';
import { summarizeStats, parseRange, statsCsv } from './core/stats.js';
import { campaignsByAdvertiser } from './core/campaigns.js';
import { buildDashboard, dashRange, rangeBetween, timelineCampaigns } from './core/dashboard.js';
import { finalize, summary, overview, testDigest } from './report.js';
import SETTINGS from '../config/settings.json' with { type: 'json' };
import { validateClients, clean, cleanDay, cleanUrl, cleanText, cleanEmail, oneOf } from './validate.js';
import { csvCell } from './core/csv.js';
import { parseQuery, parseFilters, MAX_PAGE } from './core/search.js';
import { splitAdvertisers, VERDICT_LABEL } from './core/overrides.js';
import { reclassifyIds, DLQ, recordDeadLetters } from './pipeline.js';
import { radarApi } from './radar/api.js';
import { startRadar, handleRadar } from './radar/pipeline.js';
import { controlBackfill, backfillStatus, handleBackfill, BACKFILL_SOURCES } from './backfill.js';
import { probeSummary } from './probes.js';

const SEC = {
  'x-content-type-options': 'nosniff',
  // 禁止所有搜尋引擎與爬蟲：每個回應都帶，連 API、錯誤頁也一樣
  'x-robots-tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...SEC } });
const text = (t, status = 200) => new Response(t, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...SEC } });

const PAGE_HEADERS = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
// 拒絕頁的樣式放在 <style>，CSP 以雜湊放行，不開 'unsafe-inline'；改樣式要一起改雜湊（test 會檢查）
const DENIED_CSS = 'body{font-family:system-ui,sans-serif;padding:48px;color:#151715;background:#F7F7F4}h1{font-size:20px}.sub{color:#6B716B;font-size:14px}';
const DENIED_CSS_HASH = 'sha256-3e6rgGyjTqrlExeCyvBJosGkOq74LWoZXmWDxt/0Q64=';
function deniedPage(a) {
  const msg = { 401: '請先以 Google 帳號登入。', 403: '這個帳號沒有使用權限，請聯絡管理者加入名單。', 503: '系統尚未設定 Google 登入。' }[a.status] || a.error;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><html lang="zh-Hant-TW"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>競媒廣編雷達</title><style>${DENIED_CSS}</style><body><h1>競媒廣編雷達</h1><p>${esc(msg)}</p><p class="sub">${esc(a.error)}</p><p><a href="/cdn-cgi/access/logout">換一個帳號登入</a></p></body></html>`;
  return new Response(html, { status: a.status, headers: { 'content-type': 'text/html; charset=utf-8', ...SEC, 'content-security-policy': `default-src 'none'; style-src '${DENIED_CSS_HASH}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` } });
}

const SOURCE_IDS = Object.keys(SETTINGS.sources);

async function readJson(req, maxBytes = 200000) {
  // 只收 application/json：跨站表單送不出這種請求，等於擋掉 CSRF
  if (!(req.headers.get('content-type') || '').startsWith('application/json')) throw Object.assign(new Error('需要 application/json'), { status: 415 });
  const origin = req.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(req.url).host) throw Object.assign(new Error('來源不符'), { status: 403 });
  const body = await req.text();
  if (new TextEncoder().encode(body).length > maxBytes) throw Object.assign(new Error('內容過大'), { status: 413 });
  const v = JSON.parse(body);
  // 一律要是物件：null、陣列、字串、數字都回 400，避免後面讀屬性時變成 500
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('內容需為 JSON 物件'), { status: 400 });
  return v;
}

const forbid = (need) => json({ error: `需要${{ admin: '系統管理員', gm: '總經理', vp: '副總經理以上', sales: '登入' }[need]}權限` }, 403);

/**
 * 看得到誰的資料（客戶指派、提案、筆記、使用統計）：
 *   null＝全部（總經理、系統管理員、API token）；副總經理＝自己＋本部門的業務（不含同部門的總經理、管理員、其他副總）；業務＝自己
 */
async function scopeOf(a, db) {
  if (a.via === 'token' || can(a, 'gm')) return null;
  if (a.role === 'vp' && a.dept) return [...new Set([a.user, ...(await db.listUsers()).filter((u) => u.dept === a.dept && u.role === 'sales').map((u) => u.email)])];
  return [a.user];
}

/**
 * 客戶的權限：'all'＝副總經理以上（看得到、改得到全部客戶的分級與備註）；
 * 'assigned'＝業務且被指派這家客戶；null＝業務但不負責這家（只能看公開的競媒文章與檔期）。
 */
async function clientAccess(a, db, name) {
  if (a.via === 'token' || can(a, 'vp')) return 'all';
  return name && (await db.isAssigned(name, a.user)) ? 'assigned' : null;
}
/**
 * 業務的提案、筆記可以掛哪些客戶：自己負責的、或還沒有人負責的（例如新的潛在客戶）；
 * 已指派給其他業務的客戶不行。副總經理以上不限。
 */
async function clientWritable(a, db, name) {
  if (!name || a.via === 'token' || can(a, 'vp')) return true;
  const rows = await db.assigneesOf(name);
  return !rows.length || rows.some((r) => r.user_email === a.user);
}
const notYours = () => json({ error: '這家客戶由其他業務負責，請找主管' }, 403);
const publicMeta = (r) => r && { name: r.name, tier: r.tier, industry: r.industry };
const PAGE_EVENTS = new Map([
  ['assignments', 'view.assignments'],
  ['proposals', 'view.proposals'],
]);
const pageSeen = new Map(); // 「email|action」→ 最後記錄時間（每個 isolate 各自一份，足以擋重複點擊）
const PROPOSAL_STATUS = ['idea', 'researching', 'pitched', 'won', 'lost', 'dropped'];
const TIERS = ['key', 'prospect', 'review'];

/** 多人使用版的新端點：帳號與部門、客戶指派、客戶分級、提案、筆記、使用紀錄 */
async function teamApi(req, env, url, a, db) {
  const p = url.pathname;
  const m = req.method;
  const me = a.user;

  // 帳號
  if (p === '/api/users' && m === 'GET') {
    const [users, depts, scope] = await Promise.all([db.listUsers(), db.departments(), scopeOf(a, db)]);
    // 系統管理員看完整資料；其他人只看得到所轄範圍內同仁的名字、角色、部門（指派客戶用）
    // 總經理、副總經理管理所轄業務（含停用的），所以給完整欄位；業務只看得到自己
    const list = can(a, 'admin') ? users : can(a, 'vp') ? users.filter((u) => !scope || scope.includes(u.email)) : users.filter((u) => u.email === me).map(({ email, name, role, dept }) => ({ email, name, role, dept }));
    return json({ users: list, departments: depts, canManage: can(a, 'admin') ? 'all' : can(a, 'vp') ? 'sales' : null, dept: a.dept || null });
  }
  if (p === '/api/users' && m === 'POST') {
    // 系統管理員管全部帳號；總經理、副總經理只能新增或調整「業務」，副總經理限本部門
    if (!can(a, 'vp')) return forbid('vp');
    const admin = can(a, 'admin');
    const b = await readJson(req);
    if (b.addDepartment) {
      if (!admin) return forbid('admin');
      const d = clean(b.addDepartment, 20);
      if (!d) return json({ error: '部門名稱不可空白' }, 400);
      await db.addDepartment(d);
      await db.audit(me, 'dept.add', d, null);
      return json({ ok: true, departments: await db.departments() });
    }
    const email = cleanEmail(b.email);
    if (!email) return json({ error: 'email 格式不正確' }, 400);
    const role = oneOf(b.role, ROLES, null);
    const status = oneOf(b.status, ['active', 'disabled'], 'active');
    if (!role) return json({ error: '角色需為系統管理員、總經理、副總經理或業務' }, 400);
    const depts = await db.departments();
    const dept = b.dept ? oneOf(clean(b.dept, 20), depts, undefined) : null;
    if (dept === undefined) return json({ error: '部門不存在，先新增部門' }, 400);
    if (role === 'vp' && !dept) return json({ error: '副總經理需要指定部門' }, 400);
    const owners = String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map((x) => x.trim());
    if (owners.includes(email) && (role !== 'admin' || status !== 'active')) return json({ error: '系統擁有者（ADMIN_EMAILS）不能降級或停用' }, 400);
    const before = await db.getUser(email);
    if (!admin) {
      if (role !== 'sales') return json({ error: '主管只能新增或調整業務帳號' }, 403);
      if (before && before.role !== 'sales') return json({ error: '這個帳號不是業務，請找系統管理員調整' }, 403);
      if (a.role === 'vp' && (dept !== a.dept || (before && before.dept !== a.dept))) return json({ error: `副總經理只能管理${a.dept || '本部門'}的業務` }, 403);
    }
    if (before?.role === 'admin' && before.status === 'active' && (role !== 'admin' || status !== 'active') && (await db.countAdmins()) <= 1) return json({ error: '至少要保留一位系統管理員' }, 400);
    await db.putUser({ email, name: clean(b.name, 40), role, dept, status }, me, [
      db.auditStmt(me, before ? 'user.update' : 'user.add', email, { role, dept, status, before: before && { role: before.role, dept: before.dept, status: before.status } }),
    ]);
    forgetUser(email);
    return json({ ok: true });
  }
  // 逐筆操作紀錄（行為＋時間）：只有管理者看得到；可依人、天數、只看異動篩選
  // from／to（頂欄期間）優先於 days
  const auditSpan = () => (url.searchParams.has('from') ? parseRange(url.searchParams.get('from'), url.searchParams.get('to')) : null);
  if (p === '/api/audit' && m === 'GET') {
    if (!can(a, 'admin')) return forbid('admin');
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 365);
    const span = auditSpan();
    if (span?.error) return json({ error: span.error }, 400);
    return json(
      await db.auditLog({
        user: cleanEmail(url.searchParams.get('user')),
        days,
        span,
        changesOnly: url.searchParams.get('changes') === '1',
        limit: Math.min(Number(url.searchParams.get('limit')) || 500, 2000),
      })
    );
  }
  if (p === '/api/audit.csv' && m === 'GET') {
    if (!can(a, 'admin')) return forbid('admin');
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 365);
    const span = auditSpan();
    if (span?.error) return json({ error: span.error }, 400);
    const rows = await db.auditLog({ user: cleanEmail(url.searchParams.get('user')), days, span, changesOnly: url.searchParams.get('changes') === '1', limit: 20000 });
    const esc = csvCell;
    const tw = (iso) => new Date(Date.parse(iso) + 8 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
    const body = rows.map((r) => [tw(r.at), r.user_email, r.action, r.target, r.detail ? JSON.stringify(r.detail) : ''].map(esc).join(','));
    await db.audit(me, 'export.audit', null, span ? { from: span.from, to: span.to } : { days });
    return new Response('\ufeff' + ['時間（台北）,帳號,行為,對象,細節', ...body].join('\n'), {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="usage-log-${span ? `${span.from}_${span.to}` : `${days}d`}.csv"`, ...SEC },
    });
  }
  // 使用統計（每人各類行為次數、使用天數、最後使用）：主管與管理者
  if (p === '/api/usage' && m === 'GET') {
    if (!can(a, 'vp')) return forbid('vp');
    const days = [7, 30, 90].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
    let span = null;
    if (url.searchParams.has('from')) {
      const r = parseRange(url.searchParams.get('from'), url.searchParams.get('to'));
      if (r.error) return json({ error: r.error }, 400);
      span = r;
    }
    const scope = await scopeOf(a, db);
    return json({ ...(await db.usage(days, scope, span)), scope: scope ? (a.dept ? `${a.dept}部門` : '自己') : '全部', canSeeLog: can(a, 'admin') });
  }

  // 客戶分級、負責人
  // 業務只看得到自己負責客戶的備註；其他客戶只給名稱、分級、產業
  if (p === '/api/client-meta' && m === 'GET') {
    const rows = await db.clientMeta();
    if (can(a, 'vp') || a.via === 'token') return json(rows);
    const mine = new Set((await db.assignments()).filter((r) => r.user_email === me).map((r) => r.client));
    return json(rows.map((r) => (mine.has(r.name) ? r : publicMeta(r))));
  }
  // 部分更新：沒傳的欄位保留原值（只改分級不會清掉備註）。create＝true 是新增客戶，同名回 409
  if (p === '/api/client-meta' && m === 'POST') {
    const b = await readJson(req);
    const name = clean(b.name, 40);
    if (!name) return json({ error: '需要客戶名稱' }, 400);
    const create = b.create === true;
    // 新增客戶與改別人負責的客戶要副總經理以上；業務只能改自己負責的客戶
    if (create ? !can(a, 'vp') : !(await clientAccess(a, db, name))) return json({ error: '只能調整自己負責的客戶，請找主管' }, 403);
    const patch = {};
    if (b.tier !== undefined) {
      patch.tier = oneOf(b.tier, TIERS, null);
      if (!patch.tier) return json({ error: '分級需為 key／prospect／review' }, 400);
    }
    if (b.industry !== undefined) patch.industry = clean(b.industry, 20) || null;
    if (b.memo !== undefined) patch.memo = cleanText(b.memo, 500) || null;
    if (!create && !Object.keys(patch).length) return json({ error: '沒有要更新的欄位' }, 400);
    const r = await db.setClientMeta(name, patch, me, { create, audit: db.auditIfChangedStmt(me, 'client.meta', name, { tier: patch.tier ?? null, create }) });
    if (r === 'exists') return json({ error: '已有同名客戶' }, 409);
    return json({ ok: true, meta: await db.getClientMeta(name) });
  }
  // 客戶×業務總表：誰負責哪些客戶、每家客戶的提案與競媒廣編、每位業務近 30 天看了哪些客戶
  if (p === '/api/assignments' && m === 'GET') {
    const [ctx, assigns, meta, users, st] = await Promise.all([db.loadContext(), db.assignments(), db.clientMeta(), db.listUsers(), db.assignStats()]);
    const clients = [];
    const seen = new Set();
    for (const ind of ctx.clients.industries || []) for (const c of ind.clients) if (!seen.has(c.name)) seen.add(c.name), clients.push({ name: c.name, industry: ind.name });
    // 指派過但不在判定名單上的客戶（例如學校、醫院）也要列出
    for (const x of [...assigns.map((r) => r.client), ...meta.map((r) => r.name)]) if (!seen.has(x)) seen.add(x), clients.push({ name: x, industry: null });
    const tier = Object.fromEntries(meta.map((r) => [r.name, r.tier]));
    const metaInd = Object.fromEntries(meta.map((r) => [r.name, r.industry]));
    const ads = Object.fromEntries(st.ads.map((r) => [r.client, r]));
    // 總經理、系統管理員看全部；副總經理看全部客戶，但只看得到本部門業務的指派與數字；業務只看指派給自己的客戶
    const scope = await scopeOf(a, db);
    const inScope = (e) => !scope || scope.includes(e);
    const all = can(a, 'vp');
    const mine = new Set(assigns.filter((r) => r.user_email === me).map((r) => r.client));
    const visible = all ? clients : clients.filter((c) => mine.has(c.name));
    return json({
      canAssign: all,
      scope: !scope ? 'all' : all ? 'dept' : 'mine',
      dept: a.dept || null,
      users: users.filter((u) => u.status === 'active' && u.role !== 'admin' && inScope(u.email)).map(({ email, name, role, dept }) => ({ email, name, role, dept })),
      clients: visible.map((c) => ({
        ...c,
        industry: c.industry || metaInd[c.name] || null,
        tier: tier[c.name] || 'review',
        assignees: assigns.filter((r) => r.client === c.name && inScope(r.user_email)).map((r) => ({ email: r.user_email, role: r.role, by: r.assigned_by, at: r.assigned_at })),
        // 有指派給所轄範圍以外的人（副總經理看得到「其他部門也在跟」，但看不到是誰）
        othersAssigned: assigns.some((r) => r.client === c.name && !inScope(r.user_email)),
        ads90: ads[c.name]?.n || 0,
        lastAd: ads[c.name]?.last || null,
        proposals: st.proposals.filter((r) => r.client === c.name && inScope(r.owner)).reduce((n, r) => n + r.n, 0),
        openProposals: st.proposals.filter((r) => r.client === c.name && inScope(r.owner)).reduce((n, r) => n + r.open, 0),
      })),
      // 每位業務對每家客戶：近 30 天開啟次數與最後一次、提案數（給總表格子用）
      views: st.views.filter((r) => inScope(r.user_email)),
      proposalsByOwner: st.proposals.filter((r) => inScope(r.owner)),
    });
  }
  if (p === '/api/assign' && m === 'POST') {
    if (!can(a, 'vp')) return forbid('vp');
    const b = await readJson(req);
    const client = clean(b.client, 40);
    const email = cleanEmail(b.email);
    const role = b.role == null || b.role === '' ? null : oneOf(b.role, ['lead', 'support'], undefined);
    if (!client || !email || role === undefined) return json({ error: '需要客戶、業務 email 與角色（lead／support，空白為取消）' }, 400);
    const u = await db.getUser(email);
    if (role && (!u || u.status !== 'active')) return json({ error: '這位同仁沒有啟用中的帳號' }, 400);
    // 副總經理只能指派（或取消）本部門的業務
    const scope = await scopeOf(a, db);
    if (scope && !scope.includes(email)) return json({ error: '只能指派給本部門的同仁' }, 403);
    // 設主責會把原主責改為協同；原主責在其他部門時，副總經理不能動到他（檢查與寫入在同一個交易）
    const ok = await db.setAssign(client, email, role, me, { scope, audit: db.auditIfChangedStmt(me, role ? 'client.assign' : 'client.unassign', client, { email, role }) });
    if (!ok && role === 'lead') return json({ error: '這家客戶的主責在其他部門，請總經理或系統管理員調整' }, 409);
    const after = (await db.assignments()).filter((r) => r.client === client && (!scope || scope.includes(r.user_email)));
    return json({ ok: true, assignees: after.map((r) => ({ email: r.user_email, role: r.role, by: r.assigned_by, at: r.assigned_at })) });
  }

  // 客戶研究室：相關文章、檔期、提案、我的筆記
  if (p === '/api/client' && m === 'GET') {
    const name = clean(url.searchParams.get('name'), 40);
    if (!name) return json({ error: '缺少 name' }, 400);
    const ctx = await db.loadContext();
    let entry = null;
    let industry = null;
    for (const ind of ctx.clients.industries || []) {
      const c = ind.clients.find((x) => x.name === name);
      if (c) (entry = c), (industry = ind.name);
    }
    const aliases = entry?.aliases || [];
    const scope = await scopeOf(a, db);
    const [articles, camp, proposals, notes, meta, assigns] = await Promise.all([
      db.clientArticles(name, aliases),
      db.ledgerForCampaigns({ advertiser: name }),
      db.proposals({ client: name, owners: scope }),
      db.notes(name, scope),
      db.clientMeta(),
      db.assignments(),
    ]);
    const [c] = campaignsByAdvertiser(camp);
    const access = await clientAccess(a, db, name);
    const row = meta.find((x) => x.name === name) || null;
    return json({
      name,
      industry: industry || row?.industry || null,
      aliases,
      inList: !!entry,
      // 不負責這家客戶的業務看不到備註
      meta: access ? row : publicMeta(row),
      canEdit: !!access,
      assignees: assigns.filter((r) => r.client === name && (!scope || scope.includes(r.user_email))).map((r) => ({ email: r.user_email, role: r.role })),
      articles,
      campaigns: c?.campaigns || [],
      proposals,
      notes,
      names: Object.fromEntries(SOURCE_IDS.map((s) => [s, SETTINGS.sources[s].name])),
    });
  }

  // 提案機會：業務只看得到、改得到自己的；副總經理是本部門；總經理與系統管理員全部
  if (p === '/api/proposals' && m === 'GET') return json(await db.proposals({ client: clean(url.searchParams.get('client'), 40) || null, owners: await scopeOf(a, db) }));
  // 只改狀態（看板拖放用）：帶讀到的 updated_at，別人先改過回 409，不會蓋掉其他欄位
  if (p === '/api/proposals/status' && m === 'POST') {
    const b = await readJson(req);
    const id = clean(b.id, 60);
    const status = oneOf(b.status, PROPOSAL_STATUS, null);
    const version = clean(b.updated_at ?? b.version, 40);
    if (!id || !status || !version) return json({ error: '需要 id、status 與 updated_at' }, 400);
    const prev = await db.proposal(id);
    if (!prev) return json({ error: '找不到這個提案' }, 404);
    const scope = await scopeOf(a, db);
    if (scope && !scope.includes(prev.owner)) return json({ error: '沒有權限修改這個提案' }, 403);
    if (!(await db.setProposalStatus(id, status, version, me, db.auditIfChangedStmt(me, 'proposal.update', id, { status, from: prev.status }))))
      return json({ error: '這個提案剛被其他人修改，請重新整理', proposal: await db.proposal(id) }, 409);
    return json({ ok: true, proposal: await db.proposal(id) });
  }
  if (p === '/api/proposals' && m === 'POST') {
    const b = await readJson(req);
    const id = clean(b.id, 60);
    const prev = id ? await db.proposal(id) : null;
    if (id && !prev) return json({ error: '找不到這個提案' }, 404);
    if (prev && prev.owner !== me) {
      const scope = await scopeOf(a, db);
      if (scope && !scope.includes(prev.owner)) return json({ error: '找不到這個提案' }, 404);
    }
    if (b.delete) {
      if (!prev) return json({ error: '缺少 id' }, 400);
      await db.deleteProposal(id);
      await db.audit(me, 'proposal.delete', id, { title: prev.title });
      return json({ ok: true });
    }
    const title = clean(b.title, 120);
    if (!title) return json({ error: '提案需要標題' }, 400);
    // 新增，或把提案改掛到另一家客戶時才檢查（客戶後來換人負責，原提案仍可編輯）
    const nextClient = clean(b.client, 40) || null;
    // 修改既有提案要帶讀到的 updated_at，別人先改過（例如拖放改了狀態）回 409，不會蓋掉
    const version = clean(b.updated_at, 40);
    if (prev && !version) return json({ error: '修改提案需要 updated_at' }, 400);
    if (prev && version !== prev.updated_at) return json({ error: '這個提案剛被其他人修改，請重新整理', proposal: prev }, 409);
    if ((!prev || nextClient !== prev.client) && !(await clientWritable(a, db, nextClient))) return notYours();
    const sources = (Array.isArray(b.sources) ? b.sources : []).slice(0, 20).map((x) => ({ title: clean(x?.title, 200), url: cleanUrl(x?.url), articleId: clean(x?.articleId, 300) || null })).filter((x) => x.url);
    const row = {
      id: prev?.id || newId(),
      title,
      client: clean(b.client, 40) || null,
      industry: clean(b.industry, 20) || null,
      angle: cleanText(b.angle, 2000) || null,
      next_step: cleanText(b.next_step, 500) || null,
      status: oneOf(b.status, PROPOSAL_STATUS, prev?.status || 'idea'),
      due: cleanDay(b.due),
      owner: prev?.owner || me,
      visibility: 'team',
      sources,
    };
    const saved = await db.putProposal(row, me, { version: prev ? version : null, audit: db.auditIfChangedStmt(me, prev ? 'proposal.update' : 'proposal.add', row.id, { title, status: row.status }) });
    if (!saved) return json({ error: '這個提案剛被其他人修改，請重新整理', proposal: await db.proposal(row.id) }, 409);
    return json({ ok: true, proposal: await db.proposal(row.id) });
  }

  // 頁面事件：使用者真的打開某一頁才記（首頁預載的資料 API 不算瀏覽）
  if (p === '/api/event' && m === 'POST') {
    const b = await readJson(req, 2000);
    const action = typeof b.page === 'string' ? PAGE_EVENTS.get(b.page) : undefined;
    if (!action) return json({ error: '不支援的頁面' }, 400);
    // 同一人同一頁 60 秒內只記一次
    const key = `${me}|${action}`;
    const t = Date.now();
    if (a.via !== 'token' && !(t - (pageSeen.get(key) || 0) < 60e3)) {
      await db.audit(me, action, null, null);
      // 寫入成功才記時間，失敗時下一次還會再寫
      if (pageSeen.size > 2000) pageSeen.clear();
      pageSeen.set(key, t);
    }
    return json({ ok: true });
  }

  // 客戶筆記：業務只看得到自己的；副總經理看本部門、總經理與系統管理員看全部（唯讀）。每人只能改自己的
  if (p === '/api/notes' && m === 'GET') {
    const client = clean(url.searchParams.get('client'), 40);
    const scope = await scopeOf(a, db);
    return json(client ? await db.notes(client, scope) : await db.noteCounts(scope));
  }
  if (p === '/api/notes' && m === 'POST') {
    const b = await readJson(req);
    if (b.delete) {
      const ok = !!(await db.deleteNote(clean(b.id, 60), me));
      if (ok) await db.audit(me, 'note.delete', clean(b.client, 40) || null, null);
      return json({ ok });
    }
    const client = clean(b.client, 40);
    const body = cleanText(b.body, 5000);
    if (!client || !body) return json({ error: '需要客戶與內容' }, 400);
    // id 先正規化，授權、寫入、紀錄共用同一個值
    const noteId = clean(b.id, 60) || null;
    if (!noteId && !(await clientWritable(a, db, client))) return notYours();
    const id = await db.putNote({ id: noteId, client, body }, me);
    if (!id) return json({ error: '找不到這則筆記' }, 404);
    // 只記動作與客戶，不記筆記內容（筆記只有本人看得到）
    await db.audit(me, noteId ? 'note.update' : 'note.add', client, null);
    return json({ ok: true, id });
  }

  return null;
}

async function api(req, env, url, a) {
  const db = new DB(env.DB);
  const p = url.pathname;
  const m = req.method;
  const radar = await radarApi(req, env, url, { json, readJson, user: a });
  if (radar) return radar;
  const team = await teamApi(req, env, url, a, db);
  if (team) return team;
  // 以下為改版前的端點；會改到全隊資料的操作要編輯或管理者權限
  const ADMIN_ONLY = ['/api/clients', '/api/reclassify', '/api/scan', '/api/finalize', '/api/backfill', '/api/notify/test'];
  if (m === 'POST' && ADMIN_ONLY.includes(p) && !can(a, 'admin')) return forbid('admin');
  if (m === 'POST' && p === '/api/author' && !can(a, 'sales')) return forbid('sales');
  if (p === '/api/export' && m === 'GET') await db.audit(a.user, 'export.saved', null, { format: url.searchParams.get('format') || 'text' });
  if (p === '/api/stats.csv' && m === 'GET') await db.audit(a.user, 'export.stats', null, { from: url.searchParams.get('from'), to: url.searchParams.get('to') });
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
  if (p === '/api/saved' && m === 'GET') return json(await db.saved(a.user));
  if (p === '/api/save' && m === 'POST') {
    const b = await readJson(req);
    if (!b || typeof b !== 'object' || Array.isArray(b)) return json({ error: '格式不正確' }, 400);
    const id = clean(b.id, 300);
    if (!id) return json({ error: '缺少 id' }, 400);
    await db.save(a.user, id, b.action === 'remove');
    await db.audit(a.user, b.action === 'remove' ? 'save.remove' : 'save.add', id, null);
    return json({ ok: true });
  }
  if (p === '/api/author' && m === 'POST') {
    const b = await readJson(req);
    const name = clean(b.name, 60);
    if (!name || !['journalist', 'sponsored', 'reset'].includes(b.status)) return json({ error: '需要 name 與 status（journalist／sponsored／reset）' }, 400);
    await db.setAuthor(name, b.status);
    await db.audit(a.user, 'author', name, { status: b.status });
    return json({ ok: true, reclassified: await reclassifyAuthor(env, name) });
  }
  if (p === '/api/clients' && m === 'GET') return json((await db.loadContext()).clients);
  if (p === '/api/clients' && m === 'POST') {
    const b = await readJson(req, 500000);
    const err = validateClients(b);
    if (err) return json({ error: err }, 400);
    await db.setState('clients', b);
    await db.audit(a.user, 'clients.save', null, { industries: b.industries.length, clients: b.industries.reduce((n, i) => n + i.clients.length, 0) });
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
    // 摘要不帶整份文章，只帶最新一篇的連結，讓「最近檔期」可直接開原文
    const newest = (arts = []) => arts.reduce((b, x) => (!b || String(x.day || '') > String(b.day || '') ? x : b), null);
    return json({ since, advertisers: list.map((a) => ({ ...a, campaigns: a.campaigns.map(({ articles, ...c }) => ({ ...c, url: newest(articles)?.url || null })) })) });
  }
  // 總覽儀表板：近 days 天（7／30／90）的廣編量、趨勢、各家、廣告主與產業
  if (p === '/api/dashboard' && m === 'GET') {
    // 頂欄期間選擇器帶 from／to（最長 400 天）；否則用 days（7／30／90）
    let range;
    if (url.searchParams.has('from')) {
      const r = parseRange(url.searchParams.get('from'), url.searchParams.get('to'));
      if (r.error) return json({ error: r.error }, 400);
      range = rangeBetween(r.from, r.to);
    } else {
      const days = [7, 30, 90].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
      range = dashRange(days);
    }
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
    await db.audit(a.user, 'scan', null, { only });
    return json({ ok: true, queued: await startScan(env, only?.length ? only : null) });
  }
  // 回補（settings.backfill.days，目前 60 天）與編號待補清單（管理員）：GET 看進度、被擋紀錄、一直抓不到的編號；POST {action: start|stop|resume, sources}
  if (p === '/api/backfill' && m === 'GET') {
    if (!can(a, 'admin')) return forbid('admin');
    return json({ backfill: await backfillStatus(env), probes: await probeSummary(env.DB) });
  }
  if (p === '/api/backfill' && m === 'POST') {
    const b = await readJson(req);
    const action = oneOf(b.action, ['start', 'stop', 'resume'], null);
    if (!action) return json({ error: '需要 action（start／stop／resume）' }, 400);
    const sources = Array.isArray(b.sources) ? b.sources.filter((s) => BACKFILL_SOURCES.includes(s)) : BACKFILL_SOURCES;
    await db.audit(a.user, 'backfill', null, { action, sources, force: b.force === true });
    return json({ ok: true, status: await controlBackfill(env, action, sources, { force: b.force === true }) });
  }
  // 通知測試（管理員）：Slack 與 Email 各送一次測試摘要；10 分鐘最多一次
  if (p === '/api/notify/test' && m === 'POST') {
    await readJson(req);
    const last = (await db.getState('notify-test'))?.at || 0;
    if (Date.now() - last < 600e3) return json({ error: '10 分鐘內已測試過' }, 429);
    await db.setState('notify-test', { at: Date.now() });
    const out = await testDigest(env);
    await db.audit(a.user, 'notify.test', null, out.result);
    return json(out);
  }
  if (p === '/api/finalize' && m === 'POST') {
    await readJson(req);
    return json(await finalize(env));
  }
  if (p === '/api/export' && m === 'GET') {
    const rows = await db.saved(a.user);
    const fmt = url.searchParams.get('format');
    if (fmt === 'csv') {
      const esc = csvCell;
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
// 業務以上可更正判定；副總經理以上可看更正說明與更正清單
const mayCorrect = (a) => can(a, 'sales');
const mayManage = (a) => can(a, 'vp');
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
    // 外來標題可能以 = + - @ 開頭：csvCell 會加單引號，避免試算表當成公式執行
    const head = ['媒體', '判定', '日期', '標題', '作者', '廣告主', '產業', '提及客戶', '判定依據', '人工更正', '網址'];
    const body = all.map((r) =>
      [names[r.source], VERDICT_LABEL[r.verdict], r.date?.slice(0, 10), r.title, r.author, r.advertisers.map((x) => x.name).join('、'), r.industries.join('、'), r.clients.join('、'), r.reasons.join('；'), r.override ? r.override.by : '', r.url]
        .map(csvCell)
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
    if (b.clear === true) {
      await db.clearOverride(id);
      await db.audit(a.user, 'override.clear', id, null);
    }
    else {
      const verdict = b.verdict == null || b.verdict === '' ? null : VERDICTS.includes(b.verdict) ? b.verdict : undefined;
      if (verdict === undefined) return json({ error: '判定值不正確' }, 400);
      const advertiser = splitAdvertisers(clean(b.advertiser, 200)).join('、') || null;
      if (!verdict && !advertiser) return json({ error: '請選擇正確判定或填入廣告主' }, 400);
      // 沒帶 note 表示沿用資料庫當下的說明
      await db.setOverride(id, { verdict, advertiser, note: clean(b.note, 200) || null, keepNote: b.note === undefined }, a.user);
      await db.audit(a.user, 'override.set', id, { verdict, advertiser, ...(b.note === undefined ? {} : { note: clean(b.note, 200) || null }), was: art.verdict });
    }
    // 立即重判這一篇（帳本、全文索引一起更新）；之後的掃描與全庫重判也會沿用
    await reclassifyIds(env, [id]);
    const [r] = (await db.search({ ...parseFilters(new URLSearchParams(), SOURCE_IDS), idEq: id }, parseQuery(''), { facets: false, count: false })).items;
    return json({ ok: true, article: redact(r || (await db.articleById(id)), a) });
  }
  return json({ error: 'method not allowed' }, 405);
}

// 瀏覽紀錄：只記「使用者主動做的事」（開啟系統、搜尋、看客戶、看報表、匯出），不記畫面內的輔助請求
// 會回機密或管理資料的讀取端點：不用 30 秒帳號快取，降級或停用後立即生效
const FRESH_PATHS = new Set(['/api/users', '/api/audit', '/api/audit.csv', '/api/usage', '/api/assignments', '/api/client', '/api/client-meta', '/api/proposals', '/api/notes']);
const VIEW_ACTIONS = {
  '/api/me': 'view.open',
  // 搜尋與產業雷達由各自的功能上線後也會落在這裡（路徑相同就會自動記）
  '/api/search': 'view.search',
  '/api/search.csv': 'export.search',
  '/api/client': 'view.client',
  '/api/dashboard': 'view.dashboard',
  '/api/advertisers': 'view.advertisers',
  '/api/advertiser': 'view.advertiser',
  '/api/stats': 'view.stats',
  '/api/usage': 'view.usage',
};
const VIEW_KEYS = ['q', 'source', 'verdict', 'industry', 'client', 'advertiser', 'author', 'from', 'to', 'name', 'days', 'page'];
async function logView(env, a, url) {
  const action = VIEW_ACTIONS[url.pathname];
  if (!action || a.via === 'token') return;
  // 搜尋翻頁不重複記
  if (action === 'view.search' && Number(url.searchParams.get('page') || 1) > 1) return;
  const detail = {};
  for (const k of VIEW_KEYS) if (url.searchParams.get(k)) detail[k] = url.searchParams.get(k).slice(0, 100);
  try {
    await new DB(env.DB).audit(a.user, action, detail.q || detail.name || detail.client || null, Object.keys(detail).length ? detail : null);
  } catch (e) {
    console.warn('使用紀錄寫入失敗', e);
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    // robots.txt 不需登入也回「全站禁止」；其他路徑一律先登入
    if (url.pathname === '/robots.txt') return text('User-agent: *\nDisallow: /\n');
    if (!url.pathname.startsWith('/api/')) {
      // 儀表板本身也要登入才看得到：靜態檔一律先過這裡（wrangler.jsonc run_worker_first: true）
      const a = await authenticatePage(req, env);
      if (!a.user) return deniedPage(a);
      const res = env.ASSETS ? await env.ASSETS.fetch(req) : text('not found', 404);
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(PAGE_HEADERS)) out.headers.set(k, v);
      return out;
    }
    // 寫入與帳號管理一律重查帳號，停用或降級立即生效；一般讀取用 30 秒快取
    const a = await authenticate(req, env, { fresh: req.method !== 'GET' || FRESH_PATHS.has(url.pathname) });
    if (!a.user) return json({ error: a.error }, a.status);
    try {
      let res;
      if (url.pathname === '/api/me' && req.method === 'GET') {
        if (a.via === 'access') await new DB(env.DB).touchUser(a.user).catch((e) => console.warn('last_seen 寫入失敗', e));
        res = json({ user: a.user, name: a.name || '', role: a.role, dept: a.dept || null, via: a.via });
      } else res = (await searchApi(req, env, url, a)) || (await api(req, env, url, a));
      // 只記成功的瀏覽；403、404 不算
      if (req.method === 'GET' && res.ok) ctx?.waitUntil?.(logView(env, a, url));
      return res;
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
    else {
      ctx.waitUntil(startScan(env));
      // 回補：第一次自動開始；鏈斷了接上、暫停到期續跑（實際讀取只在 backfill.hours 時段）
      ctx.waitUntil(controlBackfill(env, 'ensure'));
    }
  },

  async queue(batch, env) {
    // 重試後仍失敗的訊息：寫進執行紀錄與健康警示，不重跑
    if (batch.queue === DLQ) {
      await recordDeadLetters(env, batch.messages);
      for (const msg of batch.messages) msg.ack();
      return;
    }
    for (const msg of batch.messages) {
      try {
        if (msg.body.type === 'discover') await handleDiscover(env, msg.body);
        else if (msg.body.type === 'fetch') await handleFetch(env, msg.body);
        else if (msg.body.type === 'reclassify') await handleReclassify(env, msg.body);
        else if (msg.body.type === 'backfill') await handleBackfill(env, msg.body);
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
