// Worker 進入點：HTTP（儀表板 API）、cron（每日掃描與收尾）、佇列（分塊抓取）。
import { authenticate, authenticatePage, can, forgetUser, ROLES } from './auth.js';
import { DB, newId } from './db.js';
import { startScan, handleDiscover, handleFetch, reclassifyAuthor, reclassifyIds, makeRuntime, startReclassify, handleReclassify } from './pipeline.js';
import { parseQuery, parseFilters } from './core/search.js';
import { summarizeAdvertisers } from './core/advertisers.js';
import { summarizeStats, parseRange, statsCsv } from './core/stats.js';
import { campaignsByAdvertiser } from './core/campaigns.js';
import { buildDashboard, dashRange, timelineCampaigns } from './core/dashboard.js';
import { finalize, summary, overview } from './report.js';
import SETTINGS from '../config/settings.json' with { type: 'json' };
import { validateClients, clean, cleanDay, cleanUrl, cleanText, cleanEmail, oneOf, strList } from './validate.js';

const SEC = {
  'x-content-type-options': 'nosniff',
  // 禁止所有搜尋引擎與爬蟲：每個回應都帶，連 API、錯誤頁也一樣
  'x-robots-tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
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
  'x-robots-tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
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

const forbid = (need) => json({ error: `需要${{ admin: '管理員', gm: '總經理', vp: '副總經理以上', sales: '登入' }[need]}權限` }, 403);

/**
 * 看得到誰的資料（客戶指派、提案、筆記、使用統計）：
 *   null＝全部（總經理、管理員、API token）；副總經理＝本部門所有人＋自己；業務＝自己
 */
async function scopeOf(a, db) {
  if (a.via === 'token' || can(a, 'gm')) return null;
  if (a.role === 'vp' && a.dept) return [...new Set([a.user, ...(await db.listUsers()).filter((u) => u.dept === a.dept).map((u) => u.email)])];
  return [a.user];
}
const PROPOSAL_STATUS = ['idea', 'researching', 'pitched', 'won', 'lost', 'dropped'];
const INTEL_KINDS = ['official', 'news', 'event', 'partnership', 'other'];
const TIERS = ['key', 'prospect', 'review'];

/** 多人使用版的新端點：搜尋、帳號、提案、筆記、情報、人工更正、客戶分級 */
async function teamApi(req, env, url, a, db) {
  const p = url.pathname;
  const m = req.method;
  const me = a.user;

  if (p === '/api/search' && m === 'GET') {
    const f = parseFilters(url.searchParams, SOURCE_IDS);
    const q = parseQuery(f.q);
    const r = await db.search(f, q);
    return json({ ...r, page: f.page, size: f.size, terms: q.terms, names: Object.fromEntries(SOURCE_IDS.map((s) => [s, SETTINGS.sources[s].name])), indexed: await db.ftsCount() });
  }
  if (p === '/api/search.csv' && m === 'GET') {
    const f = { ...parseFilters(url.searchParams, SOURCE_IDS), page: 1, size: 200 };
    const q = parseQuery(f.q);
    const all = [];
    for (let page = 1; page <= 10; page++) {
      const r = await db.search({ ...f, page }, q);
      all.push(...r.items);
      if (r.items.length < f.size) break;
    }
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['媒體', '判定', '日期', '標題', '作者', '廣告主', '產業', '客戶', '判定依據', '網址'];
    const LBL = { sponsored: '確定廣編', exec: '高層專訪', suspect: '疑似廣編', editorial: '一般報導' };
    const body = all.map((r) =>
      [SETTINGS.sources[r.source]?.name, LBL[r.verdict], r.date?.slice(0, 10), r.title, r.author, r.advertisers.map((x) => x.name).join('、'), r.industries.join('、'), r.clients.join('、'), r.reasons.join('；'), r.url].map(esc).join(',')
    );
    return new Response('\ufeff' + [head.join(','), ...body].join('\n'), {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="media-watch-search.csv"', ...SEC },
    });
  }

  // 人工更正：判定與廣告主。清除時回到規則判定
  if (p === '/api/override' && m === 'POST') {
    if (!can(a, 'sales')) return forbid('sales');
    const b = await readJson(req);
    const id = clean(b.id, 300);
    const art = id && (await db.articleById(id));
    if (!art) return json({ error: '找不到文章' }, 404);
    if (b.clear) {
      await db.clearOverride(id);
      await db.audit(me, 'override.clear', id, { title: art.title });
    } else {
      const verdict = b.verdict == null || b.verdict === '' ? null : oneOf(b.verdict, ['sponsored', 'exec', 'suspect', 'editorial'], undefined);
      if (verdict === undefined) return json({ error: '判定值不正確' }, 400);
      const advertiser = clean(b.advertiser, 60) || null;
      if (!verdict && !advertiser) return json({ error: '需要判定或廣告主' }, 400);
      await db.setOverride(id, { verdict, advertiser, note: clean(b.note, 200) || null }, me);
      await db.audit(me, 'override.set', id, { title: art.title, from: art.verdict, verdict, advertiser });
    }
    await reclassifyIds(env, [id]);
    return json({ ok: true, article: await db.articleById(id) });
  }

  // 帳號
  if (p === '/api/users' && m === 'GET') {
    const [users, depts, scope] = await Promise.all([db.listUsers(), db.departments(), scopeOf(a, db)]);
    // 管理員看完整資料；其他人只看得到所轄範圍內同仁的名字、角色、部門（指派客戶用）
    const list = can(a, 'admin') ? users : users.filter((u) => u.status === 'active' && (!scope || scope.includes(u.email))).map(({ email, name, role, dept }) => ({ email, name, role, dept }));
    return json({ users: list, departments: depts });
  }
  if (p === '/api/users' && m === 'POST') {
    if (!can(a, 'admin')) return forbid('admin');
    const b = await readJson(req);
    if (b.addDepartment) {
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
    if (!role) return json({ error: '角色需為管理員、總經理、副總經理或業務' }, 400);
    const depts = await db.departments();
    const dept = b.dept ? oneOf(clean(b.dept, 20), depts, undefined) : null;
    if (dept === undefined) return json({ error: '部門不存在，先新增部門' }, 400);
    if (role === 'vp' && !dept) return json({ error: '副總經理需要指定部門' }, 400);
    const owners = String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map((x) => x.trim());
    if (owners.includes(email) && (role !== 'admin' || status !== 'active')) return json({ error: '系統擁有者（ADMIN_EMAILS）不能降級或停用' }, 400);
    const before = await db.getUser(email);
    if (before?.role === 'admin' && before.status === 'active' && (role !== 'admin' || status !== 'active') && (await db.countAdmins()) <= 1) return json({ error: '至少要保留一位管理員' }, 400);
    await db.putUser({ email, name: clean(b.name, 40), role, dept, status }, me);
    forgetUser(email);
    await db.audit(me, before ? 'user.update' : 'user.add', email, { role, dept, status, before: before && { role: before.role, dept: before.dept, status: before.status } });
    return json({ ok: true, users: await db.listUsers() });
  }
  // 逐筆操作紀錄（行為＋時間）：只有管理者看得到；可依人、天數、只看異動篩選
  if (p === '/api/audit' && m === 'GET') {
    if (!can(a, 'admin')) return forbid('admin');
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 365);
    return json(
      await db.auditLog({
        user: cleanEmail(url.searchParams.get('user')),
        days,
        changesOnly: url.searchParams.get('changes') === '1',
        limit: Math.min(Number(url.searchParams.get('limit')) || 500, 2000),
      })
    );
  }
  // 使用統計（每人各類行為次數、使用天數、最後使用）：主管與管理者
  if (p === '/api/usage' && m === 'GET') {
    if (!can(a, 'vp')) return forbid('vp');
    const days = [7, 30, 90].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
    const scope = await scopeOf(a, db);
    return json({ ...(await db.usage(days, scope)), scope: scope ? (a.dept ? `${a.dept}部門` : '自己') : '全部', canSeeLog: can(a, 'admin') });
  }

  // 客戶分級、負責人
  if (p === '/api/client-meta' && m === 'GET') return json(await db.clientMeta());
  if (p === '/api/client-meta' && m === 'POST') {
    if (!can(a, 'sales')) return forbid('sales');
    const b = await readJson(req);
    const name = clean(b.name, 40);
    const tier = oneOf(b.tier, TIERS, null);
    if (!name || !tier) return json({ error: '需要客戶名稱與分級（key／prospect／review）' }, 400);
    await db.setClientMeta(name, { tier, industry: clean(b.industry, 20) || null, memo: cleanText(b.memo, 500) || null }, me);
    await db.audit(me, 'client.meta', name, { tier });
    return json({ ok: true });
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
    // 總經理、管理員看全部；副總經理看全部客戶，但只看得到本部門業務的指派與數字；業務只看指派給自己的客戶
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
    await db.setAssign(client, email, role, me);
    await db.audit(me, role ? 'client.assign' : 'client.unassign', client, { email, role });
    return json({ ok: true, assignees: (await db.assignments()).filter((r) => r.client === client) });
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
    const [articles, camp, proposals, notes, intel, meta, assigns] = await Promise.all([
      db.clientArticles(name, aliases),
      db.ledgerForCampaigns({ advertiser: name }),
      db.proposals({ client: name, owners: scope }),
      db.notes(name, scope),
      db.intel({ client: name, limit: 50 }),
      db.clientMeta(),
      db.assignments(),
    ]);
    const [c] = campaignsByAdvertiser(camp);
    return json({
      name,
      industry: industry || meta.find((x) => x.name === name)?.industry || null,
      aliases,
      inList: !!entry,
      meta: meta.find((x) => x.name === name) || null,
      assignees: assigns.filter((r) => r.client === name && (!scope || scope.includes(r.user_email))).map((r) => ({ email: r.user_email, role: r.role })),
      articles,
      campaigns: c?.campaigns || [],
      proposals,
      notes,
      intel,
      names: Object.fromEntries(SOURCE_IDS.map((s) => [s, SETTINGS.sources[s].name])),
    });
  }

  // 提案機會：業務只看得到、改得到自己的；副總經理是本部門；總經理與管理員全部
  if (p === '/api/proposals' && m === 'GET') return json(await db.proposals({ client: clean(url.searchParams.get('client'), 40) || null, owners: await scopeOf(a, db) }));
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
    await db.putProposal(row, me);
    await db.audit(me, prev ? 'proposal.update' : 'proposal.add', row.id, { title, status: row.status });
    return json({ ok: true, proposal: await db.proposal(row.id) });
  }

  // 客戶筆記：業務只看得到自己的；副總經理看本部門、總經理與管理員看全部（唯讀）。每人只能改自己的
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
    const id = await db.putNote({ id: clean(b.id, 60) || null, client, body }, me);
    if (!id) return json({ error: '找不到這則筆記' }, 404);
    // 只記動作與客戶，不記筆記內容（筆記只有本人看得到）
    await db.audit(me, b.id ? 'note.update' : 'note.add', client, null);
    return json({ ok: true, id });
  }

  // 團隊情報
  if (p === '/api/intel' && m === 'GET') return json(await db.intel({ industry: clean(url.searchParams.get('industry'), 20) || null, client: clean(url.searchParams.get('client'), 40) || null }));
  if (p === '/api/intel' && m === 'POST') {
    if (!can(a, 'sales')) return forbid('sales');
    const b = await readJson(req);
    const id = clean(b.id, 60);
    const prev = id ? await db.intelById(id) : null;
    if (id && !prev) return json({ error: '找不到這則情報' }, 404);
    if (b.delete) {
      if (!prev) return json({ error: '缺少 id' }, 400);
      if (prev.created_by !== me && !can(a, 'admin')) return json({ error: '只有建立者或管理者能刪除' }, 403);
      await db.deleteIntel(id);
      await db.audit(me, 'intel.delete', id, { title: prev.title });
      return json({ ok: true });
    }
    const title = clean(b.title, 200);
    if (!title) return json({ error: '情報需要標題' }, 400);
    const url2 = cleanUrl(b.url);
    if (b.url && !url2) return json({ error: '來源網址需為 https' }, 400);
    const row = {
      id: prev?.id || newId(),
      industry: clean(b.industry, 20) || null,
      clients: strList(b.clients, 10, 40),
      kind: oneOf(b.kind, INTEL_KINDS, 'news'),
      title,
      url: url2,
      date: cleanDay(b.date),
      facts: cleanText(b.facts, 3000) || null,
      inference: cleanText(b.inference, 2000) || null,
      angle: cleanText(b.angle, 2000) || null,
    };
    await db.putIntel(row, me);
    await db.audit(me, prev ? 'intel.update' : 'intel.add', row.id, { title });
    return json({ ok: true, intel: await db.intelById(row.id) });
  }
  // 產業雷達：各產業近 days 天的競媒議題（客戶、媒體、判定分布與代表文章）
  if (p === '/api/industry' && m === 'GET') {
    const days = [7, 30, 90].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
    const rows = await db.hits({ days, limit: 3000 });
    const by = new Map();
    for (const h of rows) {
      if (h.verdict === 'editorial' && !h.clients.length) continue;
      for (const ind of h.industries.length ? h.industries : ['未分類']) {
        let g = by.get(ind);
        if (!g) by.set(ind, (g = { industry: ind, n: 0, clients: {}, sources: {}, verdicts: {}, top: [] }));
        g.n++;
        for (const c of h.clients) g.clients[c] = (g.clients[c] || 0) + 1;
        g.sources[h.source] = (g.sources[h.source] || 0) + 1;
        g.verdicts[h.verdict] = (g.verdicts[h.verdict] || 0) + 1;
        if (g.top.length < 5) g.top.push({ id: h.id, title: h.title, url: h.url, source: h.source, verdict: h.verdict, date: h.date });
      }
    }
    return json({ days, industries: [...by.values()].sort((x, y) => y.n - x.n), names: Object.fromEntries(SOURCE_IDS.map((s) => [s, SETTINGS.sources[s].name])) });
  }
  return null;
}

