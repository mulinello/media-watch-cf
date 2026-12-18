// 產業雷達：解析、規則判定、AI 回覆檢查、單則組裝
import { test } from 'node:test';
import assert from 'node:assert/strict';
import RADAR from '../config/radar.json' with { type: 'json' };
import { normDate, parseFeed, parseList, parseDetail, canonical } from '../src/radar/parse.js';
import { matchClients, industryOf, typeOf, importanceOf, relevant } from '../src/radar/match.js';
import { parseAiOutput, fallbackSummary, buildPrompt } from '../src/radar/ai.js';
import { buildItem } from '../src/radar/pipeline.js';
import { canRunRadar } from '../src/radar/api.js';

const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const src = (id) => RADAR.sources.find((s) => s.id === id);

test('日期：西元、民國、中文、RSS', () => {
  assert.equal(normDate('2026/12/17'), '2026-12-17');
  assert.equal(normDate('115-12-17'), '2026-12-17');
  assert.equal(normDate('115年12月7日'), '2026-12-07');
  assert.equal(normDate('2026.1.5'), '2026-01-05');
  assert.equal(normDate('Wed, 16 Dec 2026 20:30:00 +0800'), '2026-12-16');
  assert.equal(normDate('2026-13-40'), null);
  assert.equal(normDate(''), null);
});

test('RSS 與 Atom', () => {
  const rss = '<rss><channel><item><title><![CDATA[經濟部公布 &amp; 電價]]></title><link>https://www.moea.gov.tw/a?x=1</link><pubDate>Wed, 16 Dec 2026 10:00:00 +0800</pubDate><description>&lt;p&gt;摘要&lt;/p&gt;</description></item></channel></rss>';
  assert.deepEqual(parseFeed(rss), [{ url: 'https://www.moea.gov.tw/a?x=1', title: '經濟部公布 & 電價', date: '2026-12-16', summary: '摘要' }]);
  const atom = '<feed><entry><title>A</title><link href="https://x.tw/1"/><updated>2026-12-15T01:00:00Z</updated></entry></feed>';
  assert.equal(parseFeed(atom)[0].url, 'https://x.tw/1');
});

test('列表頁：金管會連結、去重、日期在連結後', () => {
  const html = `<ul><li><span>115-12-16</span><a href="home.jsp?id=96&amp;parentpath=0&amp;mcustomize=news_view.jsp&amp;dataserno=202612160002&amp;dtable=News" title="提醒防範不明App遠端盜轉">提醒防範不明App遠端盜轉</a></li>
    <li><a href="home.jsp?id=96&parentpath=0&mcustomize=news_view.jsp&dataserno=202612170002&dtable=News&toolsflag=Y">境外保險商品說明</a><span>2026-12-17</span></li>
    <li><a href="/ch/other.jsp">其他</a></li></ul>`;
  const s = src('fsc');
  const out = parseList(html, s.url, s.itemPattern, s.keepParams);
  assert.equal(out.length, 2);
  assert.equal(out[0].url, 'https://www.fsc.gov.tw/ch/home.jsp?id=96&parentpath=0&mcustomize=news_view.jsp&dataserno=202612160002&dtable=News');
  assert.equal(out[0].date, '2026-12-16');
  assert.equal(out[1].date, '2026-12-17');
  assert.ok(!out[1].url.includes('toolsflag'), '只留指定參數');
});

test('列表頁：玉山同一篇不同 p 參數視為同一篇；標題去掉日期', () => {
  const s = src('esun');
  const html = `<a href="/zh-tw/news-center/news-center/news/detail?id=F836&amp;p=AAA">2026/12/17 玉山公布公平待客成果</a>
    <a href="/zh-tw/news-center/news-center/news/detail?id=F836&amp;p=BBB">看更多</a>`;
  const out = parseList(html, s.url, s.itemPattern, s.keepParams);
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://www.esunfhc.com/zh-tw/news-center/news-center/news/detail?id=F836');
  assert.equal(out[0].title, '玉山公布公平待客成果');
  assert.equal(out[0].date, '2026-12-17');
});

test('canonical 去追蹤碼', () => {
  assert.equal(canonical('https://a.tw/x?utm_source=fb&id=1#top'), 'https://a.tw/x?id=1');
  assert.equal(canonical('http://www.moea.gov.tw/a?x=1'), 'https://www.moea.gov.tw/a?x=1', 'http 連結改走 https');
});

