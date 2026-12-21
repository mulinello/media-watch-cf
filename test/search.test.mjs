// 精準搜尋（雙字切詞、篩選）與人工更正。後半段用 node:sqlite 建一個與 D1 相同結構的資料庫，實際跑 SQL。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import SETTINGS from '../config/settings.json' with { type: 'json' };
import SIGNALS from '../config/signals.json' with { type: 'json' };
import CLIENTS from '../config/clients.json' with { type: 'json' };
import AUTHORS from '../config/authors.json' with { type: 'json' };
import { tokens, indexText, parseQuery, parseFilters, buildWhere, fold, ftsRowid, textHash, cutBytes } from '../src/core/search.js';
import { applyOverride, splitAdvertisers, overrideAdvertisers } from '../src/core/overrides.js';
import { judge, save } from '../src/pipeline.js';
import { DB } from '../src/db.js';

// ---------- 純函式 ----------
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

test('查詢語法：兩字詞、AND、OR、排除、引號、單字', () => {
  assert.equal(parseQuery('全聯').match, '"全聯"');
  assert.equal(parseQuery('全聯 永續').match, '"全聯" AND "永續"');
  assert.equal(parseQuery('全聯 OR 好市多').match, '("全聯" OR "好市 市多")');
  assert.equal(parseQuery('國泰 -人壽').match, '"國泰" NOT "人壽"');
  assert.equal(parseQuery('"AI 伺服器"').match, '"ai 伺服 服器"');
  const only = parseQuery('-人壽');
  assert.equal(only.match, '');
  assert.equal(only.notMatch, '"人壽"', '只有排除詞時改用 NOT IN');
  const one = parseQuery('酒 -菸');
  assert.deepEqual(one.likes, ['酒']);
  assert.deepEqual(one.notLikes, ['菸']);
  assert.equal(parseQuery('酒 "').match, '');
});

test('篩選參數：丟掉不合法的值、日期顛倒自動對調、佔位符與參數一致', () => {
  const f = parseFilters(new URLSearchParams('source=bw,evil&verdict=sponsored,x&from=2026-12-10&to=2026-12-01&page=999&size=5&advertiser=國泰&client=富邦'), ['bw', 'cw']);
  assert.deepEqual(f.sources, ['bw']);
  assert.deepEqual(f.verdicts, ['sponsored']);
  assert.equal(f.from, '2026-12-01');
  assert.equal(f.to, '2026-12-10');
  assert.equal(f.page, 50);
  assert.equal(f.size, 10);
  const w = buildWhere(f, parseQuery('台電 -核電 酒'));
  assert.equal((w.sql.match(/\?/g) || []).length, w.args.length);
});

test('rowid 與內容雜湊穩定、在 48 位元內', () => {
  assert.equal(ftsRowid('www.bw.com/a'), ftsRowid('www.bw.com/a'));
  assert.notEqual(ftsRowid('www.bw.com/a'), ftsRowid('www.bw.com/b'));
  assert.ok(Number.isSafeInteger(ftsRowid('x')) && ftsRowid('x') < 2 ** 48);
  assert.equal(textHash('全聯 聯福'), textHash('全聯 聯福'));
  const ids = new Set(Array.from({ length: 20000 }, (_, i) => ftsRowid(`www.storm.mg/article/${i}`)));
  assert.equal(ids.size, 20000, '兩萬篇不碰撞');
});

test('人工更正：判定優先、依據註明誰改的與系統原判', () => {
  const c = { verdict: 'suspect', score: 40, reasons: ['弱訊號'], pendingAuthor: '某人' };
  const o = applyOverride(c, { verdict: 'sponsored', by_user: 'a@x.com', at: '2026-12-18T01:00:00Z', note: '內文有廣告標示' });
  assert.equal(o.verdict, 'sponsored');
  assert.equal(o.reasons[0], '人工更正為確定廣編（a@x.com，2026-12-18）');
  assert.ok(o.reasons.includes('說明：內文有廣告標示'));
  assert.ok(o.reasons.includes('系統原判：疑似廣編'));
  assert.ok(o.reasons.includes('弱訊號'), '規則依據保留對照');
  assert.equal(o.pendingAuthor, null);
  assert.equal(applyOverride(c, null), c);
  const adv = applyOverride(c, { advertiser: '台電', by_user: 'a@x.com' });
  assert.equal(adv.verdict, 'suspect', '只補廣告主時判定不變');
  assert.match(adv.reasons[0], /人工指定廣告主：台電/);
  // 重判多次不會累積人工依據
  assert.equal(applyOverride(o, { verdict: 'sponsored', by_user: 'a@x.com' }).reasons.filter((r) => r.startsWith('人工')).length, 1);
});

