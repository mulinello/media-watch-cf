import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest, slackPayload, emailBody, recipients, sendDigest, sendSlack } from '../src/notify.js';

const settings = {
  sources: { bw: { name: '商業周刊' }, cw: { name: '天下雜誌' } },
  notify: { email: { from: '雷達 <radar@example.com>' }, dashboardUrl: 'https://example.workers.dev/' },
};
const fresh = [
  { id: 'a1', verdict: 'sponsored', source: 'bw', title: 'A&B <合作>', url: 'https://www.businessweekly.com.tw/x', clients: ['玉山金控'] },
  { id: 'a2', verdict: 'exec', source: 'cw', title: '專訪', url: 'javascript:alert(1)', clients: [] },
  { id: 'a3', verdict: 'suspect', source: 'cw', title: '疑似', url: 'https://x', clients: [] },
];
const radar = [{ clients: ['鴻海'], title: '鴻海法說', source_name: '經濟部', url: 'https://moea.gov.tw/1', importance: '高' }];

test('摘要：疑似不列條目但計數；非 http 連結丟掉；有內容', () => {
  const d = buildDigest({ day: '2026-12-21', fresh, advertisers: { a1: '玉山金控' }, radar, issues: ['天下雜誌今天被擋'], settings });
  assert.equal(d.items.length, 2);
  assert.equal(d.counts.suspect, 1);
  assert.equal(d.items[1].url, '');
  assert.equal(d.items[0].advertiser, '玉山金控');
  assert.ok(d.hasContent);
  assert.match(d.subject, /確定廣編 1 篇，警示 1 項/);
});

test('摘要：什麼都沒有就不寄', () => {
  const d = buildDigest({ day: '2026-12-21', fresh: [fresh[2]], settings });
  assert.equal(d.hasContent, false);
});

test('Slack 跳脫 & < >，連結文字的 | 換全形，不展開預覽', () => {
  const d = buildDigest({ day: '2026-12-21', fresh: [{ ...fresh[0], title: 'X|Y <b>' }], settings });
  const p = slackPayload(d);
  assert.match(p.text, /<https:\/\/www\.businessweekly\.com\.tw\/x\|X｜Y &lt;b&gt;>/);
  assert.equal(p.unfurl_links, false);
  assert.doesNotMatch(p.text, /[\u{1F300}-\u{1FAFF}]/u);
});

test('Email HTML 跳脫標題，純文字版附網址', () => {
  const d = buildDigest({ day: '2026-12-21', fresh, radar, settings });
  const { html, text } = emailBody(d);
  assert.match(html, /A&amp;B &lt;合作&gt;/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(text, /https:\/\/www\.businessweekly\.com\.tw\/x/);
  assert.match(text, /儀表板：https:\/\/example\.workers\.dev\//);
});

test('收件人：只留 email、去重、最多 10 位', () => {
  assert.deepEqual(recipients('a@x.com, a@x.com;b@y.org bad <c@z.com>'), ['a@x.com', 'b@y.org']);
  assert.equal(recipients(Array.from({ length: 12 }, (_, i) => `u${i}@x.com`).join(',')).length, 10);
});

test('沒設定 Secret 的管道略過，不發請求', async () => {
  let calls = 0;
  const f = async () => (calls++, { ok: true });
  const d = buildDigest({ day: '2026-12-21', fresh, settings });
  assert.deepEqual(await sendDigest({}, d, settings, f), { slack: 'skipped', email: 'skipped' });
  assert.equal(calls, 0);
});

test('Slack webhook 只接受 hooks.slack.com', async () => {
  const d = buildDigest({ day: '2026-12-21', fresh, settings });
  assert.equal(await sendSlack({ SLACK_WEBHOOK_URL: 'https://evil.example/hook' }, d, async () => ({ ok: true })), 'invalid webhook');
});

test('兩個管道都送；一邊失敗不影響另一邊；Email 走 Resend 並帶冪等鍵', async () => {
  const seen = [];
  const f = async (url, init) => {
    seen.push({ url, init });
    if (url.startsWith('https://hooks.slack.com')) throw new Error('down');
    return { ok: true };
  };
  const env = { SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T/B/x', RESEND_API_KEY: 're_test', NOTIFY_EMAIL_TO: 'me@example.com' };
  const d = buildDigest({ day: '2026-12-21', fresh, settings });
  const out = await sendDigest(env, d, settings, f);
  assert.match(out.slack, /^error/);
  assert.equal(out.email, 'sent');
  const mail = seen.find((s) => s.url === 'https://api.resend.com/emails');
  const body = JSON.parse(mail.init.body);
  assert.deepEqual(body.to, ['me@example.com']);
  assert.equal(body.from, '雷達 <radar@example.com>');
  assert.equal(mail.init.headers['idempotency-key'], 'digest-2026-12-21-daily');
});

test('設定可關閉單一管道', async () => {
  const d = buildDigest({ day: '2026-12-21', fresh, settings });
  const s2 = { ...settings, notify: { ...settings.notify, slack: false, email: { enabled: false } } };
  assert.deepEqual(await sendDigest({ SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/x' }, d, s2, async () => ({ ok: true })), { slack: 'off', email: 'off' });
});