test('文章頁：標題、日期、內文從 article 取，略過 script 與選單', () => {
  const html = `<html><head><meta property="og:title" content="衛福部成立七星聯盟"><script>var x=1</script></head><body><nav>首頁 關於我們</nav>
    <article><h1>衛福部成立七星聯盟</h1><p>發布日期：115-12-17</p><p>衛福部今日宣布七家醫院組成聯盟，推動跨院轉診。</p></article><footer>版權</footer></body></html>`;
  const d = parseDetail(html, 500);
  assert.equal(d.title, '衛福部成立七星聯盟');
  assert.equal(d.date, '2026-12-17');
  assert.match(d.text, /跨院轉診/);
  assert.doesNotMatch(d.text, /首頁 關於我們|版權|var x/);
});

test('客戶比對：中文直接比對、英文整字', () => {
  assert.deepEqual(matchClients('玉山銀行與SMBC合作', RADAR.clients), ['玉山銀行']);
  assert.deepEqual(matchClients('Cartier 新展', RADAR.clients), ['卡地亞']);
  assert.deepEqual(matchClients('Cartierx', RADAR.clients), []);
});

test('產業、類型、重要性、相關性', () => {
  assert.equal(industryOf('經濟部決議電價不調整，儲能', RADAR), '能源');
  assert.equal(industryOf('任何文字', RADAR, { sourceIndustry: '醫療' }), '醫療');
  assert.equal(industryOf('x', RADAR, { clientNames: ['全聯'] }), '通路');
  assert.equal(typeOf(src('esun'), '玉山全球投資趨勢論壇', RADAR), '活動');
  assert.equal(typeOf(src('moea'), '經濟部公告', RADAR), '官方消息');
  assert.equal(importanceOf('鴻海公布11月營收', [], RADAR), '高');
  assert.equal(importanceOf('員工旅遊', [], RADAR), '一般');
  assert.equal(relevant('部長出席植樹活動', src('moea'), RADAR), false);
  assert.equal(relevant('電價審議會決議', src('moea'), RADAR), true);
  assert.equal(relevant('任何內容', src('esun'), RADAR), true, '官方來源不需比對');
});

test('AI 回覆：去掉 think、取 JSON、截長、缺事實就不收', () => {
  const raw = { response: '<think>想一下</think>好的：{"topic":"高齡金融｜防詐","facts":"玉山公布成果","evidence":"公司自陳","inference":"推論","angle":"題目","questions":["a","b","c","d"],"event_date":"2027-04-13"}' };
  const o = parseAiOutput(raw);
  assert.equal(o.topic, '高齡金融｜防詐');
  assert.equal(o.questions.length, 3);
  assert.equal(o.event_date, '2027-04-13');
  assert.equal(parseAiOutput('{"topic":"x"}'), null);
  assert.equal(parseAiOutput('not json'), null);
  assert.equal(parseAiOutput({ response: { facts: '物件回覆', event_date: '明天' } }).event_date, '');
});

test('保底摘要取前兩句；提示詞帶 /no_think 且限制內文長度', () => {
  assert.equal(fallbackSummary({ excerpt: '第一句很長的內容。第二句也很長的內容！第三句不要。' }).facts, '第一句很長的內容。第二句也很長的內容！');
  const p = buildPrompt({ source_name: '金管會', title: 't', excerpt: '字'.repeat(5000), clients: [] }, 100);
  assert.ok(p[1].content.length < 200 && p[1].content.endsWith('/no_think'));
});

function fakeRt({ ai, used = 0, dailyMax = 80 } = {}) {
  const state = new Map([[`radar:ai:${today}`, { n: used }]]);
  return {
    cfg: { ...RADAR, ai: { ...RADAR.ai, dailyMax } },
    env: ai ? { AI: { run: ai } } : {},
    db: { getState: async (k) => state.get(k) || null, setState: async (k, v) => state.set(k, v) },
    stats: {},
    warn: () => {},
    state,
  };
}
const detail = { title: '玉山公布公平待客、防詐與金融處方箋成果', date: today, text: '玉山金控今日舉辦研討會。玉山銀行安養信託累計受益人逾6,000名。玉山人壽攔阻8件疑似詐騙案件。', description: '' };

