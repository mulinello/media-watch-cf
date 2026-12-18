import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell } from '../src/core/csv.js';

test('CSV 公式開頭加單引號', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  for (const s of ['+1', '-cmd', '@SUM(A1)', '\tx', '\n=1', '\r=1']) assert.ok(csvCell(s).startsWith(`"'`));
  assert.equal(csvCell('台積電'), '"台積電"');
  assert.equal(csvCell(-3), '"-3"');
  assert.equal(csvCell(null), '""');
});
