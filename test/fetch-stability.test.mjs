import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPages, requestFilter, siteOf } from '../src/net/browser.js';
import { hostGap } from '../src/net/http.js';
import { fetchAllChunk, deadLetterRun } from '../src/pipeline.js';
import { healthIssues } from '../src/report.js';
import SETTINGS from '../config/settings.json' with { type: 'json' };

const HOSTS = ['www.storm.mg', 'events.storm.mg', 'www.cw.com.tw', 'www.wealth.com.tw'];

test('第三方請求：只放行白名單網站與其子網域，圖片字型影片一律不載', () => {
  const allow = requestFilter(HOSTS, ['cdn.example.net']);
  assert.equal(siteOf('www.cw.com.tw'), 'cw.com.tw');
  assert.equal(siteOf('events.storm.mg'), 'storm.mg');
  assert.ok(allow('https://www.cw.com.tw/article/1', 'document'));
  assert.ok(allow('https://static.cw.com.tw/app.js', 'script'));
  assert.ok(allow('https://api.wealth.com.tw/list', 'xhr'));
  assert.ok(allow('https://cdn.example.net/x.js', 'script'));
  assert.ok(!allow('https://www.googletagmanager.com/gtm.js', 'script'));
  assert.ok(!allow('https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'script'));
  assert.ok(!allow('https://connect.facebook.net/sdk.js', 'script'));
  assert.ok(!allow('https://evilcw.com.tw/x.js', 'script'), '只認完整網域或子網域，不認相似字尾');
  assert.ok(!allow('https://www.cw.com.tw/a.jpg', 'image'));
  assert.ok(!allow('not a url', 'script'));
  assert.ok(!allow('https://matomo.cw.com.tw/matomo.js', 'script'), '自家網域下的追蹤子網域也擋');
  assert.ok(!allow('https://appier.cw.com.tw/x.js', 'script'));
  assert.ok(allow('https://cdn-www.cw.com.tw/app.js', 'script'));
  assert.ok(allow('https://wealth.com.tw/', 'document'), '同站根網域可讀');
  const def = requestFilter(SETTINGS.allowedHosts, SETTINGS.browser.extraHosts);
  assert.ok(def('https://ajax.googleapis.com/ajax/libs/jquery/3.1.1/jquery.min.js', 'script'));
  assert.ok(!def('https://www.googletagmanager.com/gtm.js', 'script'));
});

test('同站間隔：敏感網站用 hostIntervalMs 並加最多一半的抖動，其餘維持 1 秒', () => {
  const s = { minIntervalMs: 1000, hostIntervalMs: { 'www.cw.com.tw': 4000 } };
  assert.equal(hostGap(s, 'www.cw.com.tw', () => 0), 4000);
  assert.equal(hostGap(s, 'www.cw.com.tw', () => 0.999), 5998);
  assert.equal(hostGap(s, 'www.storm.mg', () => 0), 1000);
  assert.ok(SETTINGS.hostIntervalMs['www.businessweekly.com.tw'] >= 3000);
  assert.ok(SETTINGS.hostIntervalMs['www.cw.com.tw'] >= 3000);
});

// 假瀏覽器：goto 依網址決定結果
function fakeBrowser(behave, log) {
  let handler;
  let cur = '';
  const page = {
    setUserAgent: async () => {},
    setRequestInterception: async () => {},
    on: (_e, h) => (handler = h),
    goto: async (url) => {
      const b = behave[url] || {};
      for (const r of b.requests || []) handler({ url: () => r[0], resourceType: () => r[1], continue: () => log.push(`ok ${r[0]}`), abort: () => log.push(`abort ${r[0]}`) });
      if (b.throws) throw new Error(b.throws);
      cur = b.finalUrl || url;
      return { status: () => b.status || 200 };
    },
    url: () => cur,
    content: async () => `<html>${cur}</html>`,
    $$eval: async () => [],
  };
  return { newPage: async () => page, close: async () => log.push('closed') };
}

const fakeRt = (behave, log, state = {}) => ({
  env: { BROWSER: {} },
  settings: { allowedHosts: HOSTS, userAgent: 'x', browser: { dailySecondsBudget: 560 } },
  stats: {},
  db: { getState: async (k) => state[k], setState: async (k, v) => (state[k] = v) },
  launchBrowser: async () => fakeBrowser(behave, log),
});

test('逐頁容錯：中間一頁逾時，前後頁照常回傳', async () => {
  const log = [];
  const urls = ['https://www.cw.com.tw/article/1', 'https://www.cw.com.tw/article/2', 'https://www.cw.com.tw/article/3'];
  const rt = fakeRt({ [urls[1]]: { throws: 'Navigation timeout of 20000 ms exceeded' } }, log, { 'browser:lastLaunch': { at: 0 } });
  const out = await renderPages(rt, urls, { waitMs: 0 });
  assert.equal(out.length, 3);
  assert.ok(out[0].html && out[2].html);
  assert.match(out[1].error, /逾時/);
  assert.equal(rt.stats.browserPages, 2);
  assert.equal(rt.stats.browserPageErrors, 1);
  assert.ok(log.includes('closed'));
});

test('逐頁容錯：瀏覽器中斷時剩下的頁標記未讀，不再嘗試', async () => {
  const log = [];
  const urls = ['https://www.cw.com.tw/article/1', 'https://www.cw.com.tw/article/2', 'https://www.cw.com.tw/article/3'];
  const rt = fakeRt({ [urls[0]]: { throws: 'Protocol error: Target closed' } }, log, { 'browser:lastLaunch': { at: 0 } });
  const out = await renderPages(rt, urls, { waitMs: 0 });
  assert.deepEqual(out.map((p) => Boolean(p.error)), [true, true, true]);
  assert.match(out[2].error, /未讀/);
});

test('第三方請求被中止並計數；被擋（403）就停；轉址到白名單外不讀', async () => {
  const log = [];
  const urls = ['https://www.cw.com.tw/article/1', 'https://www.cw.com.tw/article/2', 'https://www.cw.com.tw/article/3'];
  const rt = fakeRt(
    {
      [urls[0]]: { requests: [['https://www.cw.com.tw/app.js', 'script'], ['https://www.googletagmanager.com/gtm.js', 'script']], finalUrl: 'https://other.example.com/' },
      [urls[1]]: { status: 403 },
    },
    log,
    { 'browser:lastLaunch': { at: 0 } }
  );
  const out = await renderPages(rt, urls, { waitMs: 0 });
  assert.ok(log.includes('ok https://www.cw.com.tw/app.js'));
  assert.ok(log.includes('abort https://www.googletagmanager.com/gtm.js'));
  assert.equal(rt.stats.browserBlockedReq, 1);
  assert.match(out[0].error, /白名單外/);
  assert.ok(out[1].blocked);
  assert.equal(out.length, 2);
});

function chunkEnv() {
  const sent = [];
  return { sent, env: { QUEUE: { send: async (body, opt) => sent.push({ body, opt }) } } };
}
const chunkRt = (runs) => ({
  stats: {},
  warnings: [],
  warn(m) {
    this.warnings.push(m);
  },
  ctx: {},
  db: { setState: async () => {}, logRun: async (...a) => runs.push(a), overridesFor: async () => new Map(), upsertMany: async () => {} },
});

test('整塊抓取：失敗頁重排一次，其餘不受影響；第二次仍失敗就記在執行紀錄', async () => {
  const items = [1, 2, 3].map((n) => ({ url: `https://www.cw.com.tw/article/${n}`, source: 'cw' }));
  const src = { fetchAll: async (_rt, it) => it.map((item) => (item.url.endsWith('/2') ? { item, error: '逾時 20 秒' } : { item, art: null })) };
  const runs = [];
  const { sent, env } = chunkEnv();
  await fetchAllChunk(env, chunkRt(runs), src, { source: 'cw', day: '2026-12-21', items, attempt: 0 });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body.items, [items[1]]);
  assert.equal(sent[0].body.pageRetry, 1);
  const st = runs[0][3];
  assert.equal(st.requeued, 1);
  assert.equal(st.miss, 2);
  assert.equal(st.errors, undefined, '會重試的頁不先算成錯誤');

  const runs2 = [];
  const q2 = chunkEnv();
  await fetchAllChunk(q2.env, chunkRt(runs2), src, { source: 'cw', day: '2026-12-21', items: [items[1]], attempt: 0, pageRetry: 1 });
  assert.equal(q2.sent.length, 0);
  assert.equal(runs2[0][3].retry, 1);
  assert.equal(runs2[0][3].errors, 1);
  assert.deepEqual(runs2[0][3].failedUrls, [items[1].url]);
});

test('dead-letter：訊息轉成執行紀錄一列，來源與篇數正確', () => {
  const r = deadLetterRun({ type: 'fetch', source: 'bw', day: '2026-12-21', items: [{ url: 'https://a/1' }, { url: 'https://a/2' }] }, { attempts: 2, id: 'm1' });
  assert.equal(r.stage, 'dlq');
  assert.equal(r.source, 'bw');
  assert.equal(r.day, '2026-12-21');
  assert.equal(r.stats.failed, 2);
  assert.deepEqual(r.stats.failedUrls, ['https://a/1', 'https://a/2']);
  assert.match(r.warnings[0], /抓取判定重試 2 次仍失敗（2 篇）/);
  assert.equal(deadLetterRun({ type: 'radar-fetch', sourceId: 'moea', day: 'x' }).source, 'radar:moea');
  assert.equal(deadLetterRun({ type: 'reclassify', after: 'abc' }).source, '*');
});

test('健康檢查：進 dead-letter 的批次列出，且不重複算成沒有完成', () => {
  const day = '2026-12-21';
  const at = '2026-12-21T01:00:00Z';
  const now = Date.parse(at) + 3600e3;
  const settings = { sources: { bw: { name: '商業周刊', enabled: true } } };
  const runs = [
    { day, source: 'bw', stage: 'discover', at, stats: { listed: 30, chunks: 3 } },
    { day, source: 'bw', stage: 'fetch', at, stats: { items: 4, kept: 1 } },
    { day, source: 'bw', stage: 'fetch', at, stats: { items: 1, retry: 1 } },
    { day, source: 'bw', stage: 'dlq', at, stats: { type: 'fetch', failed: 4 } },
    { day, source: '*', stage: 'dlq', at, stats: { type: 'reclassify', failed: 1 } },
  ];
  const out = healthIssues(runs, settings, [], { day, now });
  assert.ok(out.some((x) => /商業周刊有 4 篇重試後仍失敗/.test(x)));
  assert.ok(out.some((x) => /商業周刊有 1 批沒有完成/.test(x)), '重試紀錄不算批次：3 批－1 完成－1 留底＝1');
  assert.ok(out.some((x) => /全庫重判有 1 則佇列工作重試後仍失敗/.test(x)));
});
