// 總覽儀表板：篇數去重、前期比較只在資料完整時給、時間軸補空白日、收錄前標不完整
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboard, dashRange, bucketOf } from '../src/core/dashboard.js';

const now = Date.parse('2026-12-13T04:00:00Z');
const S = ['storm', 'bt', 'cw'];
const R = (id, date, advertiser = '', extra = {}) => ({ article_id: id, advertiser, is_client: 0, industry: null, source: 'bt', verdict: 'sponsored', date, month: date.slice(0, 7), ...extra });

test('期間起訖與前一期', () => {
  assert.deepEqual(dashRange(7, now), { from: '2026-12-07', to: '2026-12-13', prevFrom: '2026-11-30', prevTo: '2026-12-06', days: 7 });
  assert.equal(bucketOf(30), 'day');
  assert.equal(bucketOf(90), 'week');
});

test('一篇對多家廣告主只算一篇；高層專訪分開算', () => {
  const d = buildDashboard({
    rows: [R('a', '2026-12-12', '台電', { is_client: 1, industry: '能源' }), R('a', '2026-12-12', '經濟部', { industry: '政府' }), R('b', '2026-12-13', '', { verdict: 'exec', source: 'cw' })],
    range: dashRange(7, now),
    sourceIds: S,
    coverageStart: '2026-12-11',
    now,
  });
  assert.equal(d.kpi.sponsored.value, 1);
  assert.equal(d.kpi.exec.value, 1);
  assert.equal(d.kpi.unidentified.value, 1);
  assert.deepEqual([d.kpi.advertisers.value, d.kpi.advertisers.clients, d.kpi.advertisers.outside], [2, 1, 1]);
  assert.equal(d.timeline.length, 7, '空白日也要有一格');
  assert.equal(d.timeline.find((t) => t.key === '2026-12-12').bySource.bt, 1);
  assert.deepEqual(d.sources.map((s) => [s.id, s.sponsored, s.exec]), [['storm', 0, 0], ['bt', 1, 0], ['cw', 0, 1]]);
});

test('收錄開始前的日期標不完整，前一期沒有完整資料就不給比較值', () => {
  const d = buildDashboard({ rows: [R('a', '2026-12-08')], range: dashRange(7, now), sourceIds: S, coverageStart: '2026-12-11', now });
  assert.equal(d.range.comparable, false);
  assert.equal(d.kpi.sponsored.prev, null);
  assert.equal(d.timeline.find((t) => t.key === '2026-12-08').partial, true);
  assert.equal(d.timeline.find((t) => t.key === '2026-12-11').partial, false);
});

test('資料完整時給前期值；前一期的列不算進本期', () => {
  const d = buildDashboard({ rows: [R('a', '2026-12-01'), R('b', '2026-12-02'), R('c', '2026-12-10')], range: dashRange(7, now), sourceIds: S, coverageStart: '2026-11-01', now });
  assert.equal(d.kpi.sponsored.value, 1);
  assert.equal(d.kpi.sponsored.prev, 2);
});

test('進行中檔期＝近 14 天內還有新文的廣告主；新進＝本期第一次出現', () => {
  const d = buildDashboard({
    rows: [R('a', '2026-12-10', '甲'), R('b', '2026-12-10', '乙')],
    advertisersAll: [{ advertiser: '甲', first: '2026-12-10', last: '2026-12-10' }, { advertiser: '乙', first: '2026-10-01', last: '2026-12-10' }, { advertiser: '丙', first: '2026-09-01', last: '2026-11-01' }],
    range: dashRange(7, now),
    sourceIds: S,
    now,
  });
  assert.equal(d.kpi.activeCampaigns.value, 2);
  assert.equal(d.kpi.advertisers.newcomers, 1);
});

test('90 天以週為單位', () => {
  const d = buildDashboard({ rows: [R('a', '2026-12-10'), R('b', '2026-12-08')], range: dashRange(90, now), sourceIds: S, now });
  const wk = d.timeline.find((t) => t.key === '2026-12-07');
  assert.equal(wk.total, 2);
  assert.equal(wk.end, '2026-12-13');
});

test('廣告主附各家篇數；未辨識占比', () => {
  const d = buildDashboard({ rows: [R('a', '2026-12-12', '甲'), R('b', '2026-12-12', '甲', { source: 'cw' }), R('c', '2026-12-12')], range: dashRange(7, now), sourceIds: S, now });
  assert.deepEqual(d.advertisers[0].bySource, { bt: 1, cw: 1 });
  assert.equal(Math.round(d.kpi.unidentified.share * 100), 33);
});

test('檔期時間軸：期間前就結束的不列，進行中排前面', async () => {
  const { timelineCampaigns } = await import('../src/core/dashboard.js');
  const t = timelineCampaigns(
    [
      { name: '甲', isClient: true, campaigns: [{ start: '2026-12-01', end: '2026-12-05', n: 2, exec: 0, bySource: {}, theme: null, active: false }, { start: '2026-10-01', end: '2026-10-05', n: 1, exec: 0, bySource: {}, theme: null, active: false }] },
      { name: '乙', isClient: false, campaigns: [{ start: '2026-12-10', end: '2026-12-12', n: 3, exec: 1, bySource: {}, theme: 'x', active: true }] },
    ],
    dashRange(30, now)
  );
  assert.equal(t.total, 2);
  assert.deepEqual(t.items.map((c) => c.advertiser), ['乙', '甲']);
});
