// 產業雷達 API。產業新聞是公開資料，所有登入者都能看；手動執行每小時一次。
import { RadarDB } from './db.js';
import { DB } from '../db.js';
import { radarConfig, startRadar } from './pipeline.js';
import { clean } from '../validate.js';
import { parseRange } from '../core/stats.js';

const pick = (v, list) => (list.includes(v) ? v : '');
// 「立即蒐集」：AI 額度全站共用，只給系統管理員、總經理、副總經理。
// 缺角色一律拒絕（多人版 #15 上線前，只有舊名單帳號，此按鈕暫不開放）。
export const canRunRadar = (user) => ['admin', 'gm', 'vp'].includes(user?.role);
const intIn = (v, def, min, max) => {
  if (v == null || v === '') return def;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/** 回傳 Response；不是雷達的路徑回 null。json(data, status)、readJson(req) 由 index.js 傳入 */
export async function radarApi(req, env, url, { json, readJson, user }) {
  const p = url.pathname;
  if (!p.startsWith('/api/radar/')) return null;
  const m = req.method;
  const rdb = new RadarDB(env.DB);
  const db = new DB(env.DB);
  const sp = url.searchParams;

  if (p === '/api/radar/items' && m === 'GET') {
    const cfg = await radarConfig(db);
    const days = [7, 30, 90, 180].includes(Number(sp.get('days'))) ? Number(sp.get('days')) : 30;
    // 頂欄期間選擇器帶 from／to 時改用起訖
    const span = sp.has('from') ? parseRange(sp.get('from'), sp.get('to')) : null;
    if (span?.error) return json({ error: span.error }, 400);
    const client = sp.get('client') === '__any' ? '__any' : pick(sp.get('client') || '', cfg.clients.map((c) => c.name));
    const limit = intIn(sp.get('limit'), 100, 1, 300);
    const offset = intIn(sp.get('offset'), 0, 0, 10000);
    if (limit == null || offset == null) return json({ error: 'limit 需為 1–300、offset 需為 0–10000 的整數' }, 400);
    // clients=玉山金控,全聯：任一客戶相關即列出（今日頁「我負責客戶的產業新聞」用），最多 50 家；
    // 有帶 clients 但沒有一家在名單內，回空結果，不退回全站
    const clientsRaw = sp.has('clients') ? sp.get('clients').split(',').map((c) => c.trim()).filter(Boolean) : null;
    const clientsAny = (clientsRaw || []).filter((c) => cfg.clients.some((x) => x.name === c)).slice(0, 50);
    if (clientsRaw && !clientsAny.length) return json({ days, total: 0, items: [] });
    const res = await rdb.list({
      days,
      from: span?.from || null,
      to: span?.to || null,
      industry: pick(sp.get('industry') || '', [...Object.keys(cfg.industries), '']),
      client,
      clientsAny,
      importance: pick(sp.get('importance') || '', ['高', '一般']),
      type: pick(sp.get('type') || '', ['官方消息', '新聞', '活動', 'Campaign']),
      source: pick(sp.get('source') || '', cfg.sources.map((s) => s.id)),
      q: clean(sp.get('q'), 60),
      limit,
      offset,
    });
    return json({ days, from: span?.from || null, to: span?.to || null, ...res });
  }
  if (p === '/api/radar/item' && m === 'GET') {
    const it = await rdb.get(clean(sp.get('id'), 400));
    return it ? json(it) : json({ error: '找不到這則情報' }, 404);
  }
  // 篩選選項與涵蓋狀態：九產業、重點客戶、來源與各自最新收錄
  if (p === '/api/radar/meta' && m === 'GET') {
    const cfg = await radarConfig(db);
    const [coverage, overview, srcStats, last, aiToday] = await Promise.all([
      rdb.coverage(7),
      rdb.overview(14, 7),
      rdb.sourceStats(),
      db.getState('radar:lastStart'),
      db.getState(`radar:ai:${new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)}`),
    ]);
    const byId = Object.fromEntries(srcStats.map((s) => [s.source_id, s]));
    return json({
      industries: Object.keys(cfg.industries).map((name) => {
        const c = coverage.find((x) => x.industry === name);
        return { name, week: c?.n || 0, high: c?.high || 0, latest: c?.latest || null };
      }),
      clients: cfg.clients.map((c) => ({ name: c.name, industry: c.industry })),
      sources: cfg.sources.map((s) => ({ id: s.id, name: s.name, kind: s.kind, industry: s.industry || '', enabled: !!s.enabled, note: s.note || '', url: s.url, total: byId[s.id]?.n || 0, latest: byId[s.id]?.latest || null })),
      overview,
      lastRun: last,
      canRun: canRunRadar(user),
      ai: { enabled: cfg.ai.enabled && !!env.AI, model: cfg.ai.model, usedToday: aiToday?.n || 0, dailyMax: cfg.ai.dailyMax },
    });
  }
  if (p === '/api/radar/run' && m === 'POST') {
    await readJson(req);
    if (!canRunRadar(user)) return json({ error: '只有管理員、總經理、副總經理可以手動蒐集' }, 403);
    const lastAt = (await db.getState('radar:manual'))?.at || 0;
    if (Date.now() - lastAt < 3600e3) return json({ error: '一小時內已手動執行過' }, 429);
    await db.setState('radar:manual', { at: Date.now() });
    return json({ ok: true, queued: await startRadar(env) });
  }
  return json({ error: 'not found' }, 404);
}
