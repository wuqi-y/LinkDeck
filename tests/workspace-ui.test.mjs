import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Routes, Route } from 'react-router';
import { App } from '../frontend/App.tsx';
import { WorkspaceContext } from '../frontend/state/context.tsx';
import { createWorkspace } from '../frontend/state/workspace.ts';
function render(authenticated, path = '/agents') {
  const workspace = createWorkspace({ request: () => { throw new Error('unexpected request'); }, socket: () => { throw new Error('unexpected socket'); } });
  const item = { id: 'chat', title: '<script>attack</script>', project: 'project', kind: 'chat', writable: false, operations: ['history', 'file'] };
  workspace.store.setState({ authenticated, devices: [{ id: 'mac', name: 'Mac', agents: [
    { id: 'codex', name: 'Codex', detail: '只读', items: [item] },
    { id: 'agy', name: 'Antigravity', detail: '', items: [item] },
  ] }] });
  // SSR reads getInitialState; use this fixture's snapshot rather than the pre-login seed.
  workspace.store.getInitialState = workspace.store.getState;
  return renderToStaticMarkup(createElement(WorkspaceContext.Provider, { value: workspace }, createElement(MemoryRouter, { initialEntries: [path] }, createElement(Routes, null, createElement(Route, { path: '/agents/*', element: createElement(App) })))));
}
test('React directory renders provider routes, keeps Antigravity deep links and escapes untrusted titles', () => {
  const html = render(true);
  assert.match(html, /href="\/agents\/mac\/codex\/chat"/);
  assert.match(html, /href="\/agy\?device=mac&amp;session=chat"/);
  assert.match(html, /&lt;script&gt;attack/);
  assert.doesNotMatch(html, /<script>attack/);
});
test('workspaces without a proven device point to the device list and show no private catalogs', () => {
  const html = render(false);
  assert.match(html, /请先选择客户端/);
  assert.match(html, /href="\/"/);
  assert.doesNotMatch(html, /type="password"/);
  assert.doesNotMatch(html, /attack|href="\/agents\/mac/);
});
test('Codex routes show read-only history without a send or approval action', () => {
  const html = render(true, '/agents/mac/codex/chat');
  assert.match(html, /已保存的会话记录/);
  assert.doesNotMatch(html, /发送消息|允许执行|<textarea/);
});
