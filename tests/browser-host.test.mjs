import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { BrowserHost } from '../client/browser/host.ts';
import { chromeEndpoint, chromeLocations, discoverChrome } from '../client/browser/discovery.ts';
import { browserAction, browserCatalog, browserFrame } from '../shared/browser.ts';
import { tick } from './helpers/transport.mjs';

const image = '/9j/AAAA';
const targets = [
  { type: 'page', targetId: 'tab1', title: 'Local app', url: 'http://localhost:3000' },
  { type: 'page', targetId: 'tab2', title: 'LAN', url: 'http://192.168.1.2:8000' },
  { type: 'page', targetId: 'settings', title: 'Chrome settings', url: 'chrome://settings' },
  { type: 'service_worker', targetId: 'worker', url: 'https://example.test/sw.js' },
];
function fixture(t, handler, { discover, openSetup = async () => assert.fail('an existing endpoint must skip setup') } = {}) {
  const calls = [], catalogs = [], frames = [], errors = [], connections = [];
  const host = new BrowserHost({ catalog: value => catalogs.push(value), frame: value => frames.push(value), streamError: (...args) => errors.push(args) }, (endpoint, events) => {
    const rpc = {
      endpoint, events, closed: false, async connect() {},
      async call(method, params = {}, sessionId, options) {
        calls.push({ method, params, sessionId, ...(options && { options }) });
        const custom = handler?.(method, params, sessionId, options);
        if (custom !== undefined) return custom;
        if (method === 'Browser.getVersion') return { product: 'Chrome/158.0.0.0' };
        if (method === 'Target.getTargets') return { targetInfos: targets };
        if (method === 'Target.attachToTarget') return { sessionId: 'session-' + params.targetId };
        if (method === 'Target.closeTarget') return { success: true };
        if (method === 'Target.createTarget') return { targetId: 'created' };
        return {};
      },
      close() { this.closed = true; events.closed(new Error('closed')); },
    };
    connections.push(rpc); return rpc;
  }, discover ?? (async () => ({ endpoint: 'ws://127.0.0.1:9222/devtools/browser', detail: 'ready' })), openSetup);
  t.after(() => host.disconnect());
  const emit = (method, params, sessionId) => connections.at(-1).events.event({ method, params, sessionId });
  const command = (action, changes = {}) => host.command({ epoch: host.state.epoch, sessionId: 'tab1', streamId: 'stream', leaseId: 'lease', action, ...changes });
  return { host, calls, catalogs, frames, errors, connections, emit, command };
}
function mockChromePort(t, outcome = () => 'connect') {
  const sockets = [];
  t.mock.method(net, 'createConnection', options => {
    assert.equal(options.host, '127.0.0.1');
    const socket = new EventEmitter();
    socket.options = options;
    socket.setTimeout = (ms, callback) => { assert.equal(ms, 1000); socket.onTimeout = callback; return socket; };
    socket.destroy = () => { socket.destroyed = true; };
    socket.write = () => assert.fail('discovery must not send a WebSocket handshake or request consent');
    sockets.push(socket);
    queueMicrotask(() => {
      const result = outcome(options);
      if (result instanceof Error) socket.emit('error', result);
      else if (result === 'timeout') socket.onTimeout();
      else socket.emit('connect');
    });
    return socket;
  });
  return sockets;
}
test('Chrome discovery validates local port records without requesting consent', async t => {
  mockChromePort(t);
  assert.equal(chromeEndpoint('9222\n/devtools/browser\n'), 'ws://127.0.0.1:9222/devtools/browser');
  assert.equal(chromeEndpoint('50001\r\n/devtools/browser/abc-123\r\n'), 'ws://127.0.0.1:50001/devtools/browser/abc-123');
  for (const contents of ['0\n/devtools/browser', '65536\n/devtools/browser', '9222oops\n/devtools/browser', '9222\n//evil.test/devtools/browser', '9222\n/devtools/browser?next=http://evil.test', '9222\n/devtools/page/abc', '9222\n/devtools/browser\nextra']) assert.throws(() => chromeEndpoint(contents), /无效/);
  assert.equal(chromeLocations('darwin', '/users/me', {}).dataDir, path.join('/users/me', 'Library/Application Support/Google/Chrome'));
  assert.match(chromeLocations('win32', 'C:\\Users\\me', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }).dataDir, /Google\\Chrome\\User Data$/);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'chrome-discovery-')); t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal((await discoverChrome({ dataDir: dir, executables: [] })).endpoint, null);
  await writeFile(path.join(dir, 'DevToolsActivePort'), '12345\n/devtools/browser');
  assert.equal((await discoverChrome({ dataDir: dir, executables: [] })).endpoint, 'ws://127.0.0.1:12345/devtools/browser');
});
test('Windows Chrome discovery covers native, x86 and per-user installations', () => {
  const join = path.win32.join, home = 'D:\\Users\\小明';
  const local = 'E:\\Local Data', native = 'D:\\Program Files', x86 = 'D:\\Program Files (x86)';
  const executable = root => join(root, 'Google/Chrome/Application/chrome.exe');
  const found = chromeLocations('win32', home, { ProgramW6432: native, ProgramFiles: x86, 'ProgramFiles(x86)': x86, LOCALAPPDATA: local });
  assert.deepEqual(found.executables, [native, x86, local].map(executable));
  assert.equal(found.dataDir, join(local, 'Google/Chrome/User Data'));
  const fallback = join(home, 'AppData/Local');
  assert.deepEqual(chromeLocations('win32', home, {}), {
    dataDir: join(fallback, 'Google/Chrome/User Data'), executables: [executable(fallback)],
  });
});
test('stale Chrome port records return to setup until that port actually listens', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'chrome-stale-port-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'DevToolsActivePort'), contents = '9222\n/devtools/browser';
  await writeFile(file, contents);
  let listening = false;
  const sockets = mockChromePort(t, options => {
    assert.deepEqual(options, { host: '127.0.0.1', port: 9222 });
    return listening ? 'connect' : Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9222'), { code: 'ECONNREFUSED' });
  });
  const locations = { dataDir: dir, executables: [process.execPath] };
  const stale = await discoverChrome(locations);
  assert.equal(stale.installed, true);
  assert.equal(stale.endpoint, null, 'a leftover file must not bypass one-click setup');
  assert.match(stale.detail, /调试.*(未开启|不可用|未监听)/);
  assert.equal(await readFile(file, 'utf8'), contents, 'the Chrome-owned file must remain untouched');
  listening = true;
  assert.equal((await discoverChrome(locations)).endpoint, 'ws://127.0.0.1:9222/devtools/browser');
  assert.equal(sockets.length, 2);
  assert.ok(sockets.every(socket => socket.destroyed), 'discovery must release its temporary sockets');
});
test('one click recovers from a stale Chrome port and discovers the new port after setup', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'chrome-setup-port-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'DevToolsActivePort');
  await writeFile(file, '9222\n/devtools/browser');
  const sockets = mockChromePort(t, ({ port }) => port === 50001 ? 'connect' : Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9222'), { code: 'ECONNREFUSED' }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let setupOpened, opened = 0;
  const setup = new Promise(resolve => { setupOpened = resolve; });
  const f = fixture(t, undefined, {
    discover: () => discoverChrome({ dataDir: dir, executables: [process.execPath] }),
    openSetup: async () => { opened++; setupOpened(); },
  });
  const connected = f.host.connect();
  await setup; await tick();
  assert.equal(f.host.state.status, 'connecting');
  assert.equal(f.connections.length, 0, 'a dead port must not start a CDP connection');
  await writeFile(file, '50001\n/devtools/browser/new-session');
  t.mock.timers.tick(1000); await connected;
  assert.equal(opened, 1);
  assert.equal(f.host.state.status, 'ready');
  assert.deepEqual(sockets.map(socket => socket.options.port), [9222, 50001]);
  assert.equal(f.connections[0].endpoint, 'ws://127.0.0.1:50001/devtools/browser/new-session');
});
test('Chrome port discovery times out cleanly but does not swallow permission errors', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'chrome-port-errors-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'DevToolsActivePort'), '9222\n/devtools/browser');
  let outcome = 'timeout';
  const sockets = mockChromePort(t, () => outcome);
  const locations = { dataDir: dir, executables: [] };
  const timedOut = await discoverChrome(locations);
  assert.equal(timedOut.endpoint, null);
  assert.match(timedOut.detail, /无响应/);
  outcome = Object.assign(new Error('permission denied'), { code: 'EACCES' });
  await assert.rejects(discoverChrome(locations), { code: 'EACCES' });
  assert.ok(sockets.every(socket => socket.destroyed));
});
test('remote browser input rejects arbitrary CDP, local-file navigation and malformed coordinates', () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings', 'https://user:secret@example.test/', 'data:text/html,hello']) assert.throws(() => browserAction({ op: 'navigate', url }));
  assert.deepEqual(browserAction({ op: 'navigate', url: 'http://localhost:3000' }), { op: 'navigate', url: 'http://localhost:3000/' });
  assert.throws(() => browserAction({ op: 'Runtime.evaluate', expression: 'evil()' }), /不支持/);
  assert.throws(() => browserAction({ op: 'key', kind: 'keyDown', key: 'A', code: 'KeyA', keyCode: 65, modifiers: 16 }));
  assert.throws(() => browserFrame({ type: 'browser-frame', tabId: 'a', streamId: 'b', sequence: 1, data: '<svg>', width: 100, height: 100 }));
  assert.throws(() => browserCatalog({ status: 'disconnected', epoch: null, detail: '', tabs: [{ id: 'a', url: 'https://a.test', title: 'a' }] }), /不一致/);
});
test('host attaches to existing pages without changing viewport or closing the browser', async t => {
  const f = fixture(t); await f.host.connect();
  assert.equal(f.connections.length, 1); assert.equal(f.host.state.tabs.length, 3);
  assert.equal(f.host.state.tabs.find(t => t.id === 'settings').supported, false);
  await f.host.connect(); assert.equal(f.connections.length, 1);
  await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: 'lease' }]);
  assert.ok(f.calls.some(c => c.method === 'Page.startScreencast'));
  assert.ok(!f.calls.some(c => c.method.startsWith('Emulation.') || c.method === 'Browser.close'));
  await f.command({ op: 'text', text: '你好' });
  assert.deepEqual(f.calls.at(-1), { method: 'Input.insertText', params: { text: '你好' }, sessionId: 'session-tab1' });
  await f.host.watch([]); assert.equal(f.connections[0].closed, false, 'relay disconnect preserves Chrome consent');
  await assert.rejects(f.command({ op: 'reload' }), /控制权/);
  await f.host.disconnect(); assert.equal(f.connections[0].closed, true);
  assert.equal(f.calls.some(c => c.method === 'Browser.close' || c.method === 'Target.closeTarget'), false);
});
test('opening an inactive tab wakes it before enabling Page and starting its screencast', async t => {
  let awake = false;
  const f = fixture(t, (method, params) => {
    if (method === 'Target.activateTarget') { assert.equal(params.targetId, 'tab1'); awake = true; }
    if (method === 'Page.enable' && !awake) throw new Error('Page.enable 确认超时：标签页不活跃');
  });
  await f.host.connect();
  await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: null }]);
  assert.equal(awake, true, 'remote selection must wake the inactive local tab');
  assert.ok(f.calls.some(call => call.method === 'Page.startScreencast'));
  assert.equal(f.errors.length, 0);
});
test('Page setup failure detaches only that page and explicit reselection can recover it', async t => {
  let blocked = true;
  const f = fixture(t, (method, params, sessionId) => {
    if (method === 'Page.enable' && sessionId === 'session-tab1' && blocked) throw new Error('Page.enable 确认超时');
  });
  await f.host.connect();
  const epoch = f.host.state.epoch;
  const watches = [{ tabId: 'tab1', streamId: 'stream', leaseId: 'lease' }, { tabId: 'tab2', streamId: 'other-stream', leaseId: null }];
  await f.host.watch(watches);
  assert.equal(f.host.state.status, 'ready');
  assert.equal(f.host.state.epoch, epoch);
  assert.ok(f.calls.some(call => call.method === 'Target.detachFromTarget' && call.params.sessionId === 'session-tab1'), 'failed setup must release its attached session');
  assert.equal(f.calls.find(call => call.method === 'Page.enable').options?.closeOnTimeout, false);
  assert.equal(f.calls.find(call => call.method === 'Target.detachFromTarget').options?.closeOnTimeout, false);
  assert.ok(f.calls.some(call => call.method === 'Page.startScreencast' && call.sessionId === 'session-tab2'));
  assert.match(f.errors[0][2], /超时/);
  await assert.rejects(f.command({ op: 'reload' }), /未就绪|失效/);
  blocked = false;
  await f.host.watch(watches);
  assert.equal(f.calls.filter(call => call.method === 'Page.enable' && call.sessionId === 'session-tab1').length, 1, 'ordinary lease updates must not retry a failed page');
  await f.host.watch([{ ...watches[0], streamId: 'retry-stream' }, watches[1]]);
  assert.ok(f.calls.some(call => call.method === 'Page.startScreencast' && call.sessionId === 'session-tab1'));
  await f.command({ op: 'reload' }, { streamId: 'retry-stream' });
  assert.equal(f.calls.at(-1).method, 'Page.reload');
});
for (const phase of ['Target.activateTarget', 'Page.enable']) test(`leaving a page during ${phase} prevents a late screencast from starting`, async t => {
  let finish;
  const f = fixture(t, method => method === phase ? new Promise(resolve => { finish = resolve; }) : undefined);
  await f.host.connect();
  const watching = f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: null }]);
  await tick();
  const leaving = f.host.watch([]);
  finish({}); await watching; await leaving;
  assert.equal(f.host.state.status, 'ready');
  assert.equal(f.calls.some(call => call.method === 'Page.startScreencast'), false);
  assert.equal(f.calls.filter(call => call.method === 'Target.detachFromTarget').length, phase === 'Page.enable' ? 1 : 0);
});
test('frames are acknowledged and the last frame survives throttling, then stops on unsubscribe', async t => {
  const f = fixture(t); await f.host.connect(); await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: null }]);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const frame = (data = image) => f.emit('Page.screencastFrame', { sessionId: 1, data, metadata: { deviceWidth: 1280, deviceHeight: 800, offsetTop: 0 } }, 'session-tab1');
  frame(); t.mock.timers.tick(1); assert.equal(f.frames.length, 1);
  frame('/9j/AAAB'); frame('/9j/AAAC'); t.mock.timers.tick(100);
  assert.equal(f.frames.at(-1).data, '/9j/AAAC');
  assert.equal(f.calls.filter(c => c.method === 'Page.screencastFrameAck').length, 3);
  assert.equal(f.frames.at(-1).streamId, 'stream');
  await f.host.watch([]); frame(); t.mock.timers.tick(200); assert.equal(f.frames.length, 2);
});
test('mouse input converts screencast DIPs to CSS pixels using the current Chrome zoom', async t => {
  let viewport = { zoom: 1.1, scale: 1 };
  const f = fixture(t, method => method === 'Page.getLayoutMetrics' ? { cssVisualViewport: viewport } : undefined);
  await f.host.connect(); await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: 'lease' }]);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  f.emit('Page.screencastFrame', { sessionId: 1, data: image, metadata: { deviceWidth: 1531, deviceHeight: 880 } }, 'session-tab1');
  t.mock.timers.tick(1);
  const mouse = { op: 'mouse', kind: 'mousePressed', x: 550, y: 330, button: 'left', buttons: 1, modifiers: 0, clickCount: 1, deltaX: 0, deltaY: 0 };
  await f.command(mouse);
  const sent = f.calls.at(-1);
  assert.equal(sent.method, 'Input.dispatchMouseEvent');
  assert.ok(Math.abs(sent.params.x - 500) < 0.001, '110% Chrome zoom must not magnify the click a second time');
  assert.ok(Math.abs(sent.params.y - 300) < 0.001);
  await f.command({ op: 'reset-input' });
  assert.equal(f.calls.at(-1).params.type, 'mouseReleased');
  assert.equal(f.calls.at(-1).params.x, sent.params.x, 'releasing held input uses the same coordinate space');
  viewport = { zoom: 0.8, scale: 1.5 };
  await f.command({ ...mouse, kind: 'mouseWheel', button: 'none', buttons: 0, clickCount: 0, x: 600, y: 360, deltaY: 120 });
  assert.ok(Math.abs(f.calls.at(-1).params.x - 500) < 0.001, 'both changed page zoom and pinch zoom must apply');
  assert.ok(Math.abs(f.calls.at(-1).params.y - 300) < 0.001);
  assert.equal(f.calls.at(-1).params.deltaY, 120, 'wheel deltas already use CSS pixels');
});
test('missing Chrome zoom rejects mouse input instead of guessing its coordinates', async t => {
  const f = fixture(t, method => method === 'Page.getLayoutMetrics' ? { cssVisualViewport: { scale: 1 } } : undefined);
  await f.host.connect(); await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: 'lease' }]);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  f.emit('Page.screencastFrame', { sessionId: 1, data: image, metadata: { deviceWidth: 1280, deviceHeight: 800 } }, 'session-tab1');
  t.mock.timers.tick(1);
  await assert.rejects(f.command({ op: 'mouse', kind: 'mousePressed', x: 500, y: 300, button: 'left', buttons: 1, modifiers: 0, clickCount: 1, deltaX: 0, deltaY: 0 }), /缩放比例/);
  assert.equal(f.calls.some(call => call.method === 'Input.dispatchMouseEvent'), false);
  assert.equal(f.host.state.status, 'ready');
});
test('control revoked while reading Chrome zoom prevents a delayed mouse press', async t => {
  let finish;
  const f = fixture(t, method => method === 'Page.getLayoutMetrics' ? new Promise(resolve => { finish = resolve; }) : undefined);
  await f.host.connect(); await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: 'lease' }]);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  f.emit('Page.screencastFrame', { sessionId: 1, data: image, metadata: { deviceWidth: 1280, deviceHeight: 800 } }, 'session-tab1');
  t.mock.timers.tick(1);
  const pending = f.command({ op: 'mouse', kind: 'mousePressed', x: 500, y: 300, button: 'left', buttons: 1, modifiers: 0, clickCount: 1, deltaX: 0, deltaY: 0 });
  const rejected = assert.rejects(pending, /控制权/);
  await tick();
  const watch = f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: null }]);
  finish({ cssVisualViewport: { zoom: 1.1, scale: 1 } });
  await rejected; await watch;
  assert.equal(f.calls.some(call => call.method === 'Input.dispatchMouseEvent'), false);
});
test('releasing control rejects queued writes and releases held input before a new owner', async t => {
  let finish;
  const f = fixture(t, method => method === 'Input.insertText' ? new Promise(resolve => { finish = resolve; }) : undefined);
  await f.host.connect(); await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: 'lease' }]);
  await f.command({ op: 'key', kind: 'keyDown', key: 'Shift', code: 'ShiftLeft', keyCode: 16, modifiers: 8 });
  const first = f.command({ op: 'text', text: 'first' }); await tick();
  const second = f.command({ op: 'reload' }); const rejected = assert.rejects(second, /控制权/); await tick();
  const watch = f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: 'new-lease' }]);
  finish({}); await first; await rejected; await watch; await tick();
  assert.equal(f.calls.some(c => c.method === 'Page.reload'), false);
  assert.ok(f.calls.some(c => c.method === 'Input.dispatchKeyEvent' && c.params.type === 'keyUp' && c.params.key === 'Shift'));
  await f.command({ op: 'reload' }, { leaseId: 'new-lease' });
  assert.equal(f.calls.at(-1).method, 'Page.reload');
});
test('losing input focus releases held modifiers without surrendering the control lease', async t => {
  const f = fixture(t); await f.host.connect(); await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: 'lease' }]);
  await f.command({ op: 'key', kind: 'keyDown', key: 'Control', code: 'ControlLeft', keyCode: 17, modifiers: 2 });
  await f.command({ op: 'reset-input' });
  assert.deepEqual(f.calls.at(-1), { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 0 }, sessionId: 'session-tab1' });
  await f.command({ op: 'text', text: 'still controlled' });
  assert.equal(f.calls.at(-1).method, 'Input.insertText');
  await f.host.watch([]);
  assert.equal(f.calls.filter(c => c.method === 'Input.dispatchKeyEvent' && c.params.type === 'keyUp').length, 1);
});
test('closed targets discard their pending frame without detaching an already destroyed session', async t => {
  const f = fixture(t); await f.host.connect(); await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: 'lease' }]);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  f.emit('Page.screencastFrame', { sessionId: 1, data: image, metadata: { deviceWidth: 1280, deviceHeight: 800 } }, 'session-tab1');
  f.emit('Target.targetDestroyed', { targetId: 'tab1' });
  t.mock.timers.tick(100);
  assert.equal(f.frames.length, 0);
  assert.equal(f.host.state.tabs.some(tab => tab.id === 'tab1'), false);
  assert.equal(f.calls.some(call => call.method === 'Target.detachFromTarget'), false);
  await assert.rejects(f.command({ op: 'reload' }), /控制权/);
});
test('navigation failures surface and old Chrome callbacks cannot restore a new session', async t => {
  const f = fixture(t, method => method === 'Page.navigate' ? { errorText: 'net::ERR_CONNECTION_REFUSED' } : undefined);
  await f.host.connect(); await f.host.watch([{ tabId: 'tab1', streamId: 'stream', leaseId: 'lease' }]);
  await assert.rejects(f.command({ op: 'navigate', url: 'http://localhost:3000' }), /CONNECTION_REFUSED/);
  const old = f.connections[0], epoch = f.host.state.epoch;
  await f.host.disconnect(); await f.host.connect();
  old.events.event({ method: 'Target.targetCreated', params: { targetInfo: { type: 'page', targetId: 'late', url: 'https://late.test', title: 'late' } } });
  old.events.closed(new Error('old connection failed'));
  assert.equal(f.host.state.status, 'ready'); assert.ok(!f.host.state.tabs.some(t => t.id === 'late'));
  await assert.rejects(f.command({ op: 'create', url: 'about:blank' }, { epoch }), /已改变/);
});
test('cancelled Chrome discovery never connects after the user has revoked access', async () => {
  let discover; let opened = false;
  const host = new BrowserHost({ catalog() {}, frame() {}, streamError() {} }, () => { opened = true; throw new Error('must not connect'); }, () => new Promise(resolve => { discover = resolve; }));
  const connecting = host.connect(), rejected = assert.rejects(connecting, /取消/);
  await host.disconnect(); discover({ endpoint: 'ws://127.0.0.1:9222/devtools/browser' }); await rejected;
  assert.equal(opened, false); assert.equal(host.state.status, 'disconnected');
});