test('人工廣告主：拆分多家、去公司字尾，只有廣編與專訪進帳本', () => {
  assert.deepEqual(splitAdvertisers('國泰金控股份有限公司、富邦，富邦'), ['國泰金控', '富邦']);
  const idx = new Map([['國泰', '金融']]);
  assert.deepEqual(overrideAdvertisers({ verdict: 'sponsored', industries: ['能源'] }, { advertiser: '國泰、大亞' }, idx), [
    { advertiser: '國泰', isClient: true, industry: '金融' },
    { advertiser: '大亞', isClient: false, industry: '能源' },
  ]);
  assert.equal(overrideAdvertisers({ verdict: 'suspect' }, { advertiser: '國泰' }, idx), null);
});

// ---------- 用 node:sqlite 實際跑 D1 的 SQL ----------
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

const day = (n) => new Date(Date.now() - n * 86400e3).toISOString();
const ART = [
  { url: 'https://www.businessweekly.com.tw/a1', source: 'bw', title: '全聯攜手小農，打造永續供應鏈', author: '商周品牌內容中心', summary: '全聯福利中心推動在地採購', date: day(2) },
  { url: 'https://www.cw.com.tw/a2', source: 'cw', title: '國泰金控談淨零轉型', author: '王小明', summary: '專訪國泰金控董事長', date: day(5) },
  { url: 'https://www.storm.mg/a3', source: 'storm', title: '立法院審預算', author: '王小明', summary: '朝野協商', date: day(60) },
  { url: 'https://www.storm.mg/a4', source: 'storm', title: '台電儲能新布局 廣編特輯', author: '風傳媒企劃', summary: '台電與大亞合作', date: day(80) },
];

async function seed() {
  const d1 = new FakeD1();
  const db = new DB(d1);
  const rt = { db, settings: SETTINGS, ctx: await db.loadContext() };
  rt.ctx.authors.journalist.push('王小明');
  const rows = ART.map((a) => judge(rt, { ...a, id: a.url.replace('https://', ''), firstSeen: a.date, authorProvided: true }));
  await db.upsertMany(rows);
  return { d1, db, rt, rows };
}
const find = async (db, qs, q = '') => db.search(parseFilters(new URLSearchParams(qs), Object.keys(SETTINGS.sources)), parseQuery(q));

test('D1：兩字詞、排除、單字、篩選疊加', async () => {
  const { db } = await seed();
  assert.deepEqual((await find(db, '', '全聯')).items.map((x) => x.source), ['bw']);
  assert.equal((await find(db, '', '永續 全聯')).total, 1);
  assert.equal((await find(db, '', '全聯 OR 台電')).total, 2);
  assert.equal((await find(db, '', '-全聯')).total, 3);
  assert.equal((await find(db, '', '審')).total, 1, '單一中文字走 LIKE');
  assert.equal((await find(db, 'source=storm', '台電')).total, 1);
  assert.equal((await find(db, 'source=bw', '台電')).total, 0);
  const r = await find(db, 'verdict=sponsored', '');
  assert.ok(r.items.every((x) => x.verdict === 'sponsored') && r.total >= 1);
  assert.ok(r.items[0].reasons.length, '每筆帶判定依據');
  assert.equal((await find(db, `from=${day(10).slice(0, 10)}`, '')).total, 2, '日期區間');
  const f = await find(db, '', '全聯');
  assert.ok(f.facets.sourceVerdict.length, '有關鍵字時回分面');
  assert.deepEqual(f.facets.months.map((m) => m.n), [1], '月份分布');
});

