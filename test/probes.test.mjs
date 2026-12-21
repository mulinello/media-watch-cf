// 編號探測待補清單與 90 天回補：純函式＋用 node:sqlite 實際跑 D1 SQL，對外請求以假 fetch 回應。
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { retryAt, frontierIds, gapIds, inHours, secondsToWindow, btPostId, prevDay, olderThan, DAY } from '../src/core/probes.js';
import { recordProbes, dueRetries, existingPids } from '../src/probes.js';
import { DB } from '../src/db.js';
import { SOURCES } from '../src/sources/index.js';
import { handleBackfill, controlBackfill } from '../src/backfill.js';
import SETTINGS from '../config/settings.json' with { type: 'json' };

class FakeD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    for (const f of readdirSync(new URL('../migrations/', import.meta.url)).sort()) this.db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  prepare(sql) {
    const st = this.db.prepare(sql);
    const mk = (args) => ({
      all: async () => ({ results: st.all(...args) }),
      first: async () => st.get(...args) ?? null,
      run: async () => ({ meta: { changes: Number(st.run(...args).changes) } }),
      bind: (...a) => mk(a),
    });
    return mk([]);
  }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try {
      for (const s of stmts) await s.run();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}

const settings = (extra = {}) => ({ ...SETTINGS, minIntervalMs: 0, ...extra });
const mkRt = (d1, extra) => ({ db: new DB(d1), settings: settings(extra), stats: {}, warnings: [], warn() {} });
const rowsOf = (d1, source) => d1.db.prepare('SELECT pid, status, tries, leases, next_at FROM probes WHERE source = ? ORDER BY pid').all(source);

// ---------- 純函式 ----------
test('重探時程：依第一次登記起算，至少隔 20 小時，超過時程放棄', () => {
  const t0 = Date.parse('2026-12-01T01:00:00Z');
  const days = [1, 2, 3, 5, 7, 10, 14, 21, 30];
  assert.equal(retryAt(t0, 1, days, t0), t0 + DAY);
  assert.equal(retryAt(t0, 4, days, t0 + 2 * DAY), t0 + 5 * DAY);
  // 停擺一段時間後：不會排在過去
  const late = t0 + 10 * DAY;
  assert.equal(retryAt(t0, 2, days, late), late + 20 * 3600e3);
  assert.equal(retryAt(t0, 10, days, t0), null);
});

test('探測範圍：商周從游標往後逐號不跳號；天下由新到舊，都受上限限制', () => {
  assert.deepEqual(frontierIds({ cursor: 100, top: 104, cap: 40 }), [101, 102, 103, 104]);
  assert.deepEqual(frontierIds({ cursor: 100, top: 200, cap: 3 }), [101, 102, 103], '落後很多時從游標開始，不會跳到首頁最大編號');
  assert.deepEqual(frontierIds({ cursor: 100, top: 200, cap: 3, order: 'desc' }), [200, 199, 198]);
  assert.deepEqual(frontierIds({ cursor: 100, top: 100, cap: 3 }), []);
  assert.deepEqual(gapIds(100, 105, new Set([103])), [104, 102, 101]);
  assert.deepEqual(gapIds(0, 105), [], '沒有游標時不登記');
  assert.equal(gapIds(1, 1000, new Set(), 10).length, 10);
});

test('回補時段：台北時間，含跨午夜；不在時段內算出到下一段的秒數', () => {
  const at = (h) => Date.parse(`2026-12-21T${String(h).padStart(2, '0')}:10:00+08:00`);
  const hours = [[13, 17], [22, 2]];
  assert.ok(inHours(at(14), hours));
  assert.ok(inHours(at(23), hours));
  assert.ok(inHours(at(1), hours));
  assert.ok(!inHours(at(9), hours));
  assert.equal(secondsToWindow(at(14), hours), 0);
  assert.equal(secondsToWindow(at(12), hours), 50 * 60);
  assert.ok(inHours(at(9), []), '沒設時段就不限');
});

test('今周刊編號與日期工具', () => {
  assert.equal(btPostId('2026-12-16', 1), '202612160001');
  assert.equal(prevDay('2026-12-01'), '2026-11-30');
  assert.ok(olderThan('2026-09-01T10:00:00+08:00', '2026-09-22'));
  assert.ok(!olderThan('2026-09-22T00:30:00+08:00', '2026-09-22'), '以台北日期比較');
  assert.ok(!olderThan(null, '2026-09-22'));
});