test('one click opens setup once and connects as soon as remote debugging is enabled', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let endpoint = null, opened = 0;
  const f = fixture(t, undefined, {
    discover: async () => ({ installed: true, endpoint }),
    openSetup: async () => { opened++; },
  });
  const connected = f.host.connect();
  await tick();
  assert.equal(opened, 1);
  assert.equal(f.host.state.status, 'connecting');
  assert.match(f.host.state.detail, /开启.*远程调试.*自动继续/);
  t.mock.timers.tick(1000); await tick();
  assert.equal(f.connections.length, 0, 'discovery polling must not send consent requests');
  endpoint = 'ws://127.0.0.1:9222/devtools/browser';
  t.mock.timers.tick(1000); await connected;
  assert.equal(opened, 1);
  assert.equal(f.connections.length, 1);
  assert.equal(f.host.state.status, 'ready');
  assert.ok(f.catalogs.some(state => state.detail.includes('授权弹窗')));
});

test('cancelling setup stops polling immediately and does not restore access later', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let discoveries = 0, endpoint = null;
  const f = fixture(t, undefined, {
    discover: async () => { discoveries++; return { installed: true, endpoint }; },
    openSetup: async () => {},
  });
  const rejected = assert.rejects(f.host.connect(), /取消/);
  await tick(); await f.host.disconnect(); await rejected;
  endpoint = 'ws://127.0.0.1:9222/devtools/browser';
  t.mock.timers.tick(120_000); await tick();
  assert.equal(discoveries, 1);
  assert.equal(f.connections.length, 0);
  assert.equal(f.host.state.status, 'disconnected');
  await f.host.connect();
  assert.equal(f.host.state.status, 'ready', 'a new local click can connect after cancellation');
});