test('D1：重判內容沒變不重寫索引；人工更正後重判沿用並可依廣告主找到', async () => {
  const { db, rt, d1 } = await seed();
  const before = d1.db.prepare('SELECT COUNT(*) AS n FROM articles_fts').get().n;
  assert.equal(before, ART.length);
  const id = 'www.cw.com.tw/a2';
  const original = await db.articleById(id);
  assert.ok(original.ftsHash);
  await db.setOverride(id, { verdict: 'sponsored', advertiser: '國泰金控', note: '內文標示合作' }, 'sales@x.com');
  rt.ctx = await db.loadContext();
  await db.upsertMany([judge(rt, await db.articleById(id))]);
  // 全庫重判再跑一次：更正仍在
  rt.ctx = await db.loadContext();
  await db.upsertMany((await db.articlesAfter('', 100)).map((r) => judge(rt, r)));
  const a = await db.articleById(id);
  assert.equal(a.verdict, 'sponsored');
  assert.match(a.reasons[0], /人工更正為確定廣編（sales@x.com/);
  assert.equal(d1.db.prepare('SELECT COUNT(*) AS n FROM articles_fts').get().n, ART.length, '索引沒有重複列');
  const byAdv = await find(db, 'advertiser=國泰', '');
  assert.deepEqual(byAdv.items.map((x) => x.id), [id]);
  assert.equal(byAdv.items[0].override.by, 'sales@x.com');
  assert.equal((await find(db, 'corrected=1', '')).total, 1);
  assert.equal((await find(db, '', '國泰金控')).total, 1, '人工廣告主寫進索引');
  const ledger = d1.db.prepare('SELECT advertiser FROM ledger WHERE article_id = ?').all(id);
  assert.deepEqual(ledger.map((x) => x.advertiser), ['國泰'], '人工寫的「國泰金控」與規則一樣歸到客戶國泰');
});

test('D1：一般報導 45 天後刪除，廣編長期保留，索引同步刪除', async () => {
  const { db, d1 } = await seed();
  const removed = await db.prune(45, 1095);
  assert.equal(removed, 1, '只刪 60 天前的一般報導');
  assert.ok(await db.articleById('www.storm.mg/a4'), '80 天前的廣編保留');
  assert.equal(await db.articleById('www.storm.mg/a3'), null);
  assert.equal(d1.db.prepare('SELECT COUNT(*) AS n FROM articles_fts').get().n, ART.length - 1);
  assert.equal((await find(db, '', '立法院')).total, 0);
});

test('查詢與參數上限：單字 OR、詞數、頁碼整數、LIKE 位元組', () => {
  const q = parseQuery('酒 OR 台電');
  assert.equal(q.match, '', '含單字的組不併進 MATCH');
  assert.deepEqual(q.mixed, [{ match: '"台電"', likes: ['酒'] }]);
  const many = parseQuery(Array.from({ length: 60 }, (_, i) => String.fromCharCode(0x4e00 + i)).join(' '));
  const w = buildWhere(parseFilters(new URLSearchParams(), ['bw']), many);
  assert.ok(w.args.length < 100, `參數 ${w.args.length} 個`);
  const sp = (s) => parseFilters(new URLSearchParams(s), ['bw']);
  assert.equal(sp('page=1.5').page, 1);
  assert.equal(sp('page=99').page, 50);
  assert.equal(sp('size=abc').size, 50);
  assert.ok(new TextEncoder().encode(sp('advertiser=' + '國'.repeat(40)).advertiser).length <= 40);
  assert.equal(cutBytes('台積電'), '台積電');
});

test('D1：單字 OR 詞也找得到只含單字的文章；產業篩選後概覽只算該產業', async () => {
  const { db } = await seed();
  assert.equal((await find(db, '', '審 OR 台電')).total, 2, '「審」或「台電」');
  assert.equal((await find(db, '', '審 全聯')).total, 0, '單字與詞同時要有');
  const ind = (await db.articleById('www.storm.mg/a4')).industries[0];
  if (ind) {
    const r = await find(db, `industry=${encodeURIComponent(ind)}`, '台電');
    const n = r.facets.sourceVerdict.reduce((s, x) => s + x.n, 0);
    assert.equal(n, r.total, '概覽比例與篩選後篇數一致');
  }
});

