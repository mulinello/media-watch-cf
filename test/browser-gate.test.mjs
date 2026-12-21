import test from 'node:test';
import assert from 'node:assert/strict';
import { launchGate } from '../src/net/browser.js';

const fakeRt = (state = {}) => ({
  stats: {},
  db: { getState: async (k) => state[k], setState: async (k, v) => (state[k] = v) },
});

test('開瀏覽器間隔：距上次不到 21 秒就等到滿 21 秒', async () => {
  const st = { 'browser:lastLaunch': { at: 100000 } };
  const rt = fakeRt(st);
  let slept = 0;
  await launchGate(rt, async (ms) => (slept = ms), () => 105000);
  assert.equal(slept, 16000);
  assert.equal(st['browser:lastLaunch'].at, 105000);
});

test('開瀏覽器間隔：超過 21 秒不用等，最多等 25 秒', async () => {
  let slept = 0;
  await launchGate(fakeRt({ 'browser:lastLaunch': { at: 0 } }), async (ms) => (slept = ms), () => 50000);
  assert.equal(slept, 0);
  await launchGate(fakeRt({ 'browser:lastLaunch': { at: 999999 } }), async (ms) => (slept = ms), () => 0);
  assert.equal(slept, 25000);
});

test('Browser Run 每月上限：月用量到 monthlySecondsBudget 就停用，未設上限只看每日', async () => {
  const { browserAvailable, monthKey } = await import('../src/net/browser.js');
  const rt = (state, browser) => ({ env: { BROWSER: {} }, settings: { browser }, db: { getState: async (k) => state[k] } });
  assert.equal(await browserAvailable(rt({ [monthKey()]: { seconds: 32400 } }, { dailySecondsBudget: 3600, monthlySecondsBudget: 32400 })), false);
  assert.equal(await browserAvailable(rt({ [monthKey()]: { seconds: 32399 } }, { dailySecondsBudget: 3600, monthlySecondsBudget: 32400 })), true);
  assert.equal(await browserAvailable(rt({ [monthKey()]: { seconds: 99999 } }, { dailySecondsBudget: 3600 })), true);
});