test('setup timeout fails visibly without retrying Chrome consent', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let opened = 0;
  const f = fixture(t, undefined, {
    discover: async () => ({ installed: true, endpoint: null }),
    openSetup: async () => { opened++; },
  });
  const rejected = assert.rejects(f.host.connect(), /等待开启远程调试超时/);
  await tick();
  for (let i = 0; i < 120; i++) { t.mock.timers.tick(1000); await tick(); }
  await rejected;
  assert.equal(f.host.state.status, 'error');
  assert.match(f.host.state.detail, /超时/);
  assert.equal(opened, 1);
  assert.equal(f.connections.length, 0);
});

test('missing Chrome and setup launch failures surface without creating a connection', async t => {
  const missing = fixture(t, undefined, { discover: async () => ({ installed: false, endpoint: null }) });
  await assert.rejects(missing.host.connect(), /未检测到 Google Chrome/);
  assert.equal(missing.host.state.status, 'error');
  const failed = fixture(t, undefined, {
    discover: async () => ({ installed: true, endpoint: null }),
    openSetup: async () => { throw new Error('无法打开 Chrome 设置'); },
  });
  await assert.rejects(failed.host.connect(), /无法打开 Chrome 设置/);
  assert.equal(failed.host.state.status, 'error');
  assert.equal(failed.connections.length, 0);
});

test('a cancelled setup completion cannot disturb a newer Chrome connection', async t => {
  let endpoint = null, finishSetup;
  const f = fixture(t, undefined, {
    discover: async () => ({ installed: true, endpoint }),
    openSetup: () => new Promise(resolve => { finishSetup = resolve; }),
  });
  const rejected = assert.rejects(f.host.connect(), /取消/);
  await tick(); await f.host.disconnect();
  endpoint = 'ws://127.0.0.1:9222/devtools/browser';
  await f.host.connect();
  finishSetup(); await rejected;
  assert.equal(f.connections.length, 1);
  assert.equal(f.host.state.status, 'ready');
});
