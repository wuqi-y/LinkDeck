import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { App } from '../frontend/App.tsx';
import { Message } from '../frontend/components/Message.tsx';
import { WorkspaceContext } from '../frontend/state/context.tsx';
import { createWorkspace } from '../frontend/state/workspace.ts';
import { reactDom } from './helpers/react-dom.mjs';
import { environment, Socket } from './helpers/transport.mjs';

const project = { id: 'project', kind: 'project', project: 'remote-ssh', title: '新聊天', writable: true, operations: ['create'] };
const chats = Array.from({ length: 7 }, (_, i) => ({ id: `chat-${i}`, kind: 'chat', project: 'remote-ssh', title: `会话 ${i}`, writable: true, operations: ['activity', 'message', 'steer', 'stop', 'release'] }));
const catalog = [{ id: 'mac', name: 'Mac', agents: [{ id: 'codex', name: 'Codex', detail: '已连接', items: [project, ...chats] }] }];
async function fixture(t, { width = 1280, path = '/agents' } = {}) {
  const dom = await reactDom(t, width), socket = new Socket(), workspace = createWorkspace(environment(socket));
  socket.handler = async () => ({ messages: [{ id: '1', role: 'Codex', text: '已完成检查。' }], cursor: null, runStatus: 'idle', turnId: null, requests: [], notice: '' });
  await dom.render(createElement(WorkspaceContext.Provider, { value: workspace }, createElement(MemoryRouter, { initialEntries: [path] }, createElement(Routes, null, createElement(Route, { path: '/agents/*', element: createElement(App) })))));
  await dom.act(async () => { socket.onopen(); socket.receive({ type: 'catalog', devices: catalog }); });
  if (path !== '/agents') await dom.act(async () => socket.receive({ type: 'attached', ...workspace.store.getState().selection }));
  return { dom, socket, workspace };
}
const livePanel = dom => dom.document.querySelector('.popover-panel:not([inert])');
async function key(dom, target, fields) {
  await dom.act(async () => { const event = new dom.window.Event('keydown', { bubbles: true, cancelable: true }); Object.assign(event, fields); target.dispatchEvent(event); });
}

test('project expansion survives catalog refresh and reveals chats beyond the initial five', async t => {
  const { dom, socket } = await fixture(t);
  const list = () => dom.document.querySelectorAll('.project-group li');
  assert.equal(list().length, 5);
  await dom.click('.show-more'); assert.equal(list().length, 7);
  await dom.click('.project-toggle'); assert.equal(list().length, 0);
  await dom.act(async () => socket.receive({ type: 'catalog', devices: catalog }));
  assert.equal(list().length, 0);
  await dom.click('.project-toggle'); assert.equal(list().length, 7);
});

test('desktop sidebar collapse leaves the conversation usable and keyboard search restores it', async t => {
  const { dom } = await fixture(t);
  await dom.click('.rail-toggle');
  assert.equal(dom.document.querySelector('.directory').hidden, true);
  assert.equal(dom.document.querySelector('main').hasAttribute('inert'), false);
  await key(dom, dom.document, { key: 'k', metaKey: true });
  assert.equal(dom.document.querySelector('.directory').hidden, false);
  const search = dom.document.querySelector('input[type=search]');
  assert.equal(dom.document.activeElement, search);
  await key(dom, search, { key: 'Escape' });
  assert.equal(dom.document.querySelector('input[type=search]'), null);
  assert.equal(dom.document.activeElement.getAttribute('aria-label'), '搜索项目和会话');
});

test('mobile navigation isolates the drawer and restores focus on dismissal', async t => {
  const { dom } = await fixture(t, { width: 390 });
  const trigger = dom.document.querySelector('.mobile-sidebar-toggle'); trigger.focus();
  await dom.click('.mobile-sidebar-toggle');
  assert.equal(dom.document.querySelector('.directory').hidden, false);
  assert.equal(dom.document.querySelector('main').hasAttribute('inert'), true);
  await key(dom, dom.document, { key: 'Escape' });
  assert.equal(dom.document.querySelector('.directory').hidden, true);
  assert.equal(dom.document.querySelector('main').hasAttribute('inert'), false);
  assert.equal(dom.document.activeElement, trigger);
  await dom.click('.mobile-sidebar-toggle');
  await dom.click('.directory-footer [aria-label="工作台设置"]');
  assert.match(dom.document.querySelector(".directory-footer").textContent, /返回设备列表/);
  await key(dom, dom.document, { key: 'Escape' });
  assert.equal(livePanel(dom), null);
  assert.equal(dom.document.querySelector('.directory').hidden, false);
});

test('conversation docks the composer outside scroll and context can be dismissed', async t => {
  const { dom } = await fixture(t, { path: '/agents/mac/codex/chat-0' });
  assert.ok(dom.document.querySelector('.composer-slot textarea'));
  assert.equal(dom.document.querySelector('.conversation-scroll textarea'), null);
  assert.match(dom.document.querySelector('.conversation-scroll').textContent, /已完成检查/);
  assert.ok(dom.document.querySelector('#conversation-details'));
  await dom.click('[aria-label="关闭会话信息"]');
  assert.equal(dom.document.querySelector('#conversation-details'), null);
  await dom.click('[aria-label="会话信息"]');
  await key(dom, dom.document, { key: 'Escape' });
  assert.equal(dom.document.querySelector('#conversation-details'), null);
});

test('opening an older conversation reveals its selected row in a long project', async t => {
  const { dom } = await fixture(t, { path: '/agents/mac/codex/chat-6' });
  assert.equal(dom.document.querySelectorAll('.project-group li').length, 7);
  assert.equal(dom.document.querySelector('.project-group a[aria-current=page]').textContent, '会话 6');
});

test('popover dismisses outside and Escape returns focus to its trigger', async t => {
  const { dom } = await fixture(t);
  await dom.click('[aria-label="工作台设置"]');
  assert.ok(dom.document.querySelector('.popover-panel'));
  await key(dom, dom.document, { key: 'Escape' });
  // The closing panel turns inert at once and unmounts after its exit transition.
  assert.equal(livePanel(dom), null);
  assert.equal(dom.document.querySelector('.popover-panel').dataset.state, 'closed');
  await dom.act(() => new Promise(resolve => setTimeout(resolve, 200)));
  assert.equal(dom.document.querySelector('.popover-panel'), null);
  assert.equal(dom.document.activeElement.getAttribute('aria-label'), '工作台设置');
  await dom.click('[aria-label="工作台设置"]');
  await dom.act(async () => dom.document.querySelector('main').dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })));
  assert.equal(livePanel(dom), null);
});

test('message and fenced-code copy preserve source text and surface clipboard failures', async t => {
  const dom = await reactDom(t), copied = [];
  navigator.clipboard.writeText = async text => copied.push(text);
  const source = '示例\n\n```js\nconst value = "<tag>";\n```\n\n<script>alert(1)</script>';
  await dom.render(createElement(Message, { role: 'Codex', text: source }));
  assert.equal(dom.document.querySelector('script'), null);
  await dom.click('[data-copy-code]');
  assert.equal(copied[0], 'const value = "<tag>";\n');
  await dom.click('[aria-label="复制消息"]');
  assert.equal(copied[1], source);
  navigator.clipboard.writeText = async () => { throw new Error('clipboard denied'); };
  await dom.click('[aria-label="复制消息"]');
  assert.match(dom.document.querySelector('[role=alert]').textContent, /clipboard denied/);
  assert.equal(dom.document.querySelector('[role=status]').textContent, '');
});
