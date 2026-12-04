import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyHistory, mergeHistory } from '../frontend/state/history.ts';
const row = (offset, text = String(offset)) => ({ offset, text, role: 'Codex' });
const page = (before, end, messages, version = '1:200:1') => ({ before, end, messages, version });
test('new snapshots preserve loaded older history and replace the mutable tail', () => {
  let current = mergeHistory(emptyHistory, page(100, 200, [row(100), row(150)]));
  current = mergeHistory(current, page(null, 100, [row(10), row(50)]), true);
  current = mergeHistory(current, page(150, 250, [row(150, 'updated'), row(200)], '1:250:2'));
  assert.deepEqual(current.messages.map(row => row.offset), [10, 50, 100, 150, 200]);
  assert.equal(current.messages[3].text, 'updated'); assert.equal(current.before, null);
});
test('log replacement and gaps reset history; stale older pages are rejected', () => {
  const current = mergeHistory(emptyHistory, page(100, 200, [row(100), row(150)]));
  assert.throws(() => mergeHistory(current, page(null, 100, [row(1)], '2:200:2'), true), /变化/);
  assert.deepEqual(mergeHistory(current, page(null, 50, [row(5)], '2:50:1')).messages, [row(5)]);
  assert.deepEqual(mergeHistory(current, page(300, 400, [row(320)], '1:400:2')).messages, [row(320)]);
  assert.equal(mergeHistory(current, { unchanged: true }), current);
});