async function api(req, env, url, a) {
  const db = new DB(env.DB);
  const p = url.pathname;
  const m = req.method;
  const team = await teamApi(req, env, url, a, db);
  if (team) return team;
  // 以下為改版前的端點；會改到全隊資料的操作要編輯或管理者權限
  const ADMIN_ONLY = ['/api/clients', '/api/reclassify', '/api/scan', '/api/finalize'];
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
    await db.audit(a.user, 'scan', null, { only });
    return json({ ok: true, queued: await startScan(env, only?.length ? only : null) });
  }
  if (p === '/api/finalize' && m === 'POST') {
    await readJson(req);
    return json(await finalize(env));
  }
  if (p === '/api/export' && m === 'GET') {
    const rows = await db.saved(a.user);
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

// 瀏覽紀錄：只記「使用者主動做的事」（開啟系統、搜尋、看客戶、看報表、匯出），不記畫面內的輔助請求
const VIEW_ACTIONS = {
  '/api/me': 'view.open',
  '/api/search': 'view.search',
  '/api/search.csv': 'export.search',
  '/api/client': 'view.client',
  '/api/industry': 'view.industry',
  '/api/dashboard': 'view.dashboard',
  '/api/advertisers': 'view.advertisers',
  '/api/advertiser': 'view.advertiser',
  '/api/stats': 'view.stats',
  '/api/proposals': 'view.proposals',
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
    const a = await authenticate(req, env);
    if (!a.user) return json({ error: a.error }, a.status);
    try {
      if (url.pathname === '/api/me' && req.method === 'GET') {
        if (a.via === 'access') await new DB(env.DB).touchUser(a.user).catch((e) => console.warn('last_seen 寫入失敗', e));
        return json({ user: a.user, name: a.name || '', role: a.role, via: a.via });
      }
      if (req.method === 'GET') ctx?.waitUntil?.(logView(env, a, url));
      return await api(req, env, url, a);
    } catch (e) {
      const status = e.status || (e instanceof SyntaxError ? 400 : 500);
      if (status === 500) console.error(e);
      return json({ error: status === 500 ? '伺服器錯誤' : e.message }, status);
    }
  },

  async scheduled(event, env, ctx) {
    // wrangler.jsonc：01:00 UTC（台北 09:00）掃描，04:00 UTC（台北 12:00）收尾與推播
    if (event.cron === env.CRON_FINALIZE) ctx.waitUntil(finalize(env));
    else ctx.waitUntil(startScan(env));
  },

  async queue(batch, env) {
    for (const msg of batch.messages) {
      try {
        if (msg.body.type === 'discover') await handleDiscover(env, msg.body);
        else if (msg.body.type === 'fetch') await handleFetch(env, msg.body);
        else if (msg.body.type === 'reclassify') await handleReclassify(env, msg.body);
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
