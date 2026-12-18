import test from 'node:test';
import assert from 'node:assert/strict';
import { can, resolveUser, emailAllowed } from '../src/auth.js';
import { cleanEmail, cleanUrl, cleanText, oneOf } from '../src/validate.js';

test('角色權限：系統管理員 > 總經理 > 副總經理 > 業務', () => {
  assert.ok(can({ role: 'admin' }, 'gm'));
  assert.ok(can({ role: 'gm' }, 'vp'));
  assert.ok(!can({ role: 'gm' }, 'admin'), '總經理看不到逐筆操作紀錄、不能管帳號');
  assert.ok(can({ role: 'vp' }, 'vp'));
  assert.ok(!can({ role: 'vp' }, 'gm'));
  assert.ok(!can({ role: 'sales' }, 'vp'));
  assert.ok(can({ role: 'sales' }, 'sales'));
  assert.ok(!can(null, 'sales'));
  assert.ok(!can({ role: 'editor' }, 'sales'), '不認得的角色一律沒有權限');
});

test('沒有資料庫時：ADMIN_EMAILS 是系統管理員，ALLOWED_EMAILS 是業務，其他拒絕', async () => {
  const env = { ADMIN_EMAILS: 'boss@x.com', ALLOWED_EMAILS: 'a@x.com,@team.com' };
  assert.equal((await resolveUser('BOSS@x.com', env)).role, 'admin');
  assert.equal((await resolveUser('b@team.com', env)).role, 'sales');
  assert.equal((await resolveUser('evil@y.com', env)).status, 403);
  assert.equal((await resolveUser('', env)).status, 401);
});

test('白名單比對：完整 email 與 @網域', () => {
  assert.ok(emailAllowed('A@x.com', 'a@x.com'));
  assert.ok(emailAllowed('b@team.com', '@team.com'));
  assert.ok(!emailAllowed('b@team.com.evil', '@team.com'));
});

test('輸入驗證', () => {
  assert.equal(cleanEmail(' A@X.com '), 'a@x.com');
  assert.equal(cleanEmail('not-mail'), null);
  assert.equal(cleanUrl('javascript:alert(1)'), null);
  assert.equal(cleanUrl('http://x.com'), null);
  assert.equal(cleanUrl('https://x.com/a'), 'https://x.com/a');
  assert.equal(cleanText('a\nb\u0000c', 10), 'a\nbc');
  assert.equal(oneOf('x', ['a'], 'a'), 'a');
});
