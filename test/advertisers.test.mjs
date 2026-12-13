// 廣告主歸戶、帳本訊號、健康檢查、選擇性續讀內文
import { test } from 'node:test';
import assert from 'node:assert/strict';
import SIGNALS from '../config/signals.json' with { type: 'json' };
import CLIENTS from '../config/clients.json' with { type: 'json' };
import AUTHORS from '../config/authors.json' with { type: 'json' };
import SETTINGS from '../config/settings.json' with { type: 'json' };
import { advertisersOf, summarizeAdvertisers, canonical } from '../src/core/advertisers.js';
import { classify } from '../src/core/classify.js';
import { healthIssues } from '../src/report.js';

const ctx = { signals: SIGNALS, clients: CLIENTS, authors: { ...AUTHORS, journalist: ['王小明'], auto: [] } };

test('只有確定廣編與高層專訪進帳本', () => {
  assert.deepEqual(advertisersOf({ verdict: 'suspect', clients: ['國泰'] }, ctx), []);
  assert.deepEqual(advertisersOf({ verdict: 'editorial', clients: ['國泰'] }, ctx), []);
  const a = advertisersOf({ verdict: 'sponsored', clients: ['國泰'], author: '今周刊整合傳播企劃製作' }, ctx);
  assert.deepEqual(a, [{ advertiser: '國泰', isClient: true, industry: '金融' }], '廣編名冊是媒體自家單位，不是廣告主');
});

test('作者欄的機構名列為名單外企業，並去掉公司型態字尾', () => {
  const a = advertisersOf({ verdict: 'sponsored', clients: [], author: '台灣好食股份有限公司' }, ctx);
  assert.equal(a.length, 1);
  assert.equal(a[0].advertiser, '台灣好食');
  assert.equal(a[0].isClient, false);
  assert.equal(canonical('Powered by 野村投信'), '野村投信');
});

test('作者機構與客戶名單同一家時不重複', () => {
  const a = advertisersOf({ verdict: 'sponsored', clients: ['富邦'], author: '富邦產險' }, ctx);
  assert.deepEqual(a.map((x) => x.advertiser), ['富邦']);
});

test('帳本訊號：新進、換媒體、停投、名單外', () => {
  const now = Date.parse('2026-12-13');
  const rows = [
    { advertiser: '新公司', is_client: 0, source: 'bt', month: '2026-12', n: 1, first: '2026-12-10', last: '2026-12-10' },
    { advertiser: '國泰', is_client: 1, industry: '金融', source: 'bt', month: '2026-08', n: 3, first: '2026-08-02', last: '2026-08-30' },
    { advertiser: '國泰', is_client: 1, industry: '金融', source: 'cw', month: '2026-12', n: 1, first: '2026-12-05', last: '2026-12-05' },
    { advertiser: '富邦', is_client: 1, industry: '金融', source: 'storm', month: '2026-07', n: 2, first: '2026-07-01', last: '2026-07-20' },
  ];
  const by = Object.fromEntries(summarizeAdvertisers(rows, { now }).map((a) => [a.name, a]));
  assert.deepEqual(by['新公司'].flags, ['new', 'candidate']);
  assert.deepEqual(by['國泰'].flags, ['switch'], '原本投今周刊，近 30 天出現在天下');
  assert.equal(by['國泰'].total, 4);
  assert.deepEqual(by['國泰'].bySource, { bt: 3, cw: 1 });
  assert.deepEqual(by['富邦'].flags, ['stopped']);
});

test('內文字樣：抓取時比對到的 bodyMarks 會成為強訊號', () => {
  const r = classify({ source: 'storm', url: 'https://x/a', title: '普通標題', author: '陌生人', authorProvided: true, bodyMarks: ['本文為廣編'] }, ctx);
  assert.equal(r.verdict, 'sponsored');
  assert.ok(r.reasons.some((x) => x.includes('內文有廣編字樣')));
});

test('健康檢查：清單 0 篇、批次未完成、失敗率高、連續沒收錄', () => {
  const day = '2026-12-13';
  const now = Date.parse('2026-12-13T05:00:00Z');
  const at = '2026-12-13T01:00:00Z';
  const runs = [
    { day, source: 'storm', stage: 'discover', at, stats: { listed: 0, chunks: 0 }, warnings: [] },
    { day, source: 'bt', stage: 'discover', at, stats: { listed: 50, chunks: 3 }, warnings: [] },
    { day, source: 'bt', stage: 'fetch', at, stats: { items: 12, errors: 6, kept: 1 }, warnings: [] },
    ...['2026-12-11', '2026-12-12', day].map((d) => ({ day: d, source: 'cw', stage: 'fetch', at, stats: { items: 5, kept: 0 }, warnings: [] })),
  ];
  const out = healthIssues(runs, SETTINGS, ['財訊'], { day, now });
  assert.ok(out.includes('財訊今天被擋，已停止當天抓取'));
  assert.ok(out.some((x) => x.startsWith('風傳媒今天清單是 0 篇')));
  assert.ok(out.some((x) => x.startsWith('今周刊有 2 批沒有完成')));
  assert.ok(out.some((x) => x.startsWith('今周刊今天 6／12 篇抓取失敗')));
  assert.ok(out.some((x) => x.startsWith('天下雜誌連續 3 天沒有收錄')));
  assert.deepEqual(healthIssues([], SETTINGS, [], { day, now }), []);
});