test('單則組裝：有 AI 時寫入摘要並清掉內文，客戶由規則決定', async () => {
  let called = 0;
  const rt = fakeRt({ ai: async (model, { messages }) => ((called += 1), assert.match(messages[1].content, /玉山銀行/), { response: '{"topic":"高齡金融","facts":"事實","evidence":"公司自陳","inference":"推論","angle":"切角","questions":["q"],"event_date":""}' }) });
  const row = await buildItem(rt, src('esun'), { url: 'https://www.esunfhc.com/zh-tw/news-center/news-center/news/detail?id=F836', title: '', date: today }, detail);
  assert.equal(called, 1);
  assert.equal(row.ai_status, 'done');
  assert.equal(row.excerpt, '');
  assert.deepEqual(row.clients.sort(), ['玉山人壽', '玉山金控', '玉山銀行'].sort());
  assert.equal(row.industry, '金融');
  assert.equal(row.verdict, '已確認');
  assert.match(row.evidence, /^原始來源為玉山金控官方新聞，發布於 \d{4}-\d{2}-\d{2}。公司自陳$/);
  assert.equal(rt.state.get(`radar:ai:${today}`).n, 1);
});

test('單則組裝：額度用完改保底摘要；AI 失敗標 failed；太舊或無關不收', async () => {
  const full = fakeRt({ ai: async () => assert.fail('不應呼叫'), used: 80 });
  const r1 = await buildItem(full, src('esun'), { url: 'https://www.esunfhc.com/x?id=1', title: 't', date: today }, detail);
  assert.equal(r1.ai_status, 'skipped');
  assert.match(r1.facts, /研討會/);
  assert.ok(r1.excerpt.length > 0, '未摘要的保留內文，之後可補');

  const bad = fakeRt({ ai: async () => ({ response: 'oops' }) });
  assert.equal((await buildItem(bad, src('esun'), { url: 'https://www.esunfhc.com/x?id=2', title: 't', date: today }, detail)).ai_status, 'failed');

  const rt = fakeRt();
  assert.equal(await buildItem(rt, src('esun'), { url: 'https://www.esunfhc.com/x?id=3', title: 't', date: '2020-01-01' }, detail), null);
  assert.equal(await buildItem(rt, src('moea'), { url: 'https://www.moea.gov.tw/x', title: '部長出席植樹', date: today }, { title: '', text: '植樹節活動', date: null }), null);
});

test('七成額度後只摘要有客戶或重要性高的', async () => {
  const rt = fakeRt({ ai: async () => ({ response: '{"facts":"f"}' }), used: 60, dailyMax: 80 });
  const plain = await buildItem(rt, src('mohw'), { url: 'https://www.mohw.gov.tw/cp-16-1-1.html', title: '衛福部提醒注意保暖', date: today }, { title: '', text: '天氣變冷請注意保暖，醫院門診照常。'.repeat(4), date: null });
  assert.equal(plain.ai_status, 'skipped');
  const hi = await buildItem(rt, src('mohw'), { url: 'https://www.mohw.gov.tw/cp-16-2-1.html', title: '衛福部預告修正草案', date: today }, { title: '', text: '衛福部預告醫療機構設置標準修正草案，將護病比納入。'.repeat(3), date: null });
  assert.equal(hi.ai_status, 'done');
});

test('設定檔：來源網址都是 https、樣式可編譯、產業九項', () => {
  assert.equal(Object.keys(RADAR.industries).length, 9);
  for (const s of RADAR.sources) {
    assert.ok(s.url.startsWith('https://'), s.id);
    if (s.format === 'list') new RegExp(s.itemPattern);
    if (s.industry) assert.ok(RADAR.industries[s.industry], `${s.id} 產業 ${s.industry}`);
  }
  for (const c of RADAR.clients) assert.ok(RADAR.industries[c.industry], c.name);
});

test('立即蒐集權限：業務不可，主管與管理員可，未有角色（多人版前）可', () => {
  assert.equal(canRunRadar({ role: 'sales' }), false);
  for (const role of ['admin', 'gm', 'vp']) assert.equal(canRunRadar({ role }), true);
  assert.equal(canRunRadar({ email: 'x@y' }), true);
});
