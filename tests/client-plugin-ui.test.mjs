import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { parseHTML } from 'linkedom';
import { DesktopPage } from '../frontend/desktop/DesktopPage.tsx';
import { createDesktop } from '../frontend/desktop/store.ts';
const reports = [{ id: 'app', status: 'ready', panelCount: 1, detail: '' }, { id: 'tools', status: 'unsupported', panelCount: 0, detail: '仅提供 MCP 工具，未提供面板资源' }, { id: 'broken', status: 'error', panelCount: 0, detail: '<img src=x onerror=alert(1)> catalog unavailable' }];
function page() {
  const client = createDesktop({});
  client.store.setState({ host: { relay: 'online', config: { pluginIds: reports.map(r => r.id) }, pluginReports: reports, agents: {}, sessions: [] }, choices: { project: [], codex: [], plugin: [...reports.map(r => ({ id: r.id, name: r.id })), { id: 'new', name: 'new' }] }, selected: { project: [], codex: [], plugin: reports.map(r => r.id) } });
  client.store.getInitialState = client.store.getState;
  const draw = () => parseHTML(renderToStaticMarkup(createElement(MemoryRouter, null, createElement(DesktopPage, { client })))).document;
  return { client, draw };
}
test('plugin selection count remains separate from panel capability and escapes failure messages', () => {
  const { draw } = page(), document = draw(), row = id => document.querySelector(`input[value="${id}"]`).closest('label');
  assert.equal(document.getElementById('plugins-count').textContent, '已勾选 3/4');
  assert.match(document.getElementById('plugins-capability-summary').textContent, /当前可共享 1 个面板/);
  assert.match(row('app').textContent, /可共享 1 个面板/); assert.match(row('tools').textContent, /无可共享面板.*未提供面板资源/);
  assert.match(row('broken').textContent, /检测失败.*catalog unavailable/); assert.equal(row('broken').querySelector('img'), null);
});
test('unsaved selections and disconnected clients never masquerade as supported panels', () => {
  const { client, draw } = page(); client.select('plugin', 'new', true); client.select('plugin', 'app', false);
  let doc = draw(); assert.match(doc.querySelector('input[value="new"]').closest('label').textContent, /待保存检测/); assert.match(doc.querySelector('input[value="app"]').closest('label').textContent, /待取消共享/);
  assert.match(doc.getElementById('plugins-capability-summary').textContent, /当前可共享 1 个面板/);
  client.store.setState(s => ({ host: { ...s.host, relay: 'offline' } })); doc = draw();
  assert.match(doc.querySelector('input[value="tools"]').closest('label').textContent, /待连接检测/); assert.doesNotMatch(doc.getElementById('plugins-capability-summary').textContent, /可共享 1/);
  client.store.setState(s => ({ host: { ...s.host, relay: 'online', pluginReports: [] } }));
  assert.match(draw().querySelector('input[value="tools"]').closest('label').textContent, /检测中/);
});

test('Antigravity reports a missing sidecar even with a healthy terminal and write access enabled', () => {
  const { client, draw } = page();
  client.store.setState(s => ({ sessions: true, selected: { ...s.selected, project: ['project'] },
    host: { ...s.host, bridge: 'ready', agents: { agy: { health: 'recovering', detail: '等待本机 Antigravity 连接扩展' } } } }));
  let doc = draw();
  assert.equal(doc.getElementById('overall-pill').textContent, 'Antigravity 正在恢复');
  assert.match(doc.getElementById('detail').textContent, /等待本机/);
  client.store.setState(s => ({ host: { ...s.host, agents: { agy: { health: 'writable', detail: '可新建和继续会话' } } } }));
  doc = draw();
  assert.equal(doc.getElementById('overall-pill').textContent, '桥接在线');
  assert.equal(doc.getElementById('overview-agent-pill').textContent, '读写就绪');
});