// ---------- 待補清單 ----------
test('游標只在找到文章時前進；跳過的編號登記待補；游標以上的落空不登記', async () => {
  const d1 = new FakeD1();
  const rt = mkRt(d1);
  await rt.db.setState('cursor:bw-indep', { id: 100 });
  // 第一塊全部落空（還沒上架）：游標不動、不登記
  await recordProbes(rt, 'bw', [{ pid: 101, found: false }, { pid: 102, found: false }]);
  assert.equal((await rt.db.getState('cursor:bw-indep')).id, 100);
  assert.equal(rowsOf(d1, 'bw').length, 0);
  // 下一塊找到 105：游標到 105，101–104 進待補（立即到期）
  await recordProbes(rt, 'bw', [{ pid: 105, found: true }, { pid: 106, found: false }]);
  assert.equal((await rt.db.getState('cursor:bw-indep')).id, 105);
  const rows = rowsOf(d1, 'bw');
  assert.deepEqual(rows.map((r) => [r.pid, r.status]), [[101, 'pending'], [102, 'pending'], [103, 'pending'], [104, 'pending'], [105, 'found']]);
  // 游標以下的落空：依時程排下一次
  await recordProbes(rt, 'bw', [{ pid: 103, found: false }]);
  const r103 = rowsOf(d1, 'bw').find((r) => r.pid === 103);
  assert.equal(r103.tries, 1);
  assert.ok(Date.parse(r103.next_at) > Date.now() + 19 * 3600e3);
});

test('游標不會因為抓取失敗而前進（沒有結果就不動）', async () => {
  const d1 = new FakeD1();
  const rt = mkRt(d1);
  await rt.db.setState('cursor:cw', { id: 500 });
  await recordProbes(rt, 'cw', []);
  assert.equal((await rt.db.getState('cursor:cw')).id, 500);
});

test('到期重探：已收錄的直接標找到不發請求；其餘借出到明天；落空超過時程就放棄', async () => {
  const d1 = new FakeD1();
  const rt = mkRt(d1);
  await rt.db.setState('cursor:cw', { id: 10 });
  await recordProbes(rt, 'cw', [{ pid: 20, found: true }]); // 11–19 待補
  await rt.db.upsertMany([{ id: 'www.cw.com.tw/article/15', source: 'cw', url: 'https://www.cw.com.tw/article/15', verdict: 'editorial', kept: false }]);
  const due = await dueRetries(rt, 'cw', 5);
  assert.deepEqual(due, [19, 18, 17, 16], '15 已收錄，不再探');
  const rows = rowsOf(d1, 'cw');
  assert.equal(rows.find((r) => r.pid === 15).status, 'found');
  assert.equal(rows.find((r) => r.pid === 19).leases, 1);
  assert.ok(Date.parse(rows.find((r) => r.pid === 19).next_at) > Date.now() + 20 * 3600e3, '借出一天，失敗也會隔天再排');
  assert.deepEqual(await dueRetries(rt, 'cw', 2), [14, 13], '借出中的不會重複排');
  // 時程 9 次重探都落空（共 10 次）就放棄
  for (let k = 0; k < 10; k++) await recordProbes(rt, 'cw', [{ pid: 19, found: false }]);
  assert.equal(rowsOf(d1, 'cw').find((r) => r.pid === 19).status, 'gone');
  // 之後真的找到了，仍改為 found
  await recordProbes(rt, 'cw', [{ pid: 19, found: true }]);
  assert.equal(rowsOf(d1, 'cw').find((r) => r.pid === 19).status, 'found');
});

test('已收錄比對：同一編號不同頻道網址也算', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.upsertMany([{ id: 'www.businessweekly.com.tw/management/indep/1008307', source: 'bw', url: 'https://www.businessweekly.com.tw/management/indep/1008307', verdict: 'sponsored', kept: true }]);
  assert.deepEqual([...(await existingPids(d1, 'bw', [1008307, 1008308]))], [1008307]);
});

