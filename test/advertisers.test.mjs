// 廣告主歸戶、帳本訊號、健康檢查、選擇性續讀內文
import { test } from 'node:test';
import assert from 'node:assert/strict';
import SIGNALS from '../config/signals.json' with { type: 'json' };
import CLIENTS from '../config/clients.json' with { type: 'json' };
import AUTHORS from '../config/authors.json' with { type: 'json' };
import SETTINGS from '../config/settings.json' with { type: 'json' };
import { advertisersOf, summarizeAdvertisers, canonical, resolveAdvertiser, looksLikePerson, authorSponsor } from '../src/core/advertisers.js';
import { classify } from '../src/core/classify.js';
import { healthIssues } from '../src/report.js';

const ctx = { signals: SIGNALS, clients: CLIENTS, authors: { ...AUTHORS, journalist: ['王小明'], auto: [] } };

test('只有確定廣編與高層專訪進帳本', () => {
  assert.deepEqual(advertisersOf({ verdict: 'suspect', clients: ['國泰'] }, ctx), []);
  assert.deepEqual(advertisersOf({ verdict: 'editorial', clients: ['國泰'] }, ctx), []);
  const a = advertisersOf({ verdict: 'sponsored', clients: ['國泰'], title: '國泰退休理財講座', author: '今周刊整合傳播企劃製作' }, ctx);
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

test('「職稱＋客戶名」判成的高層專訪不進帳本，有專訪線索詞才算', () => {
  const news = classify({ source: 'storm', url: 'https://x/1', title: '黃仁勳因婚外情赴美眾院閉門聽證！共和黨議員直言他不該當輝達執行長', author: '王小明', authorProvided: true }, ctx);
  assert.equal(news.verdict, 'exec', '判定規則照說明文件不變');
  assert.deepEqual(advertisersOf({ ...news, title: '黃仁勳因婚外情赴美眾院閉門聽證！共和黨議員直言他不該當輝達執行長' }, ctx), []);
  const iv = { verdict: 'exec', clients: ['台達電'], title: '專訪台達電董事長：AI 電源的下一步' };
  assert.deepEqual(advertisersOf(iv, ctx), [], '規則判的高層專訪一律不進帳本');
  assert.deepEqual(advertisersOf({ ...iv, manual: true }, ctx).map((a) => a.advertiser), ['台達電'], '人工更正的才算');
});

test('廣編標題「X攜手」時 X 是廣告主，標題借用的話題企業不算', () => {
  const row = { verdict: 'sponsored', clients: ['輝達'], title: '輝達黃仁勳事件引發台灣企業控制權危機感 寬量國際攜手S&P Global，透過ESG護城河協助企業創造股權價值', author: '今周刊整合傳播企劃製作' };
  assert.deepEqual(advertisersOf(row, ctx).map((a) => [a.advertiser, a.isClient]), [['寬量國際', false]]);
  assert.deepEqual(advertisersOf({ verdict: 'sponsored', clients: ['國泰'], title: '國泰攜手社區推動高齡照護' }, ctx).map((a) => a.advertiser), ['國泰']);
});

test('客戶只在摘要順帶一提，不算廣告主', () => {
  const row = { verdict: 'sponsored', clients: ['輝達'], title: '「新北創力坊」培育逾300組新創、3年助攻4.8億募資 即日起至1/5招募新團隊', summary: '曾獲輝達新創計畫支持的團隊分享經驗', author: '今周刊整合傳播企劃製作' };
  assert.deepEqual(advertisersOf(row, ctx).map((a) => a.advertiser), ['']);
  const twice = { ...row, summary: '輝達生態系、輝達新創計畫' };
  assert.deepEqual(advertisersOf(twice, ctx).map((a) => a.advertiser), ['輝達']);
});

test('2026-12-21：今周刊「XX 提供」當廣告主，能對到客戶名單就歸客戶', async () => {
  const { btSponsor } = await import('../src/core/parse.js');
  const p = (s) => btSponsor(`<p class="context__info-item context__info-item--source">${s}</p>`);
  assert.equal(p('2026台北金融科技展大會 提供'), '2026台北金融科技展大會');
  assert.equal(p('勤業眾信聯合會計師事務所'), '勤業眾信聯合會計師事務所');
  assert.equal(p('今周刊攝影組'), '-');
  assert.equal(p('M&amp;G'), 'M&G');
  assert.equal(btSponsor('<p>沒有這一欄</p>'), '-');
  const row = (sponsor) => ({ verdict: 'sponsored', title: '刷新紀錄！連續三屆勇奪大滿貫', author: '整合傳播企劃製作', sponsor, clients: [], industries: [] });
  assert.deepEqual(advertisersOf(row('中信金控'), ctx)[0], { advertiser: '中信', isClient: true, industry: advertisersOf(row('中信金控'), ctx)[0].industry });
  assert.equal(advertisersOf(row('勤業眾信聯合會計師事務所'), ctx)[0].advertiser, '勤業眾信', '別名表歸到同一家');
  assert.equal(advertisersOf(row('-'), ctx)[0].advertiser, '');
  assert.equal(advertisersOf(row(null), ctx)[0].advertiser, '');
});

test('2026-12-21：風傳媒自家頻道不算機構作者', () => {
  for (const a of ['下班經濟學', '財經中心', '金牛幫幫忙']) assert.equal(classify({ source: 'storm', url: 'https://www.storm.mg/article/1', title: '普通', author: a, authorProvided: true }, ctx).verdict, 'editorial', a);
});

// 2026-12-21 廣告主辨識與歸戶（正式站近 30 天 60 篇確定廣編的實例）
const adv = (row) => advertisersOf({ verdict: 'sponsored', clients: [], industries: [], ...row }, ctx).map((a) => a.advertiser);

test('商周作者欄「Powered by X」就是廣告主，有沒有空格都認', () => {
  assert.deepEqual(adv({ source: 'bw', badge: 'gtm_isAD=Y', author: 'Powered by DHL', title: '卡關風險提前預警！DHL如何用AI導入物流場景' }), ['DHL']);
  assert.deepEqual(adv({ source: 'bw', badge: 'gtm_isAD=Y', author: 'Powered by泉月樓', title: '同一處風景，不同的旅行' }), ['泉月樓']);
  assert.deepEqual(adv({ source: 'bw', badge: 'gtm_isAD=Y', author: 'Powered by HouseKeeper', title: '妙管家卡式爐怎麼選？' }), ['妙管家'], '英文名歸到中文名');
  assert.deepEqual(adv({ source: 'bw', badge: 'gtm_isAD=Y', author: 'Powered by 中國信託銀行', title: '大繼承世代實務篇' }), ['中信'], '客戶名＋銀行歸客戶');
  assert.deepEqual(adv({ source: 'bw', badge: 'gtm_isAD=Y', author: 'Powered by Cartier', title: '歲末贈禮' }), ['卡地亞']);
  assert.deepEqual(adv({ source: 'bw', badge: 'gtm_isAD=Y', author: 'Powered by AI創新百強趨勢年會', title: '員工用AI省了時間' }), [''], '商周自辦活動不是廣告主');
});

test('客戶名後面接的是另一門生意時不歸客戶（新光保全不是新光金）', () => {
  assert.deepEqual(adv({ source: 'bw', badge: 'gtm_isAD=Y', author: 'Powered by 新光保全', title: '新光保全攜手美國 Ubiquiti' }), ['新光保全']);
  assert.deepEqual(adv({ author: '富邦產險', clients: ['富邦'] }), ['富邦'], '富邦產險仍歸富邦');
});

test('天下贊助徽章稿的作者欄就是贊助單位', () => {
  assert.deepEqual(adv({ source: 'cw', badge: '贊助', author: 'KPMG', title: 'KPMG領袖學院論壇拆解2027經營競爭力' }), ['KPMG']);
  assert.deepEqual(adv({ source: 'cw', badge: '贊助', author: '沃醫學', title: '從女性需求出發 沃醫學讓醫療科技走進生活' }), ['沃醫學']);
  assert.deepEqual(adv({ source: 'cw', badge: '贊助', author: 'ROLEX', title: '勞力士支持神經科學家', clients: ['勞力士'] }), ['勞力士']);
  assert.deepEqual(adv({ source: 'cw', badge: '贊助', author: '整合傳播部', title: '台中銀行如何在傳承中持續創新' }), [''], '天下整傳部不是廣告主');
  assert.equal(authorSponsor({ author: '王小明', badge: '贊助' }, ctx), null, '已知記者不算贊助單位');
});

test('一篇稿只歸一個廣告主，同一家的不同寫法併成一家', () => {
  assert.deepEqual(adv({ source: 'cw', badge: '贊助', author: '星展銀行', title: '星展基金會攜手銀天下發表2027無齡社會白皮書' }), ['星展銀行']);
  assert.deepEqual(adv({ source: 'cw', badge: '贊助', author: '國立臺北科技大學', title: '北科大攜手美國德州大學阿靈頓分校打造雙聯EMBA' }), ['國立臺北科技大學']);
  assert.deepEqual(adv({ title: '北科大攜手UTA打造雙聯EMBA', author: '廣編企劃' }), ['國立臺北科技大學'], '只有標題簡稱也歸到全名');
  assert.deepEqual(adv({ source: 'bw', author: 'Powered by 國立中山大學管理學院', title: '中山EMBA台北班' }), ['國立中山大學']);
  assert.equal(resolveAdvertiser('台灣企銀', ctx).advertiser, resolveAdvertiser('臺灣企銀', ctx).advertiser, '台臺同一家');
  assert.equal(resolveAdvertiser('臺中歌劇院', ctx).advertiser, '臺中國家歌劇院');
});

test('個人姓名不當廣告主，標題另有企業時用標題', () => {
  assert.equal(looksLikePerson('王齡憶'), true);
  assert.equal(looksLikePerson('歐陽娜娜'), true);
  for (const n of ['濃農本家', '沃醫學', '全誠建設', '泉月樓', '中信', 'KPMG', '林口長庚醫院', '王品']) assert.equal(looksLikePerson(n), false, n);
  assert.deepEqual(adv({ source: 'bt', author: '廣告企畫製作', sponsor: '王齡憶', title: '把曾經渴望的溫暖化為力量，成就更多人的人生可能' }), ['']);
  assert.deepEqual(adv({ source: 'bt', author: '廣告企畫製作', sponsor: '王齡憶', title: '永信攜手偏鄉學童' }), ['永信']);
});

test('標題提到別名表裡的已知廣告主', () => {
  assert.deepEqual(adv({ source: 'bw', badge: 'gtm_isAD=Y', author: '廣編企劃', title: '解密2027企業關鍵字！安永曾于哲：讀懂COP31自然相關風險' }), ['安永']);
});

test('標題「機構＋董事長／總裁＋人名」：作者欄沒寫出資者時用標題點名的機構', () => {
  assert.deepEqual(adv({ source: 'bw', badge: 'gtm_isAD=Y', author: '廣編企劃', title: '第一場路跑獻給全球缺水的孩子！台灣世界展望會董事長林啓峰邀請更多企業共跑' }), ['台灣世界展望會']);
  assert.deepEqual(adv({ source: 'bt', author: '廣告企劃製作', sponsor: '-', title: '打造跨域健康平台 永信東南亞總裁李芳信：打進海外市場' }), ['永信東南亞']);
  assert.deepEqual(adv({ source: 'bw', author: '廣編企劃', title: '黃仁勳不該當輝達執行長' }), [''], '職稱後面沒有人名不算');
});
