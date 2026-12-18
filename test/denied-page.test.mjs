// 拒絕頁的 CSP 以雜湊放行 <style>：樣式改了雜湊沒跟著改，頁面會失去樣式
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

test('拒絕頁 CSP 雜湊與樣式一致，且不含 unsafe-inline', () => {
  const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const css = src.match(/const DENIED_CSS = '([^']*)';/)[1];
  const hash = src.match(/const DENIED_CSS_HASH = '([^']*)';/)[1];
  assert.equal(hash, `sha256-${crypto.createHash('sha256').update(css).digest('base64')}`);
  assert.doesNotMatch(src, /-src [^`"]*'unsafe-inline'/);
});