// ---------- 假網站 ----------
const ld = (o) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'NewsArticle', ...o })}</script>`;
const page = (head, body = '') => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
const bwAd = (date, name = '安聯投信') => page(ld({ headline: `${name}新基金`, author: { name: `Powered by ${name}` }, datePublished: date }), '<input type="hidden" id="gtm_isAD" value="Y" />');
function stubFetch(routes) {
  const hits = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    const key = u.host + u.pathname;
    hits.push(key);
    if (u.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow:\n', { status: 200 });
    const r = routes[key];
    if (typeof r === 'function') return r();
    if (r == null) return new Response('not found', { status: 404 });
    if (typeof r === 'object') return new Response(null, { status: r.status, headers: r.location ? { location: r.location } : {} });
    return new Response(r, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  return { hits, restore: () => (globalThis.fetch = orig) };
}

test('商周探測：首頁出現更大的編號也不跳號，從游標往後逐號排', async () => {
  const d1 = new FakeD1();
  const rt = mkRt(d1, { sources: { ...SETTINGS.sources, bw: { ...SETTINGS.sources.bw, indepProbeMax: 2 } } });
  await rt.db.setState('cursor:bw-indep', { id: 1008300 });
  const f = stubFetch({ 'www.businessweekly.com.tw/': '<a href="/business/indep/1008306">x</a><a href="/business/blog/3001">y</a>' });
  try {
    const items = await SOURCES.bw.discover(rt);
    const probes = items.filter((i) => i.probe).map((i) => i.pid);
    assert.deepEqual(probes, [1008301, 1008302, 1008303, 1008304, 1008305, 1008307, 1008308]);
    assert.equal(items.find((i) => /1008306/.test(i.url)).pid, 1008306, '首頁上的廣編也帶編號，抓到後推進游標');
    assert.equal((await rt.db.getState('cursor:bw-indep')).id, 1008300, 'discover 不推進游標');
  } finally {
    f.restore();
  }
});

// ---------- 回補 ----------
function mkEnv(d1) {
  const sent = [];
  return { env: { DB: d1, QUEUE: { send: async (body, o) => sent.push({ body, o }) } }, sent };
}
const recent = (d) => new Date(Date.now() - d * DAY).toISOString();
const testBackfill = { hours: [], minIntervalMs: 0, stepGapSeconds: [1, 1] };

test('回補商周：往回逐號，已收錄的跳過，走到 90 天前就停；first_seen 記文章日期，不進日報', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.setState('settings', { minIntervalMs: 0, backfill: { ...testBackfill, sources: { bw: { perStep: 2, perDay: 100, oldStop: 2 } } } });
  await db.setState('cursor:bw-indep', { id: 1008310 });
  await db.upsertMany([{ id: 'www.businessweekly.com.tw/business/indep/1008310', source: 'bw', url: 'https://www.businessweekly.com.tw/business/indep/1008310', verdict: 'sponsored', kept: true }]);
  const routes = {
    'www.businessweekly.com.tw/business/indep/1008309': bwAd(recent(10)),
    'www.businessweekly.com.tw/management/indep/1008307': bwAd(recent(60), '台灣大哥大'),
    'www.businessweekly.com.tw/business/indep/1008306': bwAd(recent(95)),
    'www.businessweekly.com.tw/business/indep/1008305': bwAd(recent(96)),
    'www.businessweekly.com.tw/business/indep/1008304': bwAd(recent(97)),
  };
  // 頻道錯：網站轉到 Error404
  for (const id of [1008309, 1008308, 1008307, 1008306, 1008305, 1008304]) {
    for (const ch of SETTINGS.sources.bw.indepChannels) {
      const k = `www.businessweekly.com.tw/${ch}/indep/${id}`;
      routes[k] ??= { status: 302, location: 'https://www.businessweekly.com.tw/WebSite/Error404' };
    }
  }
  const f = stubFetch(routes);
  const { env, sent } = mkEnv(d1);
  try {
    await controlBackfill(env, 'start', ['bw']);
    for (let i = 0; i < 10 && (await db.getState('backfill:bw')).status === 'running'; i++) await handleBackfill(env, { source: 'bw' });
    const st = await db.getState('backfill:bw');
    assert.equal(st.status, 'done');
    assert.equal(st.totals.skipped, 1);
    const got = d1.db.prepare("SELECT url, first_seen, date FROM articles WHERE source = 'bw' ORDER BY url").all();
    assert.ok(got.some((r) => /1008309/.test(r.url)));
    assert.ok(got.some((r) => /management\/indep\/1008307/.test(r.url)), '換頻道的也找得到');
    assert.ok(!got.some((r) => /1008306/.test(r.url)), '90 天前的不收');
    const r309 = got.find((r) => /1008309/.test(r.url));
    assert.equal(r309.first_seen, new Date(Date.parse(r309.date)).toISOString(), '回補的 first_seen 是文章日期');
    assert.deepEqual((await db.newSince(new Date(Date.now() - 3600e3).toISOString())).map((r) => r.url).filter((u) => !/1008310/.test(u)), [], '日報不會把回補的舊文當新發現');
    assert.ok(sent.every((m) => m.body.type === 'backfill'));
    assert.ok(!f.hits.some((h) => /1008310/.test(h)), '已收錄的不發請求');
  } finally {
    f.restore();
  }
});

test('回補被擋：立刻停、記錄被擋網址與回應碼、當天這家停止；累計三次就停止等管理員', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.setState('settings', { minIntervalMs: 0, backfill: { ...testBackfill, maxBlocks: 2, sources: { bw: { perStep: 2, perDay: 100 } } } });
  await db.setState('cursor:bw-indep', { id: 1008310 });
  const f = stubFetch({ 'www.businessweekly.com.tw/business/indep/1008310': () => new Response('', { status: 429 }) });
  const { env, sent } = mkEnv(d1);
  try {
    await controlBackfill(env, 'start', ['bw']);
    await handleBackfill(env, { source: 'bw' });
    let st = await db.getState('backfill:bw');
    assert.equal(st.status, 'paused');
    assert.equal(st.blocks[0].status, 429);
    assert.match(st.blocks[0].url, /indep\/1008310/);
    assert.equal(st.next, 1008310, '被擋的編號不跳過');
    const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    assert.ok(await db.getState(`blocked:bw:${day}`));
    assert.ok(sent.at(-1).o.delaySeconds > 60, '排到明天的時段');
    // 第二次被擋：停止
    await db.setState('backfill:bw', { ...st, status: 'running' });
    await db.setState(`blocked:bw:${day}`, null);
    await d1.prepare('DELETE FROM state WHERE key = ?').bind(`blocked:bw:${day}`).run();
    await handleBackfill(env, { source: 'bw' });
    st = await db.getState('backfill:bw');
    assert.equal(st.status, 'stopped');
    assert.equal(f.hits.filter((h) => /indep\/1008310/.test(h)).length, 2, '每次被擋只試一次，不硬闖');
  } finally {
    f.restore();
  }
});

test('回補今周刊：依日期＋流水號往回，轉回首頁的算不存在，連續落空換前一天，早於起點就完成', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  const tw = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
  const d0 = tw(Date.now() - 88 * DAY);
  const d1d = prevDay(d0);
  await db.setState('settings', { minIntervalMs: 0, backfill: { ...testBackfill, days: 89, sources: { bt: { perStep: 3, perDay: 100, missStop: 2 } } } });
  // 起點：系統最早收錄的今周文章日期
  await db.upsertMany([{ id: 'bt-old', source: 'bt', url: `https://www.businesstoday.com.tw/article/category/1/post/${btPostId(d0, 9)}`, date: `${d0}T09:00:00+08:00`, verdict: 'editorial', kept: false }]);
  const art = `https://www.businesstoday.com.tw/article/category/183027/post/${btPostId(d0, 1)}/`;
  const routes = {
    [`www.businesstoday.com.tw/article/category/80392/post/${btPostId(d0, 1)}`]: { status: 301, location: art },
    [art.replace('https://', '')]: page(`<meta name="author" content="整合傳播企劃製作"><meta property="og:title" content="儲能新商機"><meta property="article:published_time" content="${d0}T10:00:00+08:00">`, '<div>本文由台電提供</div>'),
  };
  for (const s of [2, 3, 4]) routes[`www.businesstoday.com.tw/article/category/80392/post/${btPostId(d0, s)}`] = { status: 302, location: 'https://www.businesstoday.com.tw/' };
  for (const s of [1, 2, 3]) routes[`www.businesstoday.com.tw/article/category/80392/post/${btPostId(d1d, s)}`] = { status: 302, location: 'https://www.businesstoday.com.tw/' };
  const f = stubFetch(routes);
  const { env } = mkEnv(d1);
  try {
    await controlBackfill(env, 'start', ['bt']);
    assert.equal((await db.getState('backfill:bt')).next.day, d0);
    for (let i = 0; i < 10 && (await db.getState('backfill:bt')).status === 'running'; i++) await handleBackfill(env, { source: 'bt' });
    const st = await db.getState('backfill:bt');
    assert.equal(st.status, 'done');
    assert.ok(!f.hits.includes('www.businesstoday.com.tw/'), '不存在的編號不下載首頁');
    const row = d1.db.prepare("SELECT url FROM articles WHERE source = 'bt' AND url LIKE '%183027%'").get();
    assert.ok(row, '轉到正確分類後收錄');
  } finally {
    f.restore();
  }
});

