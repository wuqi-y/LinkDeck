import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, StrictMode } from 'react';
import { MemoryRouter } from 'react-router';
import { reactDom } from './helpers/react-dom.mjs';
import { Socket, environment } from './helpers/transport.mjs';
import { createTerminal } from '../frontend/terminal/store.ts';
import { TerminalPage } from '../frontend/terminal/TerminalPage.tsx';
import { createAntigravity } from '../frontend/antigravity/store.ts';
import { AntigravityPage } from '../frontend/antigravity/AntigravityPage.tsx';
import { DesktopPage } from '../frontend/desktop/DesktopPage.tsx';
import { createDesktop } from '../frontend/desktop/store.ts';
const routed = node => createElement(MemoryRouter, null, node);

test('mounted terminal controls send exactly once, preserve IME and stop transport on unmount', async t => {
  const dom = await reactDom(t), sockets = [];
  const terminal = createTerminal({ ...environment(), socket: () => { const socket = new Socket(); sockets.push(socket); return socket; } });
  await dom.render(createElement(StrictMode, null, routed(createElement(TerminalPage, { terminal }))));
  const socket = sockets.at(-1), selection = { deviceId: 'mac', sessionId: 'pane' };
  await dom.act(async () => { socket.onopen(); socket.receive({ type: 'catalog', devices: [{ id: 'mac', name: 'Mac', status: 'ready', sessions: [{ id: 'pane', title: 'shell', window: '1', tab: '1' }] }] }); });
  await dom.click('.session-item');
  await dom.act(async () => { socket.receive({ type: 'attached', ...selection }); socket.receive({ type: 'control', ...selection, owned: true, busy: false }); });
  assert.equal(dom.document.getElementById('composer').disabled, false);
  assert.match(dom.document.querySelector('.toast.success').textContent, /已接管终端输入/);
  await dom.click('[data-ctrl="c"]'); assert.equal(socket.messages.at(-1).text, '\x03');
  await dom.click('#sticky-ctrl');
  const key = async value => dom.act(async () => {
    const event = new dom.window.Event('keydown', { bubbles: true, cancelable: true });
    Object.assign(event, { key: value }); dom.document.getElementById('terminal').dispatchEvent(event);
  });
  await key('ArrowUp'); assert.equal(socket.messages.at(-1).text, '\x1b[A');
  assert.equal(dom.document.getElementById('sticky-ctrl').getAttribute('aria-pressed'), 'true');
  await key('c'); assert.equal(socket.messages.at(-1).text, '\x03');
  assert.equal(dom.document.getElementById('sticky-ctrl').getAttribute('aria-pressed'), 'false');
  await dom.click('#theme-toggle'); assert.equal(dom.document.getElementById('theme-toggle').classList.contains('theme-spin'), true);
  const composer = dom.document.getElementById('composer'), count = socket.messages.length;
  await dom.act(async () => { const event = new dom.window.Event('keydown', { bubbles: true }); Object.assign(event, { key: 'Enter', ctrlKey: true, isComposing: true, keyCode: 229 }); composer.dispatchEvent(event); });
  assert.equal(socket.messages.length, count);
  await dom.act(async () => terminal.store.setState({ draft: 'echo ok' })); await dom.act(async () => dom.document.getElementById('input-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))); assert.equal(socket.messages.at(-1).text, 'echo ok\r');
  await dom.act(async () => dom.root.render(null)); assert.equal(socket.onmessage, null); assert.equal(socket.readyState, 3);
});

test('mounted Antigravity page binds catalogs, queue, model menus and keyboard cleanup', async t => {
  const dom = await reactDom(t), socket = new Socket(), client = createAntigravity(environment(socket));
  socket.handler = async op => op === 'models' ? { selected: 'm', models: [{ id: 'm', family: 'Model', variant: '', tag: '' }] } : op === 'history' ? { version: '1:100:1', end: 100, before: null, messages: [{ role: '你', text: 'hi', offset: 0 }] } : op === 'queue' ? [{ id: 'q', text: 'follow up' }] : {};
  await dom.render(routed(createElement(AntigravityPage, { client })));
  await dom.act(async () => { socket.onopen(); socket.receive({ type: 'catalog', devices: [{ id: 'mac', name: 'Mac', agy: [{ id: 'chat', project: 'Project', title: 'Chat', kind: 'chat', writable: true, runStatus: 'CASCADE_RUN_STATUS_RUNNING' }] }] }); });
  await dom.click('#tree .sessions .row');
  await dom.act(async () => socket.receive({ type: 'attached', deviceId: 'mac', sessionId: 'chat' }));
  assert.match(dom.document.getElementById('model-label').textContent, /Model/);
  assert.match(dom.document.getElementById('model').getAttribute('aria-label'), /选择模型，Model/);
  await dom.click('#theme-toggle'); assert.equal(dom.document.getElementById('theme-toggle').classList.contains('theme-spin'), true);
  assert.match(dom.document.getElementById('queue-list').textContent, /follow up/);
  assert.equal(dom.document.getElementById('prompt').disabled, false);
  await dom.click('#model'); assert.equal(dom.document.getElementById('model-menu').hidden, false);
  await dom.click('#search-toggle'); assert.equal(dom.document.getElementById('search-wrap').hidden, false);
  await dom.act(async () => dom.root.render(null)); assert.equal(socket.onmessage, null); assert.equal(client.store.getState().attached, false);
});

test('Antigravity projectTree sorts running and most recent projects and chats to the top', async t => {
  const dom = await reactDom(t);
  const { projectTree } = await import('../frontend/renderers/agy-tree.ts');
  const container = dom.document.createElement('div');
  dom.document.body.append(container);
  const render = projectTree(container, () => {});
  const now = Date.now();
  render([
    { deviceId: 'mac', id: 'p-empty', project: 'EmptyAgy', projectId: 'p-empty', title: 'New', kind: 'project', writable: true },
    { deviceId: 'mac', id: 'p-old', project: 'OldAgy', projectId: 'p-old', title: 'New', kind: 'project', writable: true },
    { deviceId: 'mac', id: 'c-old', project: 'OldAgy', projectId: 'p-old', title: 'Old Chat', kind: 'chat', writable: true, updatedAt: now - 10_000_000 },
    { deviceId: 'mac', id: 'p-recent', project: 'RecentAgy', projectId: 'p-recent', title: 'New', kind: 'project', writable: true },
    { deviceId: 'mac', id: 'c-recent', project: 'RecentAgy', projectId: 'p-recent', title: 'Recent Chat', kind: 'chat', writable: true, updatedAt: now - 60_000 },
    { deviceId: 'mac', id: 'p-run', project: 'RunningAgy', projectId: 'p-run', title: 'New', kind: 'project', writable: true },
    { deviceId: 'mac', id: 'c-idle-new', project: 'RunningAgy', projectId: 'p-run', title: 'Idle Newer', kind: 'chat', writable: true, updatedAt: now - 5_000 },
    { deviceId: 'mac', id: 'c-run-old', project: 'RunningAgy', projectId: 'p-run', title: 'Running Older', kind: 'chat', writable: true, runStatus: 'CASCADE_RUN_STATUS_RUNNING', updatedAt: now - 300_000 },
  ], '', '');

  const projects = [...container.querySelectorAll('.project-row .name')].map(el => el.textContent);
  assert.deepEqual(projects, ['RunningAgy', 'RecentAgy', 'OldAgy', 'EmptyAgy']);
  const runChats = [...container.querySelector('.group .sessions').querySelectorAll('.row .name')].map(el => el.textContent);
  assert.deepEqual(runChats, ['Running Older', 'Idle Newer']);
});

test('terminal long-press stops on leaving its button even inside the toolbar', async t => {
  const dom = await reactDom(t), socket = new Socket(), terminal = createTerminal(environment(socket));
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  await dom.render(routed(createElement(TerminalPage, { terminal })));
  await dom.act(async () => { socket.onopen(); terminal.store.setState({ attached: true, owned: true }); });
  const button = dom.document.querySelector('.key-repeat');
  await dom.act(async () => {
    const event = new dom.window.Event('pointerdown', { bubbles: true }); Object.assign(event, { button: 0 }); button.dispatchEvent(event);
    t.mock.timers.tick(360); t.mock.timers.tick(85);
  });
  const count = socket.messages.filter(m => m.type === 'input').length; assert.ok(count > 0);
  await dom.act(async () => {
    const event = new dom.window.Event('pointerout', { bubbles: true }); Object.assign(event, { relatedTarget: dom.document.getElementById('sticky-ctrl') }); button.dispatchEvent(event);
    t.mock.timers.tick(500);
  });
  assert.equal(socket.messages.filter(m => m.type === 'input').length, count);
  await dom.act(async () => dom.root.render(null));
});

test('mounted desktop tabs, project selection and save use the typed IPC API', async t => {
  const dom = await reactDom(t); let listener, connected;
  const host = { deviceId: 'mac', relay: 'offline', bridge: 'offline', detail: '', agents: {}, sessions: [], pluginReports: [], config: { name: 'Mac', serverUrl: 'http://127.0.0.1:8787', tokenConfigured: true, projectIds: [], pluginIds: [], codexProjectIds: null } };
  const ok = value => Promise.resolve({ ok: true, value });
  const client = createDesktop({ getState: () => ok(host), projects: () => ok([{ id: 'p', name: 'Project' }]), plugins: () => ok([]), codexProjects: () => ok([{ id: 'codex-a', name: 'App project', root: '/workspace/app' }, { id: 'codex-b', name: 'Empty project', root: '/workspace/empty' }]), codexSharedMode: () => ok({ status: 'disabled', detail: '正在独立运行' }), sessionsEnabled: () => ok(false), onState: fn => { listener = fn; return () => { listener = null; }; }, connect: value => { connected = value; return ok({ ...host, config: { ...host.config, ...value } }); } });
  await dom.render(routed(createElement(DesktopPage, { client })));
  assert.equal(dom.document.getElementById('agent-tab-count').textContent, '2');
  const overviewItems = dom.document.querySelectorAll('#overview-agent-meta .overview-agent-item');
  assert.equal(overviewItems.length, 2);
  await dom.act(async () => overviewItems[1].click());
  assert.equal(dom.document.getElementById('panel-agent').hidden, false);
  assert.equal(dom.document.getElementById('agent-pane-codex').hidden, false);
  assert.equal(dom.document.getElementById('agent-pane-antigravity').hidden, true);
  await dom.click('#select-agent-antigravity');
  assert.equal(dom.document.getElementById('agent-pane-antigravity').hidden, false);
  assert.equal(dom.document.getElementById('agent-pane-codex').hidden, true);
  assert.equal(dom.document.getElementById('panel-overview').hidden, true);
  assert.equal(dom.document.querySelector('#codex-count').textContent, '2/2');
  assert.ok([...dom.document.querySelectorAll('#codex-projects input')].every(input => input.checked));
  assert.equal(dom.document.querySelector('#codex-endpoint'), null);
  assert.equal(dom.document.querySelector('#codex-write').checked, false);
  await dom.click('#toggle-all-projects'); assert.equal(dom.document.getElementById('agent-dirty-bar').hidden, false);
  await dom.click('#apply-agent-changes'); assert.deepEqual(connected.projectIds, ['p']); assert.deepEqual(connected.codexProjectIds, ['codex-a', 'codex-b']); assert.equal('codexEndpoint' in connected, false); assert.equal(dom.document.getElementById('agent-dirty-bar').hidden, true);
  assert.equal(dom.document.querySelector('.toast').classList.contains('success'), true);
  await dom.act(async () => listener({ ...host, agents: { agy: { detail: '', reports: [] }, codex: { detail: '', reports: [] } } }));
  assert.equal(dom.document.getElementById('agent-tab-count').textContent, '2');
  assert.equal(dom.document.getElementById('agent-roster-count').textContent, '2');
  await dom.act(async () => listener({ ...host, agents: { claude: { status: 'ready' } } }));
  assert.equal(dom.document.getElementById('agent-tab-count').textContent, '3');
  assert.equal(dom.document.getElementById('agent-roster-count').textContent, '3');
  await dom.click('#theme-toggle'); assert.equal(dom.document.getElementById('theme-toggle').classList.contains('theme-spin'), true);
  assert.equal(dom.document.querySelector('.toast').classList.contains('info'), true);
  await dom.act(async () => {
    const event = new dom.window.Event('keydown', { bubbles: true, cancelable: true }); Object.assign(event, { key: 'k', metaKey: true }); dom.document.dispatchEvent(event);
  });
  assert.equal(dom.document.getElementById('panel-terminal').hidden, false);
  assert.equal(dom.document.activeElement, dom.document.getElementById('session-filter'));
  await dom.act(async () => dom.root.render(null)); assert.equal(listener, null);
});

test('desktop sidebar starts as an icon rail and toggles or resizes to full width', async t => {
  const { DESKTOP_SIDEBAR_DEFAULT, DESKTOP_SIDEBAR_MAX, DESKTOP_SIDEBAR_MIN, DESKTOP_SIDEBAR_RAIL, desktopSidebarMax, resolveDesktopSidebarDrag } = await import('../frontend/desktop/sidebar.ts');
  assert.deepEqual(resolveDesktopSidebarDrag(260.4, 340), { collapsed: false, width: 260 });
  assert.deepEqual(resolveDesktopSidebarDrag(145, 340), { collapsed: false, width: DESKTOP_SIDEBAR_MIN });
  assert.deepEqual(resolveDesktopSidebarDrag(450, 340), { collapsed: false, width: DESKTOP_SIDEBAR_MAX });
  assert.deepEqual(resolveDesktopSidebarDrag(110, 340), { collapsed: true, width: null });
  assert.equal(desktopSidebarMax(1200), DESKTOP_SIDEBAR_MAX);
  assert.equal(desktopSidebarMax(500), 210);
  assert.equal(desktopSidebarMax(300), DESKTOP_SIDEBAR_MIN);

  const dom = await reactDom(t);
  const ok = value => Promise.resolve({ ok: true, value });
  const host = { deviceId: 'mac', relay: 'offline', bridge: 'offline', detail: '', agents: {}, sessions: [], pluginReports: [], config: { name: 'Mac', serverUrl: 'http://127.0.0.1:8787', tokenConfigured: false, projectIds: [], pluginIds: [], codexProjectIds: [] } };
  const client = createDesktop({ getState: () => ok(host), projects: () => ok([]), plugins: () => ok([]), codexProjects: () => ok([]), codexSharedMode: () => ok({ status: 'disabled', detail: '' }), sessionsEnabled: () => ok(false), onState: () => () => {} });
  await dom.render(routed(createElement(DesktopPage, { client })));
  const shell = dom.document.querySelector('.client-shell');
  const sidebar = dom.document.getElementById('desktop-sidebar');
  const toggle = dom.document.getElementById('sidebar-toggle');
  const resizer = dom.document.getElementById('sidebar-resizer');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(shell.getAttribute('data-sidebar-collapsed'), 'true');
  assert.equal(shell.style.getPropertyValue('--sidebar-w'), `${DESKTOP_SIDEBAR_RAIL}px`);
  assert.equal(sidebar.getAttribute('aria-hidden'), null);
  await dom.click('#tab-agent');
  assert.equal(dom.document.getElementById('panel-agent').hidden, false);
  await dom.click('#tab-overview');
  assert.equal(dom.document.getElementById('panel-overview').hidden, false);
  await dom.click('#sidebar-toggle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(shell.getAttribute('data-sidebar-collapsed'), null);
  assert.equal(shell.style.getPropertyValue('--sidebar-w'), `${DESKTOP_SIDEBAR_DEFAULT}px`);
  await dom.act(async () => {
    const event = new dom.window.Event('keydown', { bubbles: true, cancelable: true });
    Object.assign(event, { key: 'ArrowRight' });
    resizer.dispatchEvent(event);
  });
  assert.equal(shell.style.getPropertyValue('--sidebar-w'), `${DESKTOP_SIDEBAR_DEFAULT + 16}px`);
  await dom.act(async () => resizer.dispatchEvent(new dom.window.Event('dblclick', { bubbles: true })));
  assert.equal(shell.style.getPropertyValue('--sidebar-w'), `${DESKTOP_SIDEBAR_DEFAULT}px`);
  await dom.act(async () => {
    const event = new dom.window.Event('keydown', { bubbles: true, cancelable: true });
    Object.assign(event, { key: 'b', metaKey: true });
    dom.document.dispatchEvent(event);
  });
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(shell.getAttribute('data-sidebar-collapsed'), 'true');
  assert.equal(shell.style.getPropertyValue('--sidebar-w'), `${DESKTOP_SIDEBAR_RAIL}px`);
  await dom.act(async () => dom.root.render(null));
});

test('remote switch uses saved access while backend status remains independently verified', async t => {
  const dom = await reactDom(t); let finish, reads = 0, status = 'enabled', error = '';
  const changes = [], ok = value => Promise.resolve({ ok: true, value });
  const host = { deviceId: 'mac', relay: 'online', bridge: 'offline', agents: {}, sessions: [], pluginReports: [], config: { name: 'Mac', serverUrl: 'http://127.0.0.1:8787', projectIds: [], pluginIds: [], codexProjectIds: ['p'], codexRemoteEnabled: true, codexWriteEnabled: true } };
  const client = createDesktop({ getState: () => ok(host), projects: () => ok([]), plugins: () => ok([]), codexProjects: () => ok([{ id: 'p', name: 'Project' }]), sessionsEnabled: () => ok(false), onState: () => () => {},
    codexSharedMode: () => { reads++; return error ? Promise.resolve({ ok: false, error }) : ok({ status, detail: '实际连接状态' }); },
    connectCodexBackend: () => assert.fail('daily access switch must not restart App'),
    setCodexRemoteEnabled: enabled => { changes.push(enabled); return new Promise(resolve => { finish = result => { if (result.ok) host.config.codexRemoteEnabled = enabled; resolve(result.ok ? { ok: true, value: host } : result); }; }); },
  });
  await dom.render(routed(createElement(DesktopPage, { client })));
  await dom.click('#tab-agent');
  const control = dom.document.querySelector('#codex-remote-enabled');
  const label = dom.document.querySelector('#codex-remote-label');
  const toggle = () => dom.act(async () => { control.checked = !control.checked; control.dispatchEvent(new dom.window.Event('click', { bubbles: true })); });
  assert.ok(control); assert.equal(control.getAttribute('role'), 'switch'); assert.equal(control.checked, true);
  assert.equal(label.textContent, '已开启');
  assert.equal(dom.document.querySelector('#codex-mode-label').textContent, 'App 已接入');
  assert.equal(dom.document.querySelector('#codex-connect-backend').disabled, true);
  assert.match(dom.document.querySelector('#codex-remote-note').textContent, /无需重启/);
  await toggle();
  assert.deepEqual(changes, [false]); assert.equal(control.disabled, true);
  assert.equal(dom.document.querySelector('#apply-agent-changes').disabled, true);
  assert.equal(label.textContent, '保存中…');
  await dom.act(async () => finish({ ok: false, error: '保存失败' }));
  assert.equal(control.checked, true); assert.equal(control.disabled, false);
  assert.match(dom.document.querySelector('#codex-remote-status').textContent, /保存失败/);
  await toggle(); await dom.act(async () => finish({ ok: true }));
  assert.equal(control.checked, false); assert.equal(label.textContent, '已关闭');
  assert.match(dom.document.querySelector('#codex-remote-status').textContent, /后台连接保持不变/);
  assert.doesNotMatch(dom.document.querySelector('#codex-remote-status').textContent, /App 可继续使用/);
  assert.equal(dom.document.querySelector('#codex-mode-label').textContent, 'App 已接入');
  status = 'stopped';
  await dom.act(async () => dom.window.dispatchEvent(new dom.window.Event('focus')));
  assert.equal(dom.document.querySelector('#codex-mode-label').textContent, 'App 未运行');
  assert.equal(control.checked, false);
  error = '无法读取连接'; await dom.click('#refresh-codex');
  assert.equal(dom.document.querySelector('#codex-mode-label').textContent, '状态未知');
  assert.equal(control.disabled, false, 'backend failure must not prevent remote access revocation');
  const previousReads = reads;
  await dom.act(async () => dom.root.render(null));
  dom.window.dispatchEvent(new dom.window.Event('focus'));
  assert.equal(reads, previousReads);
});

test('React Router switches all Web surfaces and releases inactive connections and styles', async t => {
  const dom = await reactDom(t); const originalSocket = globalThis.WebSocket;
  let opened = 0, closed = 0;
  globalThis.WebSocket = class extends Socket { constructor() { super(); opened++; } close() { super.close(); closed++; } };
  const { vault } = await import('../frontend/state/devices.ts');
  t.after(() => { globalThis.WebSocket = originalSocket; vault.clear(); });
  const { WorkspaceRoutes } = await import('../frontend/Routes.tsx');
  const { useNavigate } = await import('react-router');
  let go;
  function App() { go = useNavigate(); return createElement(WorkspaceRoutes); }
  // Without a chosen device every workspace sends the page to the device list, which has nothing to check.
  await dom.render(createElement(MemoryRouter, { initialEntries: ['/terminal'] }, createElement(App)));
  assert.match(dom.document.querySelector('.home-empty').textContent, /还没有添加客户端/);
  assert.equal(opened, 0);
  await dom.act(async () => vault.save({ id: '123456789', password: 'correct-horse-battery', name: 'Mac' }));
  assert.equal(opened - closed, 1, 'the device list checks saved devices on one socket');
  assert.match(dom.document.querySelector('.device-card').textContent, /123 456 789/);
  await dom.click('.device-card .device-enter');
  assert.equal(vault.store.getState().active, '123456789');
  assert.ok(dom.document.querySelector('#device-switcher .ld-switcher'));
  assert.equal(opened - closed, 1); assert.ok(dom.document.querySelector('link[href="/style.css"]'));
  await dom.act(async () => go('/agy')); assert.equal(opened - closed, 1); assert.ok(dom.document.querySelector('link[href="/agy.css"]')); assert.equal(dom.document.querySelector('link[href="/style.css"]'), null);
  // The page stays hidden until every stylesheet of the new route has loaded.
  assert.equal(dom.document.documentElement.dataset.styling, 'pending');
  dom.document.querySelector('link[href="/agy.css"]').dispatchEvent(new Event('load'));
  assert.equal(dom.document.documentElement.dataset.styling, 'pending');
  dom.document.querySelector('link[href="/file-viewer.css"]').dispatchEvent(new Event('error'));
  assert.equal(dom.document.documentElement.dataset.styling, undefined);
  await dom.act(async () => go('/codex')); assert.equal(opened - closed, 1); assert.ok(dom.document.querySelector('[aria-label="工作区导航"]')); assert.ok(dom.document.querySelector('link[href="/codex.css"]')); assert.equal(dom.document.querySelector('link[href="/agy.css"]'), null);
  await dom.act(async () => go('/agents')); assert.equal(opened - closed, 1); assert.ok(dom.document.querySelector('link[href="/codex.css"]'));
  // The workspace switcher links change routes in place; the relay connection is reused.
  await dom.act(async () => go('/terminal'));
  await dom.click('.mode-switcher a[href="/agy"]'); assert.ok(dom.document.querySelector('link[href="/agy.css"]')); assert.equal(opened - closed, 1);
  await dom.click('.mode-switcher a[href="/codex"]'); assert.ok(dom.document.querySelector('link[href="/codex.css"]')); assert.equal(opened - closed, 1);
  await dom.click('a.cx-rail-link[href="/terminal"]'); assert.ok(dom.document.querySelector('link[href="/style.css"]')); assert.equal(opened - closed, 1);
  // A link that opens elsewhere keeps the browser's default.
  const external = dom.document.createElement('a'); external.setAttribute('href', '/agy'); external.setAttribute('target', '_blank'); dom.document.body.append(external);
  let prevented = false; dom.document.addEventListener('click', event => { prevented = event.defaultPrevented; });
  await dom.act(async () => external.click()); assert.equal(prevented, false); assert.ok(dom.document.querySelector('link[href="/style.css"]'));
  external.remove();
  await dom.act(async () => dom.root.render(null)); assert.equal(opened, closed); assert.equal(dom.document.querySelector('link[rel="stylesheet"]'), null);
  assert.equal(dom.document.documentElement.dataset.styling, undefined);
});