test('D1：寫回前重讀人工更正，舊快照不會蓋掉剛做的更正', async () => {
  const { db, rt } = await seed();
  const id = 'www.cw.com.tw/a2';
  rt.ctx = await db.loadContext(); // 快照：還沒有更正
  const stale = (await db.articlesAfter('', 100)).map((r) => judge(rt, r));
  await db.setOverride(id, { verdict: 'sponsored', advertiser: null, note: null }, 'sales@x.com'); // 這時有人更正
  await save(rt, stale);
  assert.equal((await db.articleById(id)).verdict, 'sponsored');
});

test('D1：一次刪 900 篇以內，查詢次數壓在 50 次內', async () => {
  const { db, d1 } = await seed();
  let n = 0;
  const prep = d1.prepare.bind(d1);
  d1.prepare = (sql) => (n++, prep(sql));
  await db.prune(45, 1095);
  assert.ok(n < 50, `${n} 句`);
});

test('第二輪：清單去重、跳脫後 LIKE 不超過 50 bytes、超量條件回報', () => {
  const f = parseFilters(new URLSearchParams('source=bw,bw,bw&verdict=' + Array(20).fill('sponsored').join(',') + '&industry=' + Array.from({ length: 30 }, (_, i) => 'x' + (i % 3)).join(',')), ['bw', 'cw']);
  assert.deepEqual(f.sources, ['bw']);
  assert.deepEqual(f.verdicts, ['sponsored']);
  assert.equal(f.industries.length, 3);
  const w = buildWhere({ ...parseFilters(new URLSearchParams(), ['bw']), advertiser: '%'.repeat(40) }, parseQuery(''));
  assert.ok(w.args.every((x) => typeof x !== 'string' || new TextEncoder().encode(x).length <= 50));
  const q = parseQuery(Array.from({ length: 15 }, (_, i) => String.fromCharCode(0x4e00 + i)).join(' ') + ' ' + Array.from({ length: 10 }, (_, i) => '-' + String.fromCharCode(0x4f00 + i)).join(' '));
  assert.equal(q.dropped, 5);
});

test('D1：改判定不帶說明時沿用資料庫當下的說明', async () => {
  const { db } = await seed();
  const id = 'www.cw.com.tw/a2';
  await db.setOverride(id, { verdict: 'exec', note: '主管寫的說明' }, 'vp@x.com');
  await db.setOverride(id, { verdict: 'sponsored', keepNote: true }, 'sales@x.com');
  const o = await db.getOverride(id);
  assert.equal(o.note, '主管寫的說明');
  assert.equal(o.verdict, 'sponsored');
});

test('2026-12-21 復核：品牌專輯存檔判廣編但不寫帳本', () => {
  const rt = { ctx: { signals: SIGNALS, clients: CLIENTS, authors: AUTHORS, overrides: new Map() }, settings: { sources: { storm: { campaignBaseline: '2026-12-14' } } } };
  const base = { source: 'storm', url: 'https://events.storm.mg/campaign/sinyi/', id: 'events.storm.mg/campaign/sinyi', title: '信義房屋品牌專輯', zone: true, authorProvided: false };
  const old = judge(rt, { ...base, firstSeen: '2026-12-13T02:00:00Z' });
  assert.equal(old.verdict, 'sponsored');
  assert.equal(old.archive, true);
  assert.deepEqual(old.advertisers, []);
  const fresh = judge(rt, { ...base, firstSeen: '2026-12-28T02:00:00Z' });
  assert.equal(fresh.archive, false);
  assert.ok(fresh.advertisers.length >= 1);
});

test('風傳媒歷年專輯存檔預設不列，勾選或查單篇才出現', () => {
  const base = buildWhere(parseFilters(new URLSearchParams(), ['storm']), parseQuery(''));
  assert.match(base.sql, /a\.archive = 0/);
  const on = buildWhere(parseFilters(new URLSearchParams('archive=1'), ['storm']), parseQuery(''));
  assert.doesNotMatch(on.sql, /archive/);
  const one = buildWhere({ ...parseFilters(new URLSearchParams(), ['storm']), idEq: 'x' }, parseQuery(''));
  assert.doesNotMatch(one.sql, /archive/);
});
