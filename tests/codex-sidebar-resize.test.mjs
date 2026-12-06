import test from 'node:test';
import assert from 'node:assert/strict';
import { SIDEBAR_MAX, SIDEBAR_MIN, resolveSidebarDrag, sidebarMax } from '../frontend/codex/SidebarResizer.tsx';

test('sidebar drags clamp between the min and max width and fold below the threshold', () => {
  assert.deepEqual(resolveSidebarDrag(300.4, 480), { collapsed: false, width: 300 });
  assert.deepEqual(resolveSidebarDrag(180, 480), { collapsed: false, width: SIDEBAR_MIN });
  assert.deepEqual(resolveSidebarDrag(900, 480), { collapsed: false, width: 480 });
  assert.deepEqual(resolveSidebarDrag(120, 480), { collapsed: true, width: null });
  assert.equal(sidebarMax(2000), SIDEBAR_MAX);
  assert.equal(sidebarMax(800), 360);
  assert.equal(sidebarMax(300), SIDEBAR_MIN);
});
