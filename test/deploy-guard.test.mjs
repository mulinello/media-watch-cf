// 上線防護不可被拿掉：部署腳本必須先跑 lint 與單元測試，才碰 D1 與 wrangler deploy
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const deploy = fs.readFileSync(new URL('../scripts/deploy.mjs', import.meta.url), 'utf8');
const pre = fs.readFileSync(new URL('../scripts/predeploy.mjs', import.meta.url), 'utf8');
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('deploy.mjs 先跑部署前檢查，才動 D1、遷移與部署', () => {
  const gate = deploy.indexOf("'scripts/predeploy.mjs'");
  assert.ok(gate > 0, '找不到 predeploy 呼叫');
  for (const step of ["wr(['d1', 'list'", "'migrations', 'apply'", "'wrangler', 'deploy', '-c'"]) {
    const at = deploy.indexOf(step);
    assert.ok(at > gate, `${step} 必須在部署前檢查之後`);
  }
  assert.match(deploy.slice(gate, deploy.indexOf("wr(['d1', 'list'")), /process\.exit\(1\)/);
});

test('部署前檢查涵蓋 lint 與單元測試，且沒有略過開關', () => {
  assert.match(pre, /\['lint', 'lint'\]/);
  assert.match(pre, /\['單元測試', 'test'\]/);
  assert.doesNotMatch(pre, /process\.env/);
  assert.equal(pkg.scripts.deploy, 'node scripts/deploy.mjs');
});