test('每日檢查：沒開始過就自動開始；預定下一步過了一小時沒跑，記成中斷並接上', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.setState('settings', { backfill: { ...testBackfill } });
  const { env, sent } = mkEnv(d1);
  await controlBackfill(env, 'ensure', ['cw']);
  const st = await db.getState('backfill:cw');
  assert.equal(st.status, 'running');
  assert.equal(sent.length, 1);
  await db.setState('backfill:cw', { ...st, wakeAt: Date.now() - 2 * 3600e3 });
  await controlBackfill(env, 'ensure', ['cw']);
  const st2 = await db.getState('backfill:cw');
  assert.equal(st2.interrupts.length, 1);
  assert.equal(st2.interrupts[0].what, 'chain');
  assert.equal(sent.length, 2);
});

test('鏈被接上後，晚到的舊訊息不會變成第二條鏈', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.setState('settings', { backfill: { ...testBackfill } });
  const { env, sent } = mkEnv(d1);
  await controlBackfill(env, 'start', ['cw']);
  const old = sent[0].body;
  const st = await db.getState('backfill:cw');
  await db.setState('backfill:cw', { ...st, wakeAt: Date.now() - 2 * 3600e3 });
  await controlBackfill(env, 'ensure', ['cw']);
  const n = sent.length;
  await handleBackfill(env, old);
  assert.equal(sent.length, n, '舊 token 的訊息直接略過');
});

