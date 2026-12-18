// 本機端到端測試：假網站 + wrangler dev（本機 D1、佇列、cron），從排程觸發到 API 結果全跑一遍。
// 用法：npm run e2e
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { start } from './fixture-server.mjs';
import RADAR from '../config/radar.json' with { type: 'json' };

const PORT = 8787;
const TOKEN = 'e2e-' + 'x'.repeat(40);
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
const persist = '.wrangler/e2e';
fs.rmSync(persist, { recursive: true, force: true });

// 測試設定：拿掉 Browser Run 綁定（本機沒有瀏覽器）與 Access 設定（本機拿不到 Access 簽發的 JWT，
// 改測「未設定 Access 時一律拒絕」），其餘與正式相同
const cfg = fs.readFileSync('wrangler.jsonc', 'utf8')
  .replace(/,\s*"browser":\s*\{[^}]*\}/, '')
  // 本機沒有 Workers AI；產業雷達會改用保底摘要
  .replace(/,\s*(\/\/[^\n]*\s*)*"ai":\s*\{[^}]*\}/, '')
  .replace(/^\s*"ACCESS_(AUD|TEAM_DOMAIN)":.*$/gm, '')
  .replace(/,(\s*(\/\/[^\n]*\s*)*)\}/g, '$1}');
