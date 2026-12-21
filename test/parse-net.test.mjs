// 解析、robots.txt、串流截斷、存取控制、輸入驗證
import { test } from 'node:test';
import assert from 'node:assert/strict';
import SIGNALS from '../config/signals.json' with { type: 'json' };
import { parseArticle, parseSitemap, detectBadge, cwByline, isChallenge, absLinks } from '../src/core/parse.js';
import { parseRobots, allowedBy } from '../src/net/robots.js';
import { readUntil, politeFetch } from '../src/net/http.js';
import { verifyAccessJwt, authenticate } from '../src/auth.js';

test('商周 gtm_isAD 與天下徽章只看 h1 附近', () => {
  assert.equal(detectBadge('<input type="hidden" id="gtm_isAD" value="Y" /><h1>x</h1>', 'bw', SIGNALS), 'gtm_isAD=Y');
  assert.equal(detectBadge('<input type="hidden" id="gtm_isAD" value="N" /><h1>x</h1>', 'bw', SIGNALS), null);
  assert.ok(detectBadge('<div class="advertorial-type">贊助</div><h1>標題</h1>', 'cw', SIGNALS));
  const far = '<h1>標題</h1>' + 'x'.repeat(5000) + '<span class="sponsor-tag">贊助</span>';
  assert.equal(detectBadge(far, 'cw', SIGNALS), null);
});

test('JSON-LD @graph 取作者與作者頁網址', () => {
  const html = '<script type="application/ld+json">{"@graph":[{"@type":"NewsArticle","headline":"標題","author":{"@type":"Person","name":"蔣季容","url":"https://www.storm.mg/author/9"},"datePublished":"2026-12-09T10:00:00+08:00"}]}</script>';
  const a = parseArticle(html, 'storm', SIGNALS);
  assert.equal(a.author, '蔣季容');
  assert.equal(a.authorUrl, 'https://www.storm.mg/author/9');
  assert.equal(a.date, '2026-12-09T10:00:00+08:00');
});

test('天下署名：h1 之後的 /author/ 連結，忽略導覽列', () => {
  const html = '<a href="/author/1">導覽作者</a><h1>天下文章</h1><div>文 <a href="/author/73">吳琬瑜</a>、<a href="https://www.cw.com.tw/author/88">林小明</a></div>';
  assert.equal(cwByline(html), '吳琬瑜、林小明');
  assert.equal(parseArticle(html, 'cw', SIGNALS).author, '吳琬瑜、林小明');
});

test('news sitemap 解析', () => {
  const xml = '<urlset><url><loc>https://www.storm.mg/article/111</loc><news:news><news:publication_date>2026-12-10T08:00:00+08:00</news:publication_date><news:title><![CDATA[標題 &amp; 一]]></news:title></news:news></url></urlset>';
  assert.deepEqual(parseSitemap(xml), [{ url: 'https://www.storm.mg/article/111', title: '標題 & 一', date: '2026-12-10T08:00:00+08:00' }]);
});

test('absLinks 只收符合樣式的連結', () => {
  const html = '<a href="/business/indep/1008300">a</a><a href="/x">b</a>';
  assert.deepEqual(absLinks(html, 'https://www.businessweekly.com.tw/', /\/indep\/\d+/), ['https://www.businessweekly.com.tw/business/indep/1008300']);
});

test('挑戰頁辨識', () => {
  assert.equal(isChallenge(503, new Headers(), '<title>Just a moment...</title>'), true);
  assert.equal(isChallenge(200, new Headers({ 'cf-mitigated': 'challenge' }), ''), true);
  assert.equal(isChallenge(200, new Headers(), '<h1>ok</h1>'), false);
});

test('robots.txt：天下禁 /search，文章可抓；最長規則優先', () => {
  const rules = parseRobots('User-agent: *\nDisallow: /api/\nDisallow: /client/token\nDisallow: /payment/\nDisallow: /search\n\nUser-agent: Googlebot\nDisallow: /');
  assert.equal(allowedBy(rules, '/article/5143907'), true);
  assert.equal(allowedBy(rules, '/search?q=整合傳播部'), false);
  assert.equal(allowedBy(parseRobots('User-agent: *\nDisallow: /a\nAllow: /a/b'), '/a/b/c'), true);
  assert.equal(allowedBy(parseRobots('User-agent: *\nDisallow:'), '/x'), true);
  assert.equal(allowedBy(parseRobots('User-agent: *\nDisallow: /*.pdf$'), '/f/x.pdf'), false);
});

