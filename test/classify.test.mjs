// 判定規則回歸測試。2026-12-11 起，還原測試報告第六節的已知誤判改為「已修正」並鎖住。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import SIGNALS from '../config/signals.json' with { type: 'json' };
import CLIENTS from '../config/clients.json' with { type: 'json' };
import AUTHORS from '../config/authors.json' with { type: 'json' };
import { classify, termIn, matchClients, gate, inWindow, idOf, shouldKeep } from '../src/core/classify.js';

const ctx = { signals: SIGNALS, clients: CLIENTS, authors: { ...AUTHORS, journalist: ['王小明', '程倚華', '林宏達'], auto: ['張自動'] } };
const C = (o) => classify({ source: 'bt', url: 'https://x/a', title: '', summary: '', authorProvided: true, ...o }, ctx);

test('官方徽章直接 100 分', () => {
  const r = C({ title: '一般標題', author: '王小明', badge: '天下徽章：贊助' });
  assert.equal(r.verdict, 'sponsored');
  assert.equal(r.score, 100);
});

test('作者在廣編名冊（包含比對）', () => {
  assert.equal(C({ title: '綠色金融新局', author: '今周刊整合傳播企劃製作', sponsor: '-' }).verdict, 'sponsored');
});

test('今周整傳署名標「XX 提供」或提供者欄未讀，判疑似不進確定廣編', () => {
  const a = C({ title: '南投觀光新亮點', author: '今周刊整合傳播企劃製作', sponsor: '南投縣政府' });
  assert.equal(a.verdict, 'suspect');
  assert.match(a.reasons.join(), /新聞稿轉發/);
  assert.equal(C({ title: '中信金控永續布局', author: '今周刊整合傳播企劃製作', sponsor: '中信金控' }).verdict, 'suspect');
  assert.equal(C({ title: '綠色金融新局', author: '今周刊整合傳播企劃製作' }).verdict, 'suspect');
  // 標題另有廣編字樣仍算確定
  assert.equal(C({ title: '【廣編企劃】中信金控永續布局', author: '今周刊整合傳播企劃製作', sponsor: '中信金控' }).verdict, 'sponsored');
  // 別家媒體不受影響
  assert.equal(C({ source: 'cw', title: '綠色金融新局', author: '今周刊整合傳播企劃製作' }).verdict, 'sponsored');
  // 內文裡的整傳署名本身不算另有廣編字樣
  assert.equal(C({ title: '中信金控永續布局', author: '整合傳播企劃製作', sponsor: '中信金控', bodyMarks: ['整合傳播企劃製作'] }).verdict, 'suspect');
  assert.equal(C({ title: '中信金控永續布局', author: '整合傳播企劃製作', sponsor: '中信金控', bodyMarks: ['整合傳播企劃製作', '本文為廣編'] }).verdict, 'sponsored');
});

test('作者掛品牌名', () => {
  for (const a of ['Powered by 野村投信', 'Powered by 安聯投信', '廣編企劃']) assert.equal(C({ title: '普通標題', author: a }).verdict, 'sponsored', a);
  // 只靠機構名作者、沒有官方標示的列疑似
  for (const a of ['富邦產險', '玉山銀行', '臺灣企銀', '電通行銷傳播集團']) assert.equal(C({ source: 'cw', title: '普通標題', author: a }).verdict, 'suspect', a);
  assert.equal(C({ source: 'cw', title: '普通標題', author: '玉山銀行', badge: '贊助' }).verdict, 'sponsored');
});

test('轉載來源不算廣編，鉅亨網、民視已補進排除清單', () => {
  for (const a of ['中央社', '經濟日報', '鉅亨網編譯羅昀玫', '民視新聞網 財經中心綜合報導']) assert.equal(C({ title: '美股收盤', author: a }).verdict, 'editorial', a);
});

test('媒體自家單位與「整理」署名歸為一般報導', () => {
  for (const a of ['今周文化事業', '數位內容部', '國際中心', '陳小華 整理']) assert.equal(C({ title: '普通', author: a }).verdict, 'editorial', a);
});

test('多人頓號共同署名 → 疑似', () => {
  assert.equal(C({ title: '普通', author: '陳一、林二、張三' }).verdict, 'suspect');
});

test('5 字以上純中文作者視為機構（疑似）', () => {
  assert.equal(C({ title: '普通', author: '遲早要退休' }).verdict, 'suspect');
});

test('已確認記者與自動歸類記者 → 一般', () => {
  assert.equal(C({ title: '央行理監事會', author: '王小明' }).verdict, 'editorial');
  const r = C({ title: '央行理監事會', author: '張自動' });
  assert.equal(r.verdict, 'editorial');
  assert.match(r.reasons.join(), /自動歸為記者/);
});

test('不認識的作者 → 疑似並列入待判定', () => {
  const r = C({ title: '普通', author: '李四' });
  assert.equal(r.verdict, 'suspect');
  assert.equal(r.pendingAuthor, '李四');
});

test('風傳媒作者有站內作者頁 → 一般，不進待判定', () => {
  const r = C({ source: 'storm', title: '普通', author: '李四', authorUrl: 'https://www.storm.mg/author/12345' });
  assert.equal(r.verdict, 'editorial');
  assert.equal(r.pendingAuthor, null);
});

test('高層專訪：職稱＋線索詞', () => {
  assert.equal(C({ title: '專訪台達電董事長：AI 電源的下一步', author: '王小明' }).verdict, 'exec');
});

