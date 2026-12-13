import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeStats, parseRange, statsCsv } from '../src/core/stats.js';
import { advertisersOf, summarizeAdvertisers } from '../src/core/advertisers.js';

const rows = [
  { article_id: 'a1', advertiser: '台電', is_client: 1, industry: '能源', source: 'storm', verdict: 'sponsored', day: '2026-12-10' },
  { article_id: 'a1', advertiser: '安聯', is_client: 1, industry: '金融', source: 'storm', verdict: 'sponsored', day: '2026-12-10' },
  { article_id: 'a2', advertiser: '', is_client: 0, industry: null, source: 'storm', verdict: 'sponsored', day: '2026-12-11' },
  { article_id: 'a3', advertiser: '台電', is_client: 1, industry: '能源', source: 'bw', verdict: 'exec', day: '2026-12-12' },
];

test('統計：篇數以文章去重，未辨識另計，產業未分類排最後', () => {
  const s = summarizeStats(rows, ['storm', 'bw', 'cw']);
  assert.equal(s.total.articles, 3);
  assert.equal(s.total.exec, 1);
  assert.equal(s.sources.storm.articles, 2);
  assert.equal(s.sources.storm.unidentified, 1);
  assert.equal(s.sources.cw.articles, 0);
  assert.deepEqual(s.total.advertisers[0], { name: '台電', isClient: true, industry: '能源', articles: 2, sources: ['bw', 'storm'] });
  assert.equal(s.sources.storm.industries.at(-1).name, '未分類');
});

test('期間：預設近 30 天、顛倒回錯誤、最長 400 天', () => {
  const now = Date.parse('2026-12-13T04:00:00Z');
  assert.deepEqual(parseRange(null, null, now), { from: '2026-11-14', to: '2026-12-13' });
  assert.ok(parseRange('2026-12-10', '2026-12-01', now).error);
  assert.equal(parseRange('2020-01-01', '2026-12-13', now).from, '2025-11-08');
});

test('CSV 有 BOM、引號跳脫、未辨識列', () => {
  const s = summarizeStats(rows, ['storm']);
  const csv = statsCsv(s, { storm: '風傳媒' }, { from: '2026-12-01', to: '2026-12-13' });
  assert.ok(csv.startsWith('﻿'));
  assert.match(csv, /"風傳媒","（未辨識廣告主）","","","1"/);
});

test('帳本：認不出廣告主的廣編記空字串，廣告主清單略過', () => {
  const ctx = { clients: { industries: [] }, authors: new Map(), roster: [], signals: {} };
  const out = advertisersOf({ verdict: 'sponsored', clients: [], author: '', industries: ['醫療'] }, ctx);
  assert.deepEqual(out, [{ advertiser: '', isClient: false, industry: '醫療' }]);
  const list = summarizeAdvertisers([{ advertiser: '', is_client: 0, industry: null, source: 'storm', month: '2026-12', n: 3, first: '2026-12-01', last: '2026-12-02' }]);
  assert.equal(list.length, 0);
});
