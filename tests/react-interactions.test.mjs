import test from 'node:test';
import { readFile } from 'node:fs/promises';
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

test('mobile iTerm2 picker prioritizes cached cwd and attaches after a delayed catalog', async t => {
  const dom = await reactDom(t, 320), socket = new Socket(), terminal = createTerminal(environment(socket));
  const saved = new Map();
  localStorage.getItem = key => saved.get(key) ?? null;
  localStorage.setItem = (key, value) => saved.set(key, value);
  await dom.render(createElement(MemoryRouter, { initialEntries: ['/terminal?source=iterm2'] }, createElement(TerminalPage, { terminal })));
  const device = { id: 'mac', name: 'Mac', status: 'ready', terminal: 'shell', directoryPicker: true, iterm2: { status: 'ready', detail: '' } };
  const pane = { id: 'old', title: 'old', source: 'iterm2', window: '1', tab: '1', cwd: '/old' };
  const catalog = sessions => socket.receive({ type: 'catalog', devices: [{ ...device, sessions }] });
  await dom.act(async () => { socket.onopen(); catalog([pane]); catalog([{ ...pane, cwd: '/手动目录' }]); catalog([]); });
  await dom.click('#create-session');
  const read = socket.messages.at(-1);
  assert.equal(read.type, 'terminal-directories');
  await dom.act(async () => socket.receive({ type: 'terminal-directories-result', requestId: read.requestId, value: { paths: ['/项目/remote-ssh/', '/手动目录'] } }));
  const folders = () => [...dom.document.querySelectorAll('.terminal-folder-list button')].map(b => b.textContent);
  const search = value => dom.act(async () => {
    const input = dom.document.querySelector('.terminal-directory-picker input[type="search"]');
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
  await search('项目');
  assert.deepEqual(folders(), ['remote-ssh']);
  await dom.click('.terminal-folder-list button');
  assert.equal(dom.document.querySelector('#terminal-start-path').value, '/项目/remote-ssh/');
  await search('missing');
  assert.match(dom.document.querySelector('.terminal-folder-list').textContent, /没有匹配的目录/);
  await search('');
  assert.deepEqual(folders(), ['手动目录', 'remote-ssh']);
  await dom.click('.terminal-folder-list button');
  await dom.act(async () => dom.document.querySelector('.terminal-directory-picker').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
  const create = socket.messages.at(-1);
  assert.deepEqual([create.type, create.source, create.cwd], ['terminal-create', 'iterm2', '/手动目录']);
  await dom.act(async () => socket.receive({ type: 'terminal-create-result', requestId: create.requestId, value: { sessionId: 'new' } }));
  await dom.act(async () => catalog([{ ...pane, id: 'new' }]));
  assert.equal(socket.messages.at(-1).type, 'attach');
  assert.equal(socket.messages.at(-1).sessionId, 'new');
});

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

test('Mac terminal starts with hosted sessions and keeps its iTerm2 panes in a separate view', async t => {
  const dom = await reactDom(t, 375), socket = new Socket(), terminal = createTerminal(environment(socket));
  await dom.render(routed(createElement(TerminalPage, { terminal })));
  const mac = { id: 'mac', name: 'Mac', status: 'ready', terminal: 'shell', iterm2: { status: 'ready', detail: '' } };
  const pane = { id: 'pane', title: 'iTerm pane', window: '1', tab: '1', source: 'iterm2' };
  const native = { id: 'sh-1', title: 'zsh', tabTitle: '终端 1', window: '1', tab: '1' };
  const catalog = (device, sessions) => socket.receive({ type: 'catalog', devices: [{ ...device, sessions }] });
  await dom.act(async () => { socket.onopen(); catalog(mac, [pane]); });
  assert.equal(dom.document.querySelector('.session-item'), null);
  assert.equal(dom.document.querySelector('#create-session').textContent, '新建终端');
  await dom.click('#create-session');
  const request = socket.messages.at(-1);
  assert.equal(request.type, 'terminal-create');
  await dom.act(async () => {
    catalog(mac, [native, pane]);
    socket.receive({ type: 'terminal-create-result', requestId: request.requestId, value: { sessionId: native.id } });
  });
  assert.deepEqual(terminal.store.getState().selected, { deviceId: mac.id, sessionId: native.id });
  assert.equal(dom.document.querySelector('#close-session').hidden, false);

  await dom.click('.terminal-source-tab:nth-child(2)');
  assert.equal(terminal.store.getState().selected, null);
  assert.equal(dom.document.querySelector('#create-session'), null);
  const rows = dom.document.querySelectorAll('.session-item');
  assert.equal(rows.length, 1);
  await dom.click('.session-item');
  assert.equal(terminal.store.getState().selected.sessionId, pane.id);
  assert.equal(dom.document.querySelector('#close-session').hidden, true);

  await dom.act(async () => {
    socket.receive({ type: 'attached', deviceId: mac.id, sessionId: pane.id });
    terminal.store.setState({ draft: 'pending', frame: { type: 'screen', deviceId: mac.id, sessionId: pane.id, cols: 10, rows: 1, lines: ['old prompt'], cursor: { x: 0, y: 0 } } });
    socket.receive({ type: 'detached', reason: '此终端会话已关闭' });
    catalog(mac, [native]);
  });
  assert.equal(terminal.store.getState().selected, null);
  assert.equal(terminal.store.getState().frame, null);
  assert.equal(terminal.store.getState().draft, '');
  assert.equal(dom.document.querySelector('#workspace').classList.contains('drawer-open'), true);
  assert.equal(dom.document.querySelector('#screen-meta').hidden, true);

  await dom.act(async () => catalog({ id: 'win', name: 'PC', status: 'ready', terminal: 'powershell' }, []));
  assert.equal(dom.document.querySelector('.terminal-source-tab'), null);
  assert.equal(dom.document.querySelector('#create-session').textContent, '新建 PowerShell');
});

test('the direct iTerm2 route filters the first terminal catalog to iTerm2 panes', async t => {
  const dom = await reactDom(t), socket = new Socket(), terminal = createTerminal(environment(socket));
  await dom.render(createElement(MemoryRouter, { initialEntries: ['/terminal?source=iterm2'] }, createElement(TerminalPage, { terminal })));
  await dom.act(async () => {
    socket.onopen();
    socket.receive({ type: 'catalog', devices: [{ id: 'mac', name: 'Mac', status: 'ready', terminal: 'shell', iterm2: { status: 'ready', detail: '' }, sessions: [
      { id: 'shell', title: 'Hosted shell', window: '1', tab: '1' },
      { id: 'pane', title: 'iTerm2 pane', window: '1', tab: '1', tabTitle: 'iTerm2 pane', source: 'iterm2' },
    ] }] });
  });
  assert.equal(dom.document.querySelector('.terminal-source-tab.active').textContent, 'iTerm2');
  assert.deepEqual([...dom.document.querySelectorAll('.session-item strong')].map(item => item.textContent), ['iTerm2 pane']);
  assert.equal(dom.document.querySelector('#create-session'), null);
});

for (const kind of ['powershell', 'shell', 'iterm2']) test(`${kind} follows its wheel routing for a mouse-aware normal buffer`, async t => {
  const dom = await reactDom(t), socket = new Socket();
  const computedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = element => ({ ...computedStyle(element), paddingTop: '0', paddingBottom: '0' });
  const selection = { deviceId: kind, sessionId: 'session-1' };
  const terminal = createTerminal(environment(socket, [{ deviceId: selection.deviceId, password: 'test-device-password' }]));
  await dom.render(routed(createElement(TerminalPage, { terminal })));
  const screen = dom.document.querySelector('#terminal');
  Object.assign(screen, { scrollTop: 0, scrollLeft: 0, clientHeight: 360, scrollHeight: 360 });
  dom.document.querySelector('#grid').getBoundingClientRect = () => ({ top: 0, left: 0 });
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const frame = (mouse, alternate = false) => socket.receive({ type: 'screen', ...selection, rows: 3, cols: 120,
    lines: ['Claude Code', '', '>'], cursor: { x: 1, y: 2 }, mouse, alternate });
  await dom.act(async () => {
    socket.onopen();
    socket.receive({ type: 'catalog', devices: [{ id: selection.deviceId, name: kind, status: 'ready', terminal: kind,
      sessions: [{ id: selection.sessionId, title: 'Claude Code', window: '1', tab: '1' }] }] });
    terminal.select(selection);
    socket.receive({ type: 'attached', ...selection });
    frame(true);
    await nextFrame();
  });
  const wheelUp = () => dom.act(async () => {
    const event = new dom.window.Event('wheel');
    Object.assign(event, { deltaY: -1, deltaMode: 1, clientX: 15, clientY: 18 });
    screen.dispatchEvent(event);
    await nextFrame();
  });
  const scrolls = () => socket.messages.filter(message => message.type === 'scroll').map(({ lines, y }) => ({ lines, y }));
  await wheelUp();
  assert.deepEqual(scrolls(), kind === 'iterm2' ? [] : [{ lines: -1, y: 2 }]);
  await dom.act(async () => { frame(kind === 'iterm2', kind === 'iterm2'); await nextFrame(); });
  await wheelUp();
  assert.deepEqual(scrolls(), [{ lines: -1, y: 2 }]);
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
  let opened;
  const render = projectTree(container, item => { opened = item.id; });
  const now = Date.now();
  render([
    { deviceId: 'mac', id: 'p-empty', project: 'EmptyAgy', projectId: 'p-empty', title: 'New', kind: 'project', writable: true },
    { deviceId: 'mac', id: 'standalone', project: '未选择项目的会话', projectId: 'outside-of-project', title: 'Standalone', kind: 'chat', writable: false },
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
  const recent = container.lastElementChild;
  assert.equal(recent.querySelector('.section-label').textContent, '最近');
  recent.querySelector('.row').click();
  assert.equal(opened, 'standalone');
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

test('desktop shows Mac terminal sources and keeps custom window controls on Windows', async t => {
  const dom = await reactDom(t);
  const actions = []; let created = 0;
  const ok = value => Promise.resolve({ ok: true, value });
  const host = { deviceId: 'desktop', relay: 'offline', bridge: 'offline', agents: {},
    config: { name: 'Desktop', serverUrl: 'http://127.0.0.1:8787', projectIds: [], pluginIds: [], codexProjectIds: [] } };
  const api = {
    getState: () => ok(host), projects: () => ok([]), plugins: () => ok([]), codexProjects: () => ok([]),
    codexSharedMode: () => ok({ status: 'disabled', detail: '' }), sessionsEnabled: () => ok(false), onState: () => () => {},
    createTerminal: () => { created++; return ok('new-terminal'); },
    windowAction: action => { actions.push(action); return ok(); },
  };
  const render = platform => dom.render(routed(createElement(DesktopPage, { key: platform, client: createDesktop({ ...api, platform }) })));
  await render('darwin');
  assert.equal(dom.document.querySelector('.windows-window-controls'), null);
  await dom.click('#tab-terminal');
  assert.equal(dom.document.querySelector('#session-list .session-actions button').textContent, '新建终端');
  await dom.click('#session-list .session-actions button');
  assert.equal(created, 1);
  await dom.click('.terminal-source-switch button:nth-child(2)');
  assert.equal(dom.document.querySelector('#session-list .session-actions'), null);
  assert.match(dom.document.querySelector('#session-list').textContent, /iTerm2/);
  await render('win32');
  assert.equal(dom.document.querySelector('.terminal-source-switch'), null);
  assert.equal(dom.document.querySelector('#session-list .session-actions button').textContent, '新建 PowerShell');
  const buttons = dom.document.querySelectorAll('.sidebar-brand .windows-window-controls button');
  assert.equal(buttons.length, 3);
  await dom.act(async () => { for (const button of buttons) button.click(); });
  assert.deepEqual(actions, ['close', 'minimize', 'toggle-maximize']);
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

test('Windows Codex settings offer reconnect when the App port is ready after a failed bridge connection', async t => {
  const dom = await reactDom(t);
  const ok = value => Promise.resolve({ ok: true, value });
  let reconnects = 0;
  const host = { deviceId: 'windows', relay: 'online', bridge: 'offline', sessions: [], pluginReports: [],
    agents: { codex: { health: 'recovering', detail: 'Codex 续聊不可用：App 调试端口未监听' } },
    config: { name: 'Windows', serverUrl: 'http://127.0.0.1:8787', projectIds: [], pluginIds: [], codexProjectIds: ['p'], codexRemoteEnabled: true, codexWriteEnabled: true } };
  const client = createDesktop({ platform: 'win32', getState: () => ok(host), projects: () => ok([]), plugins: () => ok([]),
    codexProjects: () => ok([{ id: 'p', name: 'Project' }]), sessionsEnabled: () => ok(false), onState: () => () => {},
    codexSharedMode: () => ok({ status: 'enabled', detail: 'App 本机入口已验证' }),
    connectCodexBackend: () => assert.fail('the verified App must not be restarted'),
    connect: () => {
      reconnects++;
      return ok({ ...host, agents: { codex: { health: 'writable', detail: 'Codex 本机连接已验证' } } });
    },
  });
  await dom.render(routed(createElement(DesktopPage, { client })));
  await dom.click('#tab-agent');
  await dom.click('#select-agent-codex');
  const button = dom.document.getElementById('codex-connect-backend');
  const label = dom.document.getElementById('codex-mode-label');
  assert.equal(label.textContent, '自动重连中');
  assert.equal(dom.document.getElementById('overall-pill').textContent, 'Codex 正在恢复');
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, '保存并重连');
  await dom.click('#codex-connect-backend');
  assert.equal(reconnects, 1);
  assert.equal(label.textContent, 'App 已接入');
});

for (const platform of ['darwin', 'win32']) test(`${platform} can switch an incompatible desktop and reconnect without relaunching twice`, async t => {
  const dom = await reactDom(t);
  const ok = value => Promise.resolve({ ok: true, value });
  let restarts = 0, reconnects = 0;
  const host = { deviceId: 'mac', relay: 'online', bridge: 'offline', sessions: [], pluginReports: [],
    agents: { codex: { health: 'incompatible', detail: '旧接口已停用' } },
    config: { name: 'Mac', serverUrl: 'http://127.0.0.1:8787', projectIds: [], pluginIds: [], codexProjectIds: ['p'], codexRemoteEnabled: true, codexWriteEnabled: true } };
  const mode = { status: 'enabled', detail: '入口已验证' };
  const client = createDesktop({ platform, getState: () => ok(host), projects: () => ok([]), plugins: () => ok([]),
    codexProjects: () => ok([{ id: 'p', name: 'Project' }]), sessionsEnabled: () => ok(false), onState: () => () => {},
    codexSharedMode: () => ok({ ...mode, sharedBackend: true, status: 'disabled' }), connectCodexBackend: () => {
      restarts++;
      client.store.setState({ host: { ...host, agents: { codex: { health: 'writable', detail: '连接已验证' } } } });
      return ok({ ...mode, sharedBackend: true });
    },
    connect: () => { reconnects++; return ok({ ...host, agents: { codex: { health: 'writable', detail: '连接已验证' } } }); },
  });
  await dom.render(routed(createElement(DesktopPage, { client })));
  await dom.click('#tab-agent');
  await dom.click('#select-agent-codex');
  const button = dom.document.getElementById('codex-connect-backend');
  assert.equal(button.textContent, '重启并连接新版 Codex');
  await dom.click('#codex-connect-backend');
  assert.equal(restarts, 1);
  assert.equal(reconnects, 0);
  assert.equal(button.disabled, true);
});

test('React Router switches all Web surfaces and releases inactive connections and styles', async t => {
  const html = await readFile(new URL('../frontend/index.html', import.meta.url), 'utf8');
  const dom = await reactDom(t, 1280, html); const originalSocket = globalThis.WebSocket;
  const app = dom.document.getElementById('root'), startup = dom.document.getElementById('web-startup');
  const progress = dom.document.getElementById('startup-progress'), error = dom.document.getElementById('startup-error');
  function assertPending() {
    assert.equal(app.hidden, true);
    assert.equal(startup.hidden, false);
    assert.equal(progress.hidden, false);
    assert.equal(error.hidden, true);
  }
  assertPending(); // HTML alone, before any stylesheet or script has loaded.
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
  assert.doesNotMatch(dom.document.querySelector('.device-shortcuts').textContent, /浏览器/);
  await dom.act(async () => go('/'));
  localStorage.getItem = key => key === 'linkdeck-last-workspace' ? '/browser' : null;
  await dom.click('.device-card .device-enter');
  assert.equal(vault.store.getState().active, '123456789');
  assert.ok(dom.document.querySelector('#device-switcher .ld-switcher'));
  assert.equal(opened - closed, 1); assert.ok(dom.document.querySelector('link[href="/style.css"]'));
  await dom.act(async () => go('/agy')); assert.equal(opened - closed, 1); assert.ok(dom.document.querySelector('link[href="/agy.css"]')); assert.equal(dom.document.querySelector('link[href="/style.css"]'), null);
  // The page stays hidden until every stylesheet of the new route has loaded.
  assertPending();
  const agyStyle = dom.document.querySelector('link[href="/agy.css"]');
  agyStyle.dispatchEvent(new Event('load'));
  assertPending();
  dom.document.querySelector('link[href="/file-viewer.css"]').dispatchEvent(new Event('error'));
  assert.equal(app.hidden, true);
  assert.equal(startup.hidden, false);
  assert.equal(progress.hidden, true);
  assert.equal(error.hidden, false);
  await dom.act(async () => go('/codex')); assert.equal(opened - closed, 1); assert.ok(dom.document.querySelector('[aria-label="工作区导航"]')); assert.ok(dom.document.querySelector('link[href="/codex.css"]')); assert.equal(dom.document.querySelector('link[href="/agy.css"]'), null);
  assertPending();
  agyStyle.dispatchEvent(new Event('error')); // A stale request must not fail the new route.
  assertPending();
  dom.document.querySelector('link[href="/codex.css"]').dispatchEvent(new Event('load'));
  assertPending();
  dom.document.querySelector('link[href="/file-viewer.css"]').dispatchEvent(new Event('load'));
  assert.equal(app.hidden, false);
  assert.equal(startup.hidden, true);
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
  await dom.act(async () => dom.root.render(null)); assert.equal(opened, closed); assert.deepEqual([...dom.document.querySelectorAll('link[rel="stylesheet"]')].map(link => link.getAttribute('href')), ['/startup.css']);
  assert.equal(app.hidden, false);
  assert.equal(startup.hidden, true);
});

test('overview surfaces Codex direct-connect notice, reflects accurate status, and jumps to enable or reconnect', async t => {
  const dom = await reactDom(t);
  let mode = { status: 'disabled', detail: 'App 直连尚未启用；首次启用需要重启 App。' };
  let connected = 0, finishRestart, onProgress;
  const host = {
    deviceId: 'mac', relay: 'online', bridge: 'offline', detail: '',
    agents: { codex: { health: 'recovering', detail: 'Codex 续聊不可用：App 调试端口未监听；将自动重试 App 直连' } },
    sessions: [], pluginReports: [],
    config: { name: 'Mac', serverUrl: 'http://127.0.0.1:8787', tokenConfigured: true, projectIds: [], pluginIds: [], codexProjectIds: ['p'], codexRemoteEnabled: true, codexWriteEnabled: true },
  };
  const ok = value => Promise.resolve({ ok: true, value });
  const client = createDesktop({
    getState: () => ok(host),
    projects: () => ok([]),
    plugins: () => ok([]),
    codexProjects: () => ok([{ id: 'p', name: 'Project' }]),
    codexSharedMode: () => ok(mode),
    connectCodexBackend: () => new Promise(resolve => { finishRestart = resolve; }),
    onCodexSetupProgress: callback => { onProgress = callback; return () => { onProgress = undefined; }; },
    connect: value => {
      connected++;
      host.config = { ...host.config, ...value };
      host.agents = { codex: { health: 'writable', detail: 'Codex 本机连接已验证 · 支持查看、继续会话、停止与审批' } };
      return ok(host);
    },
    setCodexRemoteEnabled: enabled => {
      host.config = { ...host.config, codexRemoteEnabled: enabled };
      return ok(host);
    },
    sessionsEnabled: () => ok(false),
    onState: () => () => {},
  });
  await dom.render(routed(createElement(DesktopPage, { client })));
  const notice = dom.document.getElementById('overview-codex-notice');
  const action = dom.document.getElementById('overview-codex-action');
  assert.equal(notice.hidden, false);
  assert.equal(notice.getAttribute('data-tone'), 'warning');
  assert.match(dom.document.getElementById('overview-codex-notice-title').textContent, /App 直连未启用/);
  assert.equal(action.textContent, '去开启');
  const codexOverviewState = dom.document.querySelectorAll('#overview-agent-meta .overview-agent-state')[1];
  assert.equal(codexOverviewState.textContent, '未启用直连');
  assert.equal(codexOverviewState.classList.contains('warning'), true);
  assert.equal(dom.document.getElementById('agent-card-codex-pill').textContent, '未启用直连');
  assert.equal(dom.document.getElementById('overview-agent-pill').textContent, 'Codex 待直连');
  assert.equal(dom.document.getElementById('overview-write-pill').textContent, 'Codex 待启用直连');

  await dom.click('#overview-codex-action');
  assert.equal(dom.document.getElementById('panel-agent').hidden, false);
  assert.equal(dom.document.getElementById('agent-pane-codex').hidden, false);
  assert.equal(dom.document.activeElement, dom.document.getElementById('codex-connect-backend'));

  await dom.click('#codex-connect-backend');
  await dom.act(async () => { onProgress('正在强制退出 Codex，随后会自动重启…'); });
  assert.match(dom.document.getElementById('codex-mode-status').textContent, /强制退出.*自动重启/);
  await dom.click('#tab-overview');
  assert.match(dom.document.getElementById('overview-codex-notice-desc').textContent, /强制退出.*自动重启/);
  await dom.act(async () => {
    mode = { status: 'enabled', detail: 'App 本机入口已验证；保存并重连后检查消息桥、Codex Home 与后台进程。' };
    finishRestart({ ok: true, value: mode });
  });
  assert.equal(notice.hidden, false);
  assert.match(dom.document.getElementById('overview-codex-notice-title').textContent, /待保存并重连/);
  assert.equal(action.textContent, '保存并重连');

  await dom.click('#overview-codex-action');
  assert.equal(connected, 1);
  assert.equal(notice.hidden, true);
  assert.equal(codexOverviewState.textContent, '读写就绪');
  assert.equal(codexOverviewState.classList.contains('online'), true);

  mode = { status: 'disabled', detail: 'App 直连尚未启用' };
  await dom.click('#tab-agent');
  await dom.click('#refresh-codex');
  await dom.click('#tab-overview');
  assert.equal(notice.hidden, false);

  await dom.click('#tab-agent');
  const remoteToggle = dom.document.getElementById('codex-remote-enabled');
  await dom.act(async () => {
    remoteToggle.checked = false;
    remoteToggle.dispatchEvent(new dom.window.Event('click', { bubbles: true }));
  });
  await dom.click('#tab-overview');
  assert.equal(notice.hidden, true);

  await dom.act(async () => {
    remoteToggle.checked = true;
    remoteToggle.dispatchEvent(new dom.window.Event('click', { bubbles: true }));
  });
  await dom.act(async () => {
    client.store.setState(s => ({
      codexWriteEnabled: false,
      selected: { ...s.selected, codex: [] },
      host: { ...s.host, config: { ...s.host.config, codexProjectIds: [], codexWriteEnabled: false } },
    }));
  });
  assert.equal(notice.hidden, true);
  await dom.act(async () => dom.root.render(null));
});

test('Antigravity composer renders dual quota rings matching selected model and falls back cleanly on usage errors', async t => {
  const dom = await reactDom(t), socket = new Socket(), client = createAntigravity(environment(socket));
  const usagePayload = {
    updatedAt: Date.now(),
    plan: 'Google AI Pro',
    groups: [
      {
        name: 'Gemini Models',
        buckets: [
          { name: 'weekly', window: 'weekly', remaining: 0.7, resetAt: Date.now() + 3600_000 },
          { name: '5h', window: '5h', remaining: 0.67, resetAt: Date.now() + 1800_000 },
        ],
      },
      {
        name: 'Claude and GPT models',
        buckets: [
          { name: 'weekly', window: 'weekly', remaining: 0.4, resetAt: Date.now() + 7200_000 },
          { name: '5h', window: '5h', remaining: 0, resetAt: Date.now() + 900_000 },
        ],
      },
    ],
  };
  let failUsage = false;
  socket.handler = async op => {
    if (op === 'models') {
      return {
        selected: 'orch-neon',
        models: [
          { id: 'orch-neon', family: 'Orchestrator', variant: 'Neon', tag: '' },
          { id: 'claude-4', family: 'Claude', variant: '', tag: '' },
        ],
      };
    }
    if (op === 'usage') {
      if (failUsage) throw new Error('Antigravity 离线');
      return usagePayload;
    }
    if (op === 'history') return { version: '1:100:1', end: 100, before: null, messages: [] };
    if (op === 'queue') return [];
    return {};
  };
  await dom.render(routed(createElement(AntigravityPage, { client })));
  await dom.act(async () => {
    socket.onopen();
    socket.receive({
      type: 'catalog',
      devices: [{ id: 'mac', name: 'Mac', agy: [{ id: 'chat', project: 'Project', title: 'Chat', kind: 'chat', writable: true }] }],
    });
  });
  await dom.click('#tree .sessions .row');
  await dom.act(async () => socket.receive({ type: 'attached', deviceId: 'mac', sessionId: 'chat' }));

  const compose = dom.document.getElementById('compose');
  assert.equal(compose.classList.contains('has-quota-ring'), true);
  let ring = compose.querySelector('.compose-quota-ring');
  assert.ok(ring);
  assert.equal(ring.getAttribute('data-weekly'), '70');
  assert.equal(ring.getAttribute('data-5h'), '67');
  assert.equal(ring.querySelector('.quota-arc-weekly').getAttribute('stroke-dasharray'), '70 100');
  assert.equal(ring.querySelector('.quota-arc-weekly').getAttribute('stroke-dashoffset'), '0');
  assert.equal(ring.querySelector('.quota-glow-weekly').getAttribute('stroke-dasharray'), '70 100');
  assert.equal(ring.querySelector('.quota-glow-weekly').getAttribute('stroke-dashoffset'), '0');
  assert.equal(ring.querySelector('.quota-arc-5h').getAttribute('stroke-dasharray'), '67 100');
  assert.equal(ring.querySelector('.quota-arc-5h').getAttribute('stroke-dashoffset'), '0');
  assert.equal(ring.querySelector('.quota-glow-5h').getAttribute('stroke-dasharray'), '67 100');
  assert.equal(ring.querySelector('.quota-glow-5h').getAttribute('stroke-dashoffset'), '0');

  const focusIn = (target, relatedTarget) => dom.act(async () => {
    const event = new dom.window.Event('focusin', { bubbles: true });
    Object.assign(event, { relatedTarget });
    target.dispatchEvent(event);
  });
  const prompt = dom.document.getElementById('prompt');
  const modelButton = dom.document.getElementById('model');
  const outside = dom.document.getElementById('messages');
  const usageReads = () => socket.messages.filter(message => message.op === 'usage').map(message => message.args.refresh);
  usagePayload.groups[0].buckets[0].remaining = 0.55;
  await focusIn(prompt, outside);
  assert.deepEqual(usageReads(), [false, true]);
  assert.equal(ring.querySelector('.quota-arc-weekly').getAttribute('stroke-dasharray'), '55 100');

  await focusIn(modelButton, prompt);
  assert.deepEqual(usageReads(), [false, true]);
  usagePayload.groups[0].buckets[1].remaining = 0.5;
  await focusIn(prompt, outside);
  assert.deepEqual(usageReads(), [false, true, true]);
  assert.equal(ring.querySelector('.quota-arc-5h').getAttribute('stroke-dasharray'), '50 100');

  await dom.act(async () => client.selectModel('claude-4'));
  ring = compose.querySelector('.compose-quota-ring');
  assert.equal(ring.getAttribute('data-weekly'), '40');
  assert.equal(ring.getAttribute('data-5h'), '0');
  assert.equal(ring.querySelector('.quota-arc-weekly').getAttribute('stroke-dasharray'), '40 100');
  assert.equal(ring.querySelector('.quota-arc-weekly').getAttribute('stroke-dashoffset'), '0');
  assert.equal(ring.querySelector('.quota-arc-5h'), null);
  assert.equal(ring.querySelector('.quota-glow-5h'), null);

  failUsage = true;
  await focusIn(prompt, outside);
  assert.deepEqual(usageReads(), [false, true, true, true]);
  assert.equal(compose.querySelector('.compose-quota-ring').getAttribute('data-weekly'), '40');
  await dom.act(async () => {
    client.store.setState({ usage: null });
    await client.syncUsage();
  });
  assert.equal(dom.document.getElementById('error').textContent, '');
  assert.equal(compose.classList.contains('has-quota-ring'), false);
  assert.equal(compose.querySelector('.compose-quota-ring'), null);

  await dom.act(async () => dom.root.render(null));
});
