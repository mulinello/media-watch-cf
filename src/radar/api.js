// 產業雷達 API。產業新聞是公開資料，所有登入者都能看；手動執行每小時一次。
import { RadarDB } from './db.js';
import { DB } from '../db.js';
import { radarConfig, startRadar } from './pipeline.js';
import { clean } from '../validate.js';

const pick = (v, list) => (list.includes(v) ? v : '');
// 「立即蒐集」：AI 額度全站共用，只給系統管理員、總經理、副總經理。
// 多人版（角色 admin／gm／vp／sales）合併前 authenticate 不帶 role，維持所有登入者可用。
export const canRunRadar = (user) => !user?.role || ['admin', 'gm', 'vp'].includes(user.role);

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
    const client = sp.get('client') === '__any' ? '__any' : pick(sp.get('client') || '', cfg.clients.map((c) => c.name));
    const res = await rdb.list({
      days,
      industry: pick(sp.get('industry') || '', [...Object.keys(cfg.industries), '']),
      client,
      // clients=玉山金控,全聯：任一客戶相關即列出（今日頁「我負責客戶的產業新聞」用），最多 50 家
      clientsAny: (sp.get('clients') || '').split(',').map((c) => c.trim()).filter((c) => cfg.clients.some((x) => x.name === c)).slice(0, 50),
      importance: pick(sp.get('importance') || '', ['高', '一般']),
      type: pick(sp.get('type') || '', ['官方消息', '新聞', '活動', 'Campaign']),
      source: pick(sp.get('source') || '', cfg.sources.map((s) => s.id)),
      q: clean(sp.get('q'), 60),
      limit: Math.min(Math.max(Number(sp.get('limit')) || 100, 1), 300),
      offset: Math.max(Number(sp.get('offset')) || 0, 0),
    });
    return json({ days, ...res });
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
