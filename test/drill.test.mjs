import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchHref } from '../public/js/drill.js';

// 模擬 main.js：去掉 #，依 / 切段後各段解碼一次，search 取 sec 之後的段落再組回
const route = (hash) => {
  const [sec, ...rest] = hash.slice(1).split('/').map((x) => decodeURIComponent(x));
  return { sec, sp: new URLSearchParams(rest.join('/')) };
};

test('searchHref：名稱含 & = / 與空白也能完整還原', () => {
  const h = searchHref({ verdict: ['sponsored', 'exec'], from: '2026-11-22', to: '2026-12-21', source: 'bw', advertiser: 'P&G / 寶僑 = 好', industry: '金融' });
  const { sec, sp } = route(h);
  assert.equal(sec, 'search');
  assert.equal(sp.get('verdict'), 'sponsored,exec');
  assert.equal(sp.get('from'), '2026-11-22');
  assert.equal(sp.get('to'), '2026-12-21');
  assert.equal(sp.get('source'), 'bw');
  assert.equal(sp.get('advertiser'), 'P&G / 寶僑 = 好');
  assert.equal(sp.get('industry'), '金融');
});

test('searchHref：作者與全部期間', () => {
  const { sp } = route(searchHref({ verdict: ['sponsored', 'suspect'], range: '', author: '王 小明', source: 'storm' }));
  assert.equal(sp.get('author'), '王 小明');
  assert.equal(sp.get('range'), '');
  assert.equal(sp.has('from'), false);
});
