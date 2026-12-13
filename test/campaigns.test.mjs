// 檔期推估：相隔不超過 3 週串成一檔、近 2 週有新文標進行中、主題取系列名或共同關鍵字
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { campaignsOf, campaignsByAdvertiser, themeOf } from '../src/core/campaigns.js';

const now = Date.parse('2026-12-13T04:00:00Z');
const R = (date, source = 'bt', title = '一般標題', extra = {}) => ({ source, verdict: 'sponsored', date, month: date.slice(0, 7), title, url: `https://x/${date}/${source}`, ...extra });

test('相隔 21 天內算同一檔，超過就切開', () => {
  const c = campaignsOf([R('2026-09-01'), R('2026-09-20'), R('2026-10-11'), R('2026-11-05')], { now });
  assert.equal(c.length, 2);
  assert.deepEqual([c[1].start, c[1].end, c[1].n, c[1].days], ['2026-09-01', '2026-10-11', 3, 41]);
  assert.deepEqual([c[0].start, c[0].n], ['2026-11-05', 1], '新的檔期排前面');
});

test('最後一篇在 14 天內標進行中', () => {
  const [a] = campaignsOf([R('2026-12-01')], { now });
  assert.equal(a.active, true);
  const [b] = campaignsOf([R('2026-11-20')], { now });
  assert.equal(b.active, false);
});

test('媒體組合與高層專訪數', () => {
  const [c] = campaignsOf([R('2026-12-01', 'bt'), R('2026-12-02', 'storm'), R('2026-12-03', 'storm', 'x', { verdict: 'exec' })], { now });
  assert.deepEqual(c.bySource, { bt: 1, storm: 2 });
  assert.equal(c.exec, 1);
});

test('缺日期的列用月份第一天並標不精確', () => {
  const [c] = campaignsOf([{ source: 'bw', verdict: 'sponsored', date: null, month: '2026-11', title: 't', url: 'u' }], { now });
  assert.equal(c.start, '2026-11-01');
  assert.equal(c.approx, true);
});

test('主題優先採系列名', () => {
  const t = themeOf(['【永續金融新視野】綠色債券怎麼買', '【永續金融新視野】轉型金融的下一步', '退休規劃一次看懂'], '國泰');
  assert.deepEqual(t, { theme: '永續金融新視野', basis: 'series' });
  assert.equal(themeOf(['淨零學院｜碳費上路', '淨零學院｜企業盤查'], 'x').theme, '淨零學院');
});

test('沒有系列名時取標題共同關鍵字，排除廣告主名', () => {
  const t = themeOf(['國泰攜手社區推動高齡照護', '高齡照護的數位轉型', '國泰談高齡照護人才'], '國泰');
  assert.equal(t.basis, 'keywords');
  assert.ok(t.theme.includes('高齡照護'), t.theme);
  assert.ok(!t.theme.includes('國泰'));
  assert.equal(themeOf(['台積電ESG論壇揭幕 半導體綠色製造', '半導體綠色製造的關鍵', 'AI 與綠色製造'], '台積電').theme, '綠色製造・半導體', '相接的片段不重複列');
  assert.ok(!themeOf(['黃仁勳恢復輝達執行長職務', '黃仁勳不該當輝達執行長', '輝達執行長聽證'], '輝達').theme.includes('達執'), '不切出跨廣告主名的片段');
  assert.equal(themeOf(['只有一篇的標題'], 'x').basis, 'title');
});

test('依廣告主分組，略過未辨識廣告主', () => {
  const list = campaignsByAdvertiser(
    [
      { advertiser: '國泰', is_client: 1, industry: '金融', ...R('2026-12-01') },
      { advertiser: '國泰', is_client: 1, industry: '金融', ...R('2026-12-05', 'cw') },
      { advertiser: '', is_client: 0, industry: null, ...R('2026-12-05') },
      { advertiser: '台灣好食', is_client: 0, industry: null, ...R('2026-10-01') },
    ],
    { now }
  );
  assert.deepEqual(list.map((a) => a.name), ['國泰', '台灣好食']);
  assert.equal(list[0].campaigns[0].n, 2);
  assert.equal(list[0].isClient, true);
});