test('英文客戶名整詞比對', () => {
  assert.equal(termIn('補充 Omega-3 的好處', 'Omega'), false);
  assert.equal(termIn('OMEGA 新錶', 'Omega'), true);
  assert.equal(termIn('SOLVE problems', 'LV'), false);
  assert.equal(termIn('LV 與 Dior', 'LV'), true, '快取的 RegExp 重複使用仍正確');
});

test('strict 產業：品牌只在摘要出現一次不算', () => {
  const m = matchClients({ title: '年終送禮指南', summary: '今年熱門品牌包括卡地亞' }, ctx.clients);
  assert.ok(!m.industries.includes('精品鐘錶'));
});

test('已修正：短客戶名不再誤觸（華南地區、陽明交大、微風徐徐、長榮大學）', () => {
  for (const t of ['華南地區暴雨成災', '陽明交大研究團隊發表新藥', '秋天微風徐徐的午後', '長榮大學招生']) {
    assert.deepEqual(matchClients({ title: t, summary: '' }, ctx.clients).clients, [], t);
  }
  assert.ok(matchClients({ title: '華南金控發表永續報告', summary: '' }, ctx.clients).clients.length);
});

test('已修正：「品牌提供」是圖片來源，不判確定廣編', () => {
  assert.equal(C({ title: '冬季旅遊新選擇', summary: '（圖片來源：品牌提供）今年冬天', author: '王小明' }).verdict, 'editorial');
});

test('已修正：商周 /indep/ 不再當廣編專區（pipeline 把 bw 的 zone 設為 false）', () => {
  assert.equal(C({ source: 'bw', title: '付4千元吃一頓自助餐，你肯嗎？', author: '程倚華', zone: false }).verdict, 'editorial');
});

test('閘門與視窗', () => {
  assert.ok(gate({ url: 'https://a/b.jpg', title: 'x' }));
  assert.ok(gate({ url: 'https://a/b', title: ' ' }));
  assert.equal(gate({ url: 'https://a/b', title: 'ok' }), null);
  const now = Date.parse('2026-12-10T00:00:00Z');
  assert.equal(inWindow('2026-12-01', 30, now), true);
  assert.equal(inWindow('2026-10-01', 30, now), false);
  assert.equal(inWindow(null, 30, now), true);
});

test('idOf 去掉追蹤參數', () => {
  assert.equal(idOf('https://www.storm.mg/article/123/?utm_source=x#a'), 'www.storm.mg/article/123');
});

test('一般報導只在指定產業保留', () => {
  assert.equal(shouldKeep({ verdict: 'editorial', industries: ['能源'] }, { keepEditorialIndustries: ['能源'] }), true);
  assert.equal(shouldKeep({ verdict: 'editorial', industries: ['金融'] }, { keepEditorialIndustries: ['能源'] }), false);
});

test('2026-12-21 復核：風傳媒品牌專輯頁上的一般新聞連結不算廣編專區', async () => {
  const { zoneTrusted } = await import('../src/core/classify.js');
  const S = (o) => classify({ source: 'storm', title: '鄭麗文喊別網內互打', summary: '', author: '', authorProvided: false, zone: true, ...o }, ctx);
  assert.equal(S({ url: 'https://www.storm.mg/article/11190514' }).verdict, 'editorial');
  assert.equal(S({ url: 'https://events.storm.mg/campaign/sinyi/' }).verdict, 'sponsored');
  assert.equal(zoneTrusted({ source: 'storm', zone: true, url: 'https://www.storm.mg/special/abc' }), true);
  assert.equal(zoneTrusted({ source: 'cw', zone: true, url: 'https://www.cw.com.tw/article/1' }), true);
});

test('2026-12-21 復核：品牌專輯歷年存檔（無日期、baseline 前看到）不進統計', async () => {
  const { isZoneArchive } = await import('../src/core/classify.js');
  const it = { source: 'storm', zone: true, url: 'https://events.storm.mg/campaign/2018-trplus/', date: null };
  assert.equal(isZoneArchive({ ...it, firstSeen: '2026-12-13T01:02:03Z' }, '2026-12-14'), true);
  assert.equal(isZoneArchive({ ...it, firstSeen: '2026-12-21T01:02:03Z' }, '2026-12-14'), false, '之後新出現的活動照算');
  assert.equal(isZoneArchive({ ...it, date: '2026-12-01', firstSeen: '2026-12-13' }, '2026-12-14'), false, '有日期的照日期算');
  assert.equal(isZoneArchive({ ...it, firstSeen: '2026-12-13' }, null), false);
});

test('短詞子字串不算廣編：校名「工商服務」、一般句子「共同製作」；商周CEO學院是自家單位', () => {
  assert.notEqual(C({ source: 'storm', title: '寒冬送暖', author: '', bodyMarks: ['工商服務'], authorProvided: false }).verdict, 'sponsored');
  assert.notEqual(C({ source: 'storm', title: '中山工商服務隊到偏鄉', author: '', authorProvided: false }).verdict, 'sponsored');
  assert.notEqual(C({ source: 'storm', title: '年節布置', summary: '與長輩共同製作節慶擺飾', author: '', authorProvided: false }).verdict, 'sponsored');
  assert.equal(C({ source: 'storm', title: '【工商服務】新品上市', author: '', authorProvided: false }).verdict, 'sponsored');
  assert.equal(C({ source: 'bw', title: '領導力課程', author: '商周CEO學院' }).verdict, 'editorial');
});
