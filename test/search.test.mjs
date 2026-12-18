import test from 'node:test';
import assert from 'node:assert/strict';
import { tokens, indexText, parseQuery, parseFilters, buildWhere, fold } from '../src/core/search.js';
import { applyOverride } from '../src/pipeline.js';
import { can, resolveUser } from '../src/auth.js';

test('中文雙字切詞，英數小寫單字，全形轉半形', () => {
  assert.deepEqual(tokens('全聯福利中心'), ['全聯', '聯福', '福利', '利中', '中心']);
  assert.deepEqual(tokens('TSMC 台積電'), ['tsmc', '台積', '積電']);
  assert.deepEqual(tokens('ＡＩ伺服器'), ['ai', '伺服', '服器']);
  assert.deepEqual(tokens('酒'), ['酒']);
  assert.equal(fold('Ｐowered'), 'powered');
});

test('索引文字包含標題、作者、客戶與廣告主', () => {
  const t = indexText({ title: '儲能新商機', author: '台電', clients: ['台電'], advertisers: [{ advertiser: '大亞' }] }).split(' ');
  assert.ok(t.includes('儲能') && t.includes('台電') && t.includes('大亞'));
});

test('兩個字的企業名也查得到（trigram 做不到的情況）', () => {
  const q = parseQuery('全聯');
  assert.equal(q.match, '"全聯"');
  assert.deepEqual(q.terms, ['全聯']);
});

test('多詞 AND、OR、排除、引號片語', () => {
  assert.equal(parseQuery('全聯 永續').match, '"全聯" AND "永續"');
  assert.equal(parseQuery('全聯 OR 好市多').match, '("全聯" OR "好市" "市多")'.replace('"好市" "市多"', '"好市 市多"'));
  assert.equal(parseQuery('國泰 -人壽').match, '"國泰" NOT "人壽"');
  assert.equal(parseQuery('"AI 伺服器"').match, '"ai 伺服 服器"');
});

test('單一中文字改用 LIKE，引號不會跑出片語', () => {
  const q = parseQuery('酒 "');
  assert.equal(q.match, '');
  assert.deepEqual(q.likes, ['酒']);
  const w = buildWhere(parseFilters(new URLSearchParams(''), ['bw']), q);
  assert.match(w.sql, /LIKE \? ESCAPE/);
  assert.deepEqual(w.args, ['%酒%', '%酒%']);
});

test('篩選參數：丟掉不合法的值、日期顛倒自動對調', () => {
  const f = parseFilters(new URLSearchParams('source=bw,evil&verdict=sponsored,x&from=2026-12-10&to=2026-12-01&page=999&size=5'), ['bw', 'cw']);
  assert.deepEqual(f.sources, ['bw']);
  assert.deepEqual(f.verdicts, ['sponsored']);
  assert.equal(f.from, '2026-12-01');
  assert.equal(f.to, '2026-12-10');
  assert.equal(f.page, 50);
  assert.equal(f.size, 10);
  const w = buildWhere(f, parseQuery('台電'));
  assert.equal((w.sql.match(/\?/g) || []).length, w.args.length, '佔位符數與參數數一致');
});

test('人工更正優先，並註明是誰改的', () => {
  const c = { verdict: 'suspect', score: 40, reasons: ['弱訊號'], pendingAuthor: '某人' };
  const o = applyOverride(c, { verdict: 'sponsored', by_user: 'a@x.com' });
  assert.equal(o.verdict, 'sponsored');
  assert.equal(o.reasons[0], '人工更正（a@x.com）');
  assert.equal(o.pendingAuthor, null);
  assert.equal(applyOverride(c, null), c);
  assert.equal(applyOverride(c, { advertiser: '台電' }), c, '只補廣告主時判定不變');
});

test('角色權限：管理員 > 總經理 > 副總經理 > 業務', () => {
  assert.ok(can({ role: 'admin' }, 'gm'));
  assert.ok(can({ role: 'gm' }, 'vp'));
  assert.ok(!can({ role: 'gm' }, 'admin'), '總經理看不到逐筆操作紀錄、不能管帳號');
  assert.ok(can({ role: 'vp' }, 'vp'));
  assert.ok(!can({ role: 'vp' }, 'gm'));
  assert.ok(!can({ role: 'sales' }, 'vp'));
  assert.ok(can({ role: 'sales' }, 'sales'));
  assert.ok(!can(null, 'sales'));
});

test('沒有資料庫時：ADMIN_EMAILS 是管理員，ALLOWED_EMAILS 是業務，其他拒絕', async () => {
  const env = { ADMIN_EMAILS: 'boss@x.com', ALLOWED_EMAILS: 'a@x.com,@team.com' };
  assert.equal((await resolveUser('BOSS@x.com', env)).role, 'admin');
  assert.equal((await resolveUser('b@team.com', env)).role, 'sales');
  assert.equal((await resolveUser('evil@y.com', env)).status, 403);
});