test('readUntil：讀到 </head> 就停，不下載整頁', async () => {
  let pulled = 0;
  const chunks = ['<html><head>', 'x'.repeat(1000), '</he', 'ad><body>', 'y'.repeat(100000), 'z'.repeat(100000)];
  const body = new ReadableStream({
    pull(c) {
      if (pulled < chunks.length) c.enqueue(new TextEncoder().encode(chunks[pulled++]));
      else c.close();
    },
  });
  const text = await readUntil(new Response(body), /<\/head>/i, 1e7);
  assert.ok(text.includes('</head>'));
  assert.ok(pulled <= 5, `讀了 ${pulled} 塊`);
});

test('politeFetch：白名單以外的網域一律拒絕（防 SSRF）', async () => {
  const rt = { settings: { allowedHosts: ['www.storm.mg'], userAgent: 'x' }, stats: {} };
  await assert.rejects(politeFetch(rt, 'https://169.254.169.254/latest'), /白名單/);
  await assert.rejects(politeFetch(rt, 'http://www.storm.mg/'), /https/);
});

test('存取控制：未設定任何保護時拒絕（fail closed）', async () => {
  const r = await authenticate(new Request('https://x/api/data'), {});
  assert.equal(r.status, 503);
  const short = await authenticate(new Request('https://x/api/data', { headers: { authorization: 'Bearer abc' } }), { ADMIN_TOKEN: 'abc' });
  assert.equal(short.status, 503, '太短的 token 視同未設定');
});

test('存取控制：ADMIN_TOKEN 正確才放行', async () => {
  const env = { ADMIN_TOKEN: 'a'.repeat(40) };
  assert.equal((await authenticate(new Request('https://x/', { headers: { authorization: 'Bearer ' + 'a'.repeat(40) } }), env)).user, 'token');
  assert.equal((await authenticate(new Request('https://x/', { headers: { authorization: 'Bearer ' + 'b'.repeat(40) } }), env)).status, 401);
});