test('另一個編號系列（跳太遠）不推游標；商周首頁上的遠編號不拿來決定探測範圍', async () => {
  const d1 = new FakeD1();
  const rt = mkRt(d1);
  await rt.db.setState('cursor:bw-indep', { id: 1008342 });
  await recordProbes(rt, 'bw', [{ pid: 6025142, found: true }, { pid: 1008344, found: true }]);
  assert.equal((await rt.db.getState('cursor:bw-indep')).id, 1008344);
  const f = stubFetch({ 'www.businessweekly.com.tw/': '<a href="/focus/indep/6025142">x</a>' });
  try {
    const items = await SOURCES.bw.discover(rt);
    const probes = items.filter((i) => i.probe).map((i) => i.pid);
    assert.equal(Math.max(...probes), 1008344 + SETTINGS.sources.bw.indepProbeMax);
  } finally {
    f.restore();
  }
});

test('migration 0010：把被遠編號推走的商周游標拉回主系列', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.setState('cursor:bw-indep', { id: 6025142 });
  await db.setState('backfill:bw', { status: 'stopped', next: 6025142 });
  d1.db.exec(readFileSync(new URL('../migrations/0010_bw_cursor_fix.sql', import.meta.url), 'utf8'));
  assert.equal((await db.getState('cursor:bw-indep')).id, 1008342);
  assert.equal((await db.getState('backfill:bw')).next, 1008342);
  await db.setState('cursor:bw-indep', { id: 1008400 });
  d1.db.exec(readFileSync(new URL('../migrations/0010_bw_cursor_fix.sql', import.meta.url), 'utf8'));
  assert.equal((await db.getState('cursor:bw-indep')).id, 1008400, '正常值不動');
});

test('今周已收錄比對走日期範圍：同一天已收錄的編號會被找到', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.upsertMany([{ id: 'bt1', source: 'bt', url: 'https://www.businesstoday.com.tw/article/category/183015/post/202612160001/', date: '2026-12-16T10:00:00+08:00', verdict: 'editorial', kept: false }]);
  assert.deepEqual([...(await existingPids(d1, 'bt', [202612160001, 202612160002]))], [202612160001]);
});

