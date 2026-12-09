import test from 'node:test';
import assert from 'node:assert/strict';
import { mirrorInput } from '../shared/browser-mirror.ts';

test('clipboard actions require a current document and validated selection capability', () => {
  const base = { documentId: 'doc', sequence: 1 };
  assert.deepEqual(mirrorInput({ ...base, action: { op: 'clipboard', kind: 'read' } }).action, { op: 'clipboard', kind: 'read' });
  assert.deepEqual(mirrorInput({ ...base, action: { op: 'clipboard', kind: 'cut', selectionId: 'selection-1' } }).action, { op: 'clipboard', kind: 'cut', selectionId: 'selection-1' });
  for (const selectionId of ['', '../selection', {}, 1]) assert.throws(() => mirrorInput({ ...base, action: { op: 'clipboard', kind: 'cut', selectionId } }));
  assert.throws(() => mirrorInput({ ...base, action: { op: 'clipboard', kind: 'system-read' } }), /剪贴板/);
});
