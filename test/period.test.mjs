import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from '../public/js/period.js';
import { rangeBetween } from '../src/core/dashboard.js';

// 2026-12-21 10:00 台北
const NOW = Date.parse('2026-12-21T02:00:00Z');

test('全站期間：近 N 天、本月、上個月依今天重算', () => {
  assert.deepEqual(resolve({ key: '7' }, NOW), { key: '7', days: 7, from: '2026-12-15', to: '2026-12-21', label: '近 7 天' });
  assert.equal(resolve(null, NOW).key, '30');
  assert.deepEqual(resolve({ key: 'month' }, NOW), { key: 'month', from: '2026-12-01', to: '2026-12-21', label: '本月' });
  assert.deepEqual(resolve({ key: 'lastMonth' }, NOW), { key: 'lastMonth', from: '2026-11-01', to: '2026-11-30', label: '上個月' });
  // 一月的上個月跨年
  assert.deepEqual(resolve({ key: 'lastMonth' }, Date.parse('2027-01-05T02:00:00Z')), { key: 'lastMonth', from: '2026-12-01', to: '2026-12-31', label: '上個月' });
});

test('全站期間：自訂起迄會排序、跨年加年份，壞值退回近 30 天', () => {
  assert.equal(resolve({ key: 'custom', from: '2026-12-10', to: '2026-12-01' }, NOW).from, '2026-12-01');
  assert.equal(resolve({ key: 'custom', from: '2026-12-01', to: '2026-12-10' }, NOW).label, '12/01–12/10');
  assert.equal(resolve({ key: 'custom', from: '2025-12-01', to: '2026-01-10' }, NOW).label, '2025/12/01–2026/01/10');
  assert.equal(resolve({ key: 'custom', from: 'x', to: '2026-12-10' }, NOW).key, '30');
  assert.equal(resolve({ key: '12' }, NOW).key, '30');
});

test('儀表板指定起訖：前一期取等長的前一段', () => {
  assert.deepEqual(rangeBetween('2026-12-01', '2026-12-10'), { from: '2026-12-01', to: '2026-12-10', prevFrom: '2026-11-21', prevTo: '2026-11-30', days: 10 });
  assert.equal(rangeBetween('2026-12-21', '2026-12-21').days, 1);
});