if (/ACCESS_(AUD|TEAM_DOMAIN)"/.test(cfg)) throw new Error('e2e 設定沒有拿掉 Access 變數');
fs.writeFileSync('wrangler.e2e.jsonc', cfg);
const wr = (...a) => execFileSync('npx', ['wrangler', ...a, '-c', 'wrangler.e2e.jsonc', '--persist-to', persist], { env, stdio: 'pipe' }).toString();

const { srv, hits } = await start(8788);
wr('d1', 'migrations', 'apply', 'media-watch', '--local');
// 設定覆寫也一起測：縮短間隔與探測數量
const override = { minIntervalMs: 50, sources: { cw: { probeMax: 3, firstRunBack: 3 }, bw: { indepProbeMax: 3 } } };
wr('d1', 'execute', 'media-watch', '--local', '--command', `INSERT INTO state (key, value, updated_at) VALUES ('settings', '${JSON.stringify(override)}', 'now')`);

// 產業雷達只開金管會與經濟部兩個假來源
const radarOverride = { minIntervalMs: 50, sources: RADAR.sources.filter((x) => ['fsc', 'moea'].includes(x.id)).map((x) => ({ ...x, enabled: true })) };
fs.writeFileSync('.wrangler/radar-override.sql', `INSERT INTO state (key, value, updated_at) VALUES ('radar:settings', '${JSON.stringify(radarOverride).replace(/'/g, "''")}', 'now');`);
wr('d1', 'execute', 'media-watch', '--local', '--file', '.wrangler/radar-override.sql');

const dev = spawn('npx', ['wrangler', 'dev', '-c', 'wrangler.e2e.jsonc', '--persist-to', persist, '--port', String(PORT), '--test-scheduled',
  '--var', 'DEV:1', '--var', 'DEV_FETCH_ORIGIN:http://127.0.0.1:8788', '--var', `ADMIN_TOKEN:${TOKEN}`], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
dev.stdout.on('data', (d) => (log += d));
dev.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (p, h = {}) => fetch(base + p, { headers: { authorization: `Bearer ${TOKEN}`, ...h } });

let ok = false;
try {
  for (let i = 0; i < 60 && !/Ready on/.test(log); i++) await sleep(1000);
  assert.match(log, /Ready on/, '開發伺服器沒有啟動');

  // 1. 安全：未帶 token 拒絕；靜態頁有 CSP
  assert.equal((await fetch(base + '/api/data')).status, 401);
  // 儀表板未設定 Google 登入（Cloudflare Access）時，連靜態頁都不給
  const home = await fetch(base + '/');
  assert.equal(home.status, 503);
  assert.match(await home.text(), /尚未設定 Google 登入/);
  assert.equal((await fetch(base + '/app.css')).status, 503, '靜態檔也要登入');
  assert.equal((await fetch(base + '/', { headers: { authorization: `Bearer ${TOKEN}` } })).status, 503, 'ADMIN_TOKEN 不能開儀表板');
  assert.equal((await fetch(base + '/api/author', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'text/plain' }, body: '{}' })).status, 415, 'CSRF 防護');

  // 2. 觸發每日掃描
  await fetch(`${base}/__scheduled?cron=${encodeURIComponent('0 1 * * *')}`);
  let runs = [];
  for (let i = 0; i < 90; i++) {
    await sleep(2000);
    runs = await (await get('/api/runs')).json();
    const fetched = new Set(runs.filter((r) => r.stage === 'fetch').map((r) => r.source));
    if (['storm', 'bt', 'bw', 'cw', 'wealth'].every((s) => fetched.has(s)) && runs.filter((r) => r.stage === 'discover').length >= 5) break;
  }
  await sleep(3000);
  const data = await (await get('/api/data')).json();
  const by = Object.fromEntries(data.hits.map((h) => [h.url, h]));
  const v = (u) => by[u]?.verdict;
  assert.equal(v('https://www.storm.mg/article/1001'), 'sponsored');
  assert.equal(by['https://www.storm.mg/article/1002'], undefined, '有作者頁的記者不收錄');
  assert.equal(v('https://www.storm.mg/article/1003'), 'suspect');
  assert.equal(v('https://www.businesstoday.com.tw/article/category/183027/post/202612100001/'), 'sponsored');
  assert.equal(v('https://www.businessweekly.com.tw/business/indep/1008306'), 'sponsored');
  assert.equal(v('https://www.businessweekly.com.tw/management/indep/1008307'), 'sponsored', '探測到換頻道的廣編');
  assert.equal(v('https://www.cw.com.tw/article/5143910'), 'sponsored');
  assert.equal(v('https://www.cw.com.tw/article/5143909'), 'suspect');
  assert.ok(data.hits.some((h) => h.source === 'wealth' && h.clients.includes('華南金')), '財訊靠客戶名命中');

  // 2b. 產業雷達：排程 → 列表／RSS → 文章頁 → 規則判定＋保底摘要
  await fetch(`${base}/__scheduled?cron=${encodeURIComponent('30 0 * * *')}`);
  let radar = { items: [] };
  for (let i = 0; i < 30 && radar.items.length < 3; i++) {
    await sleep(1000);
    radar = await (await get('/api/radar/items?days=7')).json();
  }
  const titles = radar.items.map((x) => x.title);
  assert.equal(radar.items.length, 3, '雷達應收 3 則（植樹活動不相關）：' + titles.join('、'));
  const fraud = radar.items.find((x) => x.title.includes('遠端盜轉'));
  assert.equal(fraud.industry, '金融');
  assert.deepEqual(fraud.clients, ['玉山銀行']);
  assert.equal(fraud.verdict, '已確認');
  assert.match(fraud.facts, /遠端操控/);
  assert.equal(radar.items.find((x) => x.title.includes('電價')).industry, '能源');
  const meta = await (await get('/api/radar/meta')).json();
  assert.equal(meta.industries.length, 9);
  assert.ok(meta.industries.find((x) => x.name === '金融').week >= 2);
  assert.equal(meta.overview.total, 3);
  assert.equal(meta.overview.daily.length, 14);
  assert.equal(meta.overview.byClient['玉山銀行'], 1);
  assert.equal((await get('/api/radar/items?client=' + encodeURIComponent('玉山銀行'))).ok, true);
  const multi = await (await get('/api/radar/items?days=7&limit=10&clients=' + encodeURIComponent('全聯,玉山銀行'))).json();
  assert.deepEqual(multi.items.map((x) => x.title), [fraud.title], '多客戶篩選');
  const radarOne = await (await get('/api/radar/item?id=' + encodeURIComponent(fraud.id))).json();
  assert.equal(radarOne.excerpt, undefined, '單則 API 不回內文節錄');
  const hitsBefore = hits.length;
  await fetch(`${base}/__scheduled?cron=${encodeURIComponent('30 0 * * *')}`);
  await sleep(4000);
  assert.ok(!hits.slice(hitsBefore).some((h) => h.includes('dataserno')), '第二次不重抓已收錄的文章');

  // 3. 只讀 head：風傳媒文章頁 300 KB，實際讀取量要遠小於整頁
  const stormFetch = runs.find((r) => r.source === 'storm' && r.stage === 'fetch');
  assert.ok(stormFetch.stats.bytes < 3 * 150000, `風傳媒讀了 ${stormFetch.stats.bytes} bytes`);

  // 4. robots.txt：每站只抓一次
  assert.equal(hits.filter((h) => h === 'www.cw.com.tw/robots.txt').length, 1);

  // 5. 第二次掃描：已抓過的不再開頁，sitemap 用 ETag 回 304
  const before = hits.length;
  await fetch(`${base}/__scheduled?cron=${encodeURIComponent('0 1 * * *')}`);
  await sleep(12000);
  const second = hits.slice(before);
  assert.ok(!second.some((h) => h.startsWith('www.storm.mg/article/')), '第二次不應重抓風傳媒文章：' + second.join(' '));

  // 6. 作者歸類 → 立即重判
  const r = await fetch(base + '/api/author', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: '王五', status: 'journalist' }) });
  assert.equal((await r.json()).reclassified, 1);
  const data2 = await (await get('/api/data')).json();
  assert.ok(!data2.hits.some((h) => h.url === 'https://www.storm.mg/article/1003'), '歸為記者後應移出');

  // 6b. 廣告主帳本：確定廣編歸戶到客戶
  const adv = await (await get('/api/advertisers')).json();
  const names = adv.advertisers.map((a) => a.name);
  assert.ok(names.includes('安聯') && names.includes('台電'), '帳本應有安聯、台電：' + names.join('、'));
  assert.ok(adv.advertisers.find((a) => a.name === '台電').flags.includes('new'));
  const arts = await (await get('/api/advertiser?name=' + encodeURIComponent('台電'))).json();
  assert.ok(arts.length >= 1 && arts[0].url.startsWith('https://'));
  // 檔期推估：總覽不帶文章，單家帶文章
  const camp = await (await get('/api/campaigns')).json();
  const tp = camp.advertisers.find((a) => a.name === '台電');
  assert.ok(tp && tp.campaigns.length >= 1 && tp.campaigns[0].active && !tp.campaigns[0].articles, '台電應有進行中檔期');
  const one = await (await get('/api/campaigns?name=' + encodeURIComponent('台電'))).json();
  assert.ok(one.campaigns[0].articles.length >= 1 && one.campaigns[0].start <= one.campaigns[0].end);
  assert.match(await (await get('/api/summary')).text(), /進行中檔期 \d+ 檔/);

  // 6b2. 競媒統計：期間篇數與 CSV
  const st0 = await (await get('/api/stats')).json();
  assert.ok(st0.total.articles >= 1 && st0.total.advertisers.some((a) => a.name === '台電'), '統計應含台電：' + JSON.stringify(st0).slice(0, 600));
  assert.equal(Object.keys(st0.sources).length, 5);
  const csvRes = await get('/api/stats.csv');
  assert.match(csvRes.headers.get('content-type'), /text\/csv/);
  assert.match(await csvRes.text(), /台電/);
  assert.equal((await get('/api/stats?from=2026-12-10&to=2026-12-01')).status, 400);

  // 6c. 全庫重判：佇列分批跑完，狀態變 done
  const re = await fetch(base + '/api/reclassify', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{}' });
  assert.equal((await re.json()).status, 'running');
  let st = {};
  for (let i = 0; i < 20 && st.status !== 'done'; i++) {
    await sleep(1000);
    st = await (await get('/api/reclassify')).json();
  }
  assert.equal(st.status, 'done', '重判應完成：' + JSON.stringify(st));
  assert.equal(st.done, st.total);
  const data3 = await (await get('/api/data')).json();
  assert.equal(data3.hits.filter((h) => h.verdict === 'sponsored').length, data2.hits.filter((h) => h.verdict === 'sponsored').length, '規則沒變，重判後確定廣編數不變');

  // 6d. 精準搜尋：全庫重判後索引已建立；兩字企業名、篩選、判定依據
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const sr = await (await get('/api/search?q=' + encodeURIComponent('台電') + '&verdict=sponsored,exec,suspect')).json();
  assert.equal(sr.indexing, null, '重判完成後索引應已就緒');
  assert.ok(sr.total >= 1 && sr.items[0].reasons.length && sr.facets, '搜尋台電：' + JSON.stringify(sr).slice(0, 400));
  const target = sr.items[0];
  assert.equal((await (await get('/api/search?q=' + encodeURIComponent('台電') + '&source=wealth&verdict=sponsored')).json()).items.filter((x) => x.id === target.id && target.source !== 'wealth').length, 0, '媒體篩選');
  // 人工更正：改判一般報導並補廣告主，再全庫重判後仍沿用
  const ov = await (await post('/api/override', { id: target.id, verdict: 'editorial', note: 'e2e' })).json();
  assert.equal(ov.article.verdict, 'editorial');
  assert.match(ov.article.reasons[0], /人工更正為一般報導/);
  await post('/api/reclassify', {});
  for (let i = 0, s2 = {}; i < 20 && s2.status !== 'done'; i++) await sleep(1000), (s2 = await (await get('/api/reclassify')).json());
  const after = await (await get('/api/search?corrected=1&verdict=')).json();
  assert.equal(after.items.find((x) => x.id === target.id)?.verdict, 'editorial', '重判後沿用人工更正');
  await post('/api/override', { id: target.id, clear: true });
  assert.equal((await (await get('/api/search?corrected=1&verdict=')).json()).total, 0, '取消更正');
  assert.equal((await post('/api/override', { id: target.id, verdict: 'bad' })).status, 400);

  // 7. 摘要給 AI 讀：50 行以內
  const sum = await (await get('/api/summary')).text();
  assert.ok(sum.split('\n').length <= 50);
  console.log('\n--- /api/summary ---\n' + sum);

  // 8. 收尾 cron
  await fetch(`${base}/__scheduled?cron=${encodeURIComponent('0 4 * * *')}`);
  await sleep(3000);
  const fin = (await (await get('/api/runs')).json()).find((x) => x.stage === 'finalize');
  assert.ok(fin, '收尾有執行');
  console.log('\nE2E 全部通過；假網站共收到', hits.length, '個請求');
  ok = true;
} catch (e) {
  console.error(e);
  console.error('--- wrangler log (tail) ---\n' + log.slice(-4000));
} finally {
  try {
    process.kill(-dev.pid, 'SIGTERM'); // 連同 npx 底下的 workerd 一起關
  } catch {
    /* 已結束 */
  }
  srv.close();
  fs.rmSync('wrangler.e2e.jsonc', { force: true });
  process.exit(ok ? 0 : 1);
}