test('D1 每日額度用完：回補不推進、不重試，同一則訊息延到 UTC 午夜後的時段再送', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.setState('settings', { backfill: { ...testBackfill } });
  const { env, sent } = mkEnv(d1);
  await controlBackfill(env, 'start', ['cw']);
  const before = await db.getState('backfill:cw');
  const msg = sent.at(-1).body;
  const realPrepare = d1.prepare.bind(d1);
  d1.prepare = () => {
    throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade or wait until tomorrow.");
  };
  await handleBackfill(env, msg);
  d1.prepare = realPrepare;
  const again = sent.at(-1);
  assert.equal(again.body.token, msg.token, '同一 token，不會變成第二條鏈');
  assert.equal(again.body.quotaWaits, 1);
  assert.ok(again.o.delaySeconds >= 60 && again.o.delaySeconds <= 43200);
  assert.deepEqual((await db.getState('backfill:cw')).next, before.next, '起點不動');
  await assert.rejects(() => handleBackfill({ ...env, DB: { prepare: () => ({ bind: () => ({ first: async () => { throw new Error('其他錯誤'); } }) }) } }, msg), /其他錯誤/, '其他錯誤照常交給佇列重試');
});

test('回補每日寫入上限：估算超過就排到明天，不再讀', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.setState('settings', { minIntervalMs: 0, backfill: { ...testBackfill, sources: { bw: { perStep: 2, perDay: 100, writeBudget: 10 } } } });
  await db.setState('cursor:bw-indep', { id: 1008310 });
  const { env } = mkEnv(d1);
  await controlBackfill(env, 'start', ['bw']);
  const st = await db.getState('backfill:bw');
  const day = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  await db.setState('backfill:bw', { ...st, counts: { day, n: 0, writes: 10 } });
  const f = stubFetch({});
  try {
    await handleBackfill(env, { source: 'bw', token: st.token });
    assert.equal(f.hits.length, 0);
    assert.match((await db.getState('backfill:bw')).note, /寫入/);
  } finally {
    f.restore();
  }
});

test('天下回補：本月 Browser Run 剩不到預留量就停，留給每日掃描', async () => {
  const { monthKey } = await import('../src/net/browser.js');
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.setState('settings', {
    minIntervalMs: 0,
    browser: { dailySecondsBudget: 3600, monthlySecondsBudget: 10000 },
    backfill: { ...testBackfill, sources: { cw: { perStep: 5, perDay: 100, monthReserveSeconds: 7200 } } },
  });
  await db.setState('cursor:cw', { id: 5145000 });
  await db.setState(monthKey(), { seconds: 3000 });
  const { env } = mkEnv(d1);
  env.BROWSER = {};
  await controlBackfill(env, 'start', ['cw']);
  const st = await db.getState('backfill:cw');
  const f = stubFetch({});
  try {
    await handleBackfill(env, { source: 'cw', token: st.token });
    assert.equal(f.hits.length, 0);
    assert.match((await db.getState('backfill:cw')).note, /本月/);
  } finally {
    f.restore();
  }
});

test('回補天數改短：已在跑的回補依開始日與新設定重算終點', async () => {
  const d1 = new FakeD1();
  const db = new DB(d1);
  await db.setState('settings', { minIntervalMs: 0, backfill: { ...testBackfill, days: 60, sources: { bw: { perStep: 2, perDay: 100, writeBudget: 0 } } } });
  await db.setState('cursor:bw-indep', { id: 1008310 });
  const { env } = mkEnv(d1);
  await controlBackfill(env, 'start', ['bw']);
  const st = await db.getState('backfill:bw');
  await db.setState('backfill:bw', { ...st, cutoff: '2000-01-01' });
  const f = stubFetch({});
  try {
    await handleBackfill(env, { source: 'bw', token: st.token });
    const want = new Date(Date.parse(st.startedAt) - 60 * DAY + 8 * 3600e3).toISOString().slice(0, 10);
    assert.equal((await db.getState('backfill:bw')).cutoff, want);
  } finally {
    f.restore();
  }
});