test('Cloudflare Access JWT：簽章、aud、到期都要對', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }));
  const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const sign = async (payload) => {
    const h = b64({ alg: 'RS256', kid: 'k1' });
    const p = b64(payload);
    const s = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, new TextEncoder().encode(`${h}.${p}`))).toString('base64url');
    return `${h}.${p}.${s}`;
  };
  const env = { ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', ACCESS_AUD: 'aud1' };
  const exp = Math.floor(Date.now() / 1000) + 600;
  try {
    assert.equal(await verifyAccessJwt(await sign({ aud: ['aud1'], exp, email: 'a@b.c', iss: 'https://team.cloudflareaccess.com' }), env), 'a@b.c');
    assert.equal(await verifyAccessJwt(await sign({ aud: ['other'], exp }), env), null);
    assert.equal(await verifyAccessJwt(await sign({ aud: ['aud1'], exp: 1 }), env), null);
    const t = await sign({ aud: ['aud1'], exp, email: 'a@b.c' });
    const forged = t.split('.').slice(0, 1).concat(b64({ aud: ['aud1'], exp, email: 'evil@x' }), t.split('.')[2]).join('.');
    assert.equal(await verifyAccessJwt(forged, env), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

import { validateClients, clean } from '../src/validate.js';
test('客戶名單驗證：擋掉單字名稱與格式錯誤', () => {
  assert.equal(validateClients({ industries: [{ name: '金融', clients: [{ name: '玉山金控', aliases: ['玉山銀行'] }] }] }), null);
  assert.match(validateClients({ industries: [{ name: '金融', clients: [{ name: '玉' }] }] }), /太短/);
  assert.match(validateClients({}), /格式錯誤/);
  assert.equal(clean('王小明\n\u0000', 60), '王小明');
});

import { authenticatePage, emailAllowed } from '../src/auth.js';
test('ALLOWED_EMAILS：完整 email 或 @網域', () => {
  assert.equal(emailAllowed('a@gvm.com.tw', '@gvm.com.tw'), true);
  assert.equal(emailAllowed('a@evil.com', '@gvm.com.tw, b@x.com'), false);
  assert.equal(emailAllowed('B@x.com', '@gvm.com.tw, b@x.com'), true);
  assert.equal(emailAllowed('any@x.com', ''), true, '未設定時交給 Access 政策');
});
test('儀表板頁面：沒設 Access 一律擋；沒帶 JWT 回 401；token 不能開頁面', async () => {
  assert.equal((await authenticatePage(new Request('https://mw.example/'), { ADMIN_TOKEN: 'a'.repeat(40) })).status, 503);
  const env = { ACCESS_TEAM_DOMAIN: 't.cloudflareaccess.com', ACCESS_AUD: 'x', ADMIN_TOKEN: 'a'.repeat(40) };
  assert.equal((await authenticatePage(new Request('https://mw.example/', { headers: { authorization: 'Bearer ' + 'a'.repeat(40) } }), env)).status, 401);
});
test('開發用登入只在 localhost 生效', async () => {
  const env = { DEV: '1', DEV_AUTH_EMAIL: 'dev@local' };
  assert.equal((await authenticatePage(new Request('http://localhost:8787/'), env)).user, 'dev@local');
  assert.equal((await authenticatePage(new Request('https://media-watch.example.workers.dev/'), env)).status, 503);
});

test('選擇性續讀：已知記者讀到 </head> 就停，不認得的作者續讀到 </article>', async () => {
  const { headThenBody } = await import('../src/sources/index.js');
  const SIG = (await import('../config/signals.json', { with: { type: 'json' } })).default;
  const page = (author) =>
    `<html><head><script type="application/ld+json">{"@type":"NewsArticle","headline":"標題","author":{"name":"${author}"}}</script>${'x'.repeat(3000)}</head><body><h1>標題</h1><article>內容 本文為廣編 ${'y'.repeat(5000)}</article>${'z'.repeat(50000)}</body></html>`;
  const res = (html) => new Response(new ReadableStream({ start(c) { const b = new TextEncoder().encode(html); for (let i = 0; i < b.length; i += 1000) c.enqueue(b.slice(i, i + 1000)); c.close(); } }));
  const rt = { ctx: { signals: SIG, clients: { industries: [] }, authors: { sponsored: [], journalist: ['王記者'], auto: [] } }, settings: {}, stats: {} };
  const known = await readUntil(res(page('王記者')), headThenBody(rt, 'bt'), 600000, new AbortController());
  assert.ok(known.length < 6000 && /<\/head>/.test(known) && !/<\/article>/.test(known), `讀了 ${known.length}`);
  const unknown = await readUntil(res(page('陌生人')), headThenBody(rt, 'bt'), 600000, new AbortController());
  assert.ok(/<\/article>/.test(unknown) && unknown.length < 12000, `讀了 ${unknown.length}`);
  assert.equal(rt.stats.bodyReads, 1);
  assert.deepEqual(parseArticle(unknown, 'bt', SIG).bodyMarks, ['本文為廣編']);
});

test('2026-12-21：今周刊廣編名冊作者，讀到「XX 提供」欄就停', async () => {
  const { headThenBody } = await import('../src/sources/index.js');
  const SIGNALS = (await import('../config/signals.json', { with: { type: 'json' } })).default;
  const AUTHORS = (await import('../config/authors.json', { with: { type: 'json' } })).default;
  const rt = { ctx: { signals: SIGNALS, clients: { industries: [] }, authors: AUTHORS }, settings: {}, stats: {} };
  const head = '<head><meta name="author" content="整合傳播企劃製作"></head>';
  const t = headThenBody(rt, 'bt')();
  assert.equal(t.test(head, head), false, '過了 head 還要續讀');
  const more = head + '<h1>x</h1><p class="context__info-item context__info-item--source">中信金控 提供</p>';
  assert.equal(t.test(more, more), true);
  assert.equal(rt.stats.bodyReads, undefined, '不占續讀配額');
});
