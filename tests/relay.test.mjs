import test from 'node:test';
import assert from 'node:assert/strict';
import { Relay } from '../server/relay.ts';

class Socket {
  readyState = 1;
  bufferedAmount = 0;
  messages = [];
  send(raw) { this.messages.push(JSON.parse(raw)); }
  close(code, reason) { this.readyState = 3; this.closed = { code, reason }; }
  last(type) { return this.messages.filter(message => message.type === type).at(-1); }
}
// Routing and lease tests start from a page that already proved the device
// password; the password checks themselves are in device-auth.test.mjs.
const verifier = { salt: 'A'.repeat(22), hash: 'A'.repeat(43) };
function trusted(relay, socket) {
  const viewer = relay.addViewer(socket, 'test');
  for (const id of relay.devices.keys()) viewer.authorized.add(id);
  relay.sendCatalog(viewer);
  return viewer;
}
const raw = message => JSON.stringify(message);
const sessions = ['s1', 's2'].map(id => ({ id, title: id, window: '1', tab: '1' }));
function fixture(t) {
  const relay = new Relay(), host = new Socket();
  t.after(() => relay.close());
  const device = relay.addDevice(host, { deviceId: 'mac1', name: 'My Mac', verifier });
  relay.handleDevice(device, raw({ type: 'status', status: 'ready' }));
  relay.handleDevice(device, raw({ type: 'sessions', sessions }));
  const socket = new Socket(), viewer = trusted(relay, socket);
  const attach = sessionId => relay.handleViewer(viewer, raw({ type: 'attach', deviceId: device.id, sessionId }));
  const control = () => relay.handleViewer(viewer, raw({ type: 'control', acquire: true }));
  return { relay, host, device, socket, viewer, attach, control };
}

test('host sessions are discovered and only watched screens are routed', t => {
  const { relay, host, device, socket, attach } = fixture(t);
  assert.equal(socket.last('catalog').devices[0].sessions.length, 2);
  attach('s1');
  assert.deepEqual(host.last('watch').sessionIds, ['s1']);
  const frame = { type: 'screen', sessionId: 's2', cols: 80, rows: 1, lines: ['private'], cursor: { x: 0, y: 0 } };
  relay.handleDevice(device, raw(frame));
  assert.equal(socket.last('screen'), undefined);
  relay.handleDevice(device, raw({ ...frame, sessionId: 's1' }));
  assert.equal(socket.last('screen').deviceId, 'mac1');
});

test('input requires exclusive control and acknowledgments cannot cross hosts', t => {
  const { relay, host, device, viewer, socket, attach, control } = fixture(t);
  attach('s1');
  const command = raw({ type: 'input', text: 'pwd\r', requestId: 'req1' });
  assert.throws(() => relay.handleViewer(viewer, command), /控制权/);
  control();
  const otherSocket = new Socket(), other = trusted(relay, otherSocket);
  relay.handleViewer(other, raw({ type: 'attach', deviceId: device.id, sessionId: 's1' }));
  assert.equal(otherSocket.last('control').busy, true);
  assert.throws(() => relay.handleViewer(other, raw({ type: 'control', acquire: true })), /另一个页面/);
  relay.handleViewer(viewer, command);
  const forwarded = host.last('input');
  assert.equal(forwarded.sessionId, 's1');
  assert.equal(forwarded.text, 'pwd\r');
  const otherHost = relay.addDevice(new Socket(), { deviceId: 'mac2', name: 'Other Mac', verifier });
  relay.handleDevice(otherHost, raw({ type: 'input-result', requestId: forwarded.requestId }));
  assert.equal(socket.last('input-result'), undefined);
  relay.handleDevice(device, raw({ type: 'input-result', requestId: forwarded.requestId }));
  assert.equal(socket.last('input-result').requestId, 'req1');
  relay.removeViewer(viewer);
  assert.equal(otherSocket.last('control').busy, false);
  relay.handleViewer(other, raw({ type: 'control', acquire: true }));
  assert.equal(otherSocket.last('control').owned, true);
});

test('disconnect discards control and never replays unacknowledged input', t => {
  const { relay, device, viewer, socket, attach, control } = fixture(t);
  attach('s1'); control();
  relay.handleViewer(viewer, raw({ type: 'input', requestId: 'r1', text: 'ls\r' }));
  relay.removeDevice(device);
  assert.match(socket.last('input-result').error, /结果未知/);
  assert.equal(viewer.sessionId, null);
  assert.equal(relay.owners.size, 0);
  const reconnectedSocket = new Socket();
  relay.addDevice(reconnectedSocket, { deviceId: device.id, name: device.name, verifier });
  assert.equal(reconnectedSocket.last('input'), undefined);
  assert.throws(() => relay.handleDevice(device, raw({ type: 'sessions', sessions })), /过期/);
});

test('switching or closing sessions releases old control and subscriptions', t => {
  const { relay, host, device, viewer, socket, attach, control } = fixture(t);
  attach('s1'); control(); attach('s2');
  assert.equal(relay.owners.size, 0);
  assert.deepEqual(host.last('watch').sessionIds, ['s2']);
  assert.equal(socket.last('control').owned, false);
  relay.handleDevice(device, raw({ type: 'sessions', sessions: sessions.slice(0, 1) }));
  assert.equal(viewer.sessionId, null);
  assert.match(socket.last('detached').reason, /关闭/);
  assert.deepEqual(host.last('watch').sessionIds, []);
});

test('bridge errors invalidate sessions instead of leaving writable stale terminals', t => {
  const { relay, device, viewer, attach, control } = fixture(t);
  attach('s1'); control();
  relay.handleDevice(device, raw({ type: 'status', status: 'error', detail: 'iTerm2 unavailable' }));
  assert.equal(viewer.sessionId, null);
  assert.equal(device.sessions.length, 0);
  assert.equal(relay.owners.size, 0);
});

test('slow consumers are disconnected rather than building an unbounded output queue', t => {
  const { relay, socket } = fixture(t);
  socket.bufferedAmount = 2 * 1024 * 1024;
  assert.equal(relay.send(socket, { type: 'catalog' }), false);
  assert.equal(socket.closed.code, 1013);
});

test('host reconnect replaces a stale TCP connection and its later close cannot remove the replacement', t => {
  const { relay, device, host, viewer, attach, control } = fixture(t);
  attach('s1'); control();
  const next = relay.addDevice(new Socket(), { deviceId: device.id, name: device.name, verifier });
  assert.equal(host.closed.code, 4000);
  assert.equal(viewer.sessionId, null);
  assert.equal(relay.owners.size, 0);
  relay.removeDevice(device);
  assert.equal(relay.devices.get(device.id), next);
});

test('a failed screen is removed from the catalog to prevent automatic reattach loops', t => {
  const { relay, device, socket, viewer, attach } = fixture(t);
  attach('s1');
  relay.handleDevice(device, raw({ type: 'session-error', sessionId: 's1', error: 'Screen unsupported' }));
  assert.equal(viewer.sessionId, null);
  assert.equal(socket.last('catalog').devices[0].sessions.some(session => session.id === 's1'), false);
});

test('another viewer joining a watched session does not lose the owner or its subscription', t => {
  const { relay, host, viewer, attach, control } = fixture(t);
  attach('s1'); control();
  const second = trusted(relay, new Socket());
  relay.handleViewer(second, raw({ type: 'attach', deviceId: 'mac1', sessionId: 's1' }));
  relay.removeViewer(second);
  assert.deepEqual(host.last('watch').sessionIds, ['s1']);
  assert.equal(relay.owners.get(relay.key(viewer)), viewer);
});

test('agy is independent of terminal readiness and enforces its attachment, write lease and revocation', t => {
  const { relay, device, host, viewer, socket } = fixture(t);
  const item = { id: 's1', kind: 'chat', project: 'test', title: 'Agy', writable: true };
  const web = msg => relay.handleViewer(viewer, raw(msg));
  const target = { deviceId: 'mac1', sessionId: 's1' };
  relay.handleDevice(device, raw({ type: 'agy-catalog', items: [item] }));
  web({ type: 'attach', provider: 'agy', ...target });
  relay.handleDevice(device, raw({ type: 'status', status: 'error', detail: 'iTerm2 offline' }));
  assert.equal(viewer.sessionId, 's1');
  assert.deepEqual(host.last('watch').sessionIds, []);
  const call = { type: 'agy-call', ...target, op: 'message', args: { text: '你好' }, requestId: 'send' };
  assert.throws(() => web(call), /控制权/);
  web({ type: 'control', acquire: true, ...target });
  assert.throws(() => web({ ...call, sessionId: 'other' }), /改变/);
  assert.throws(() => web({ type: 'input', requestId: 'raw', text: 'test' }), /未知/);
  web(call);
  const command = host.last('agy-call');
  assert.equal(command.args.text, '你好');
  relay.handleDevice(device, raw({ type: 'agy-result', requestId: command.requestId, value: { delivered: true } }));
  assert.equal(socket.last('agy-result').value.delivered, true);
  // Stopping takes the same exclusive lease as sending, and never forwards without it.
  relay.handleViewer(viewer, raw({ type: 'control', acquire: false, ...target }));
  assert.throws(() => web({ ...call, op: 'stop', args: {}, requestId: 'halt' }), /控制权/);
  web({ ...call, op: 'stop', args: {}, requestId: 'halt', acquire: true });
  assert.equal(host.last('agy-call').op, 'stop');
  assert.equal(relay.owners.get(relay.key(viewer)), viewer);
  web({ ...call, op: 'history', args: {}, requestId: 'read' });
  const read = host.last('agy-call');
  relay.handleDevice(device, raw({ type: 'agy-catalog', items: [] }));
  relay.handleDevice(device, raw({ type: 'agy-result', requestId: read.requestId, value: 'private' }));
  assert.equal(viewer.sessionId, null);
  assert.equal(relay.owners.size, 0);
  assert.ok(!socket.messages.some(m => m.value === 'private'));
});

test('plugin pages and dynamic tools require the lease on their attached entry', t => {
  const { relay, device, host, viewer } = fixture(t);
  const item = { id: 'panel-a', kind: 'plugin', project: 'App', title: 'Dashboard', writable: true };
  const target = { deviceId: device.id, sessionId: item.id };
  const web = msg => relay.handleViewer(viewer, raw(msg));
  relay.handleDevice(device, raw({ type: 'agy-catalog', items: [item] }));
  web({ type: 'attach', provider: 'agy', ...target });
  const call = { type: 'agy-call', ...target, op: 'tool', args: { name: 'fresh_tool' }, requestId: 'run' };
  for (const op of ['panel', 'tools', 'tool', 'launch']) assert.throws(() => web({ ...call, op }), /控制权/);
  web({ type: 'control', acquire: true, ...target });
  assert.throws(() => web({ ...call, sessionId: 'panel-b' }), /改变/);
  web(call);
  assert.equal(host.last('agy-call').args.name, 'fresh_tool');
  relay.handleDevice(device, raw({ type: 'agy-catalog', items: [] }));
  assert.equal(viewer.sessionId, null);
  assert.equal(relay.pending.size, 0);
});

test('usage reads use the shared attachment without acquiring a write lease', t => {
  const { relay, device, host, viewer, socket } = fixture(t);
  const item = { id: 'project.usage', kind: 'project', project: 'test', title: '新建会话', writable: false };
  relay.handleDevice(device, raw({ type: 'agy-catalog', items: [item] }));
  const target = { deviceId: device.id, sessionId: item.id };
  relay.handleViewer(viewer, raw({ type: 'attach', provider: 'agy', ...target }));
  const call = { type: 'agy-call', ...target, op: 'usage', args: { refresh: true }, requestId: 'usage' };
  assert.throws(() => relay.handleViewer(viewer, raw({ ...call, sessionId: 'other' })), /改变/);
  relay.handleViewer(viewer, raw(call));
  assert.equal(relay.owners.size, 0);
  const command = host.last('agy-call');
  assert.equal(command.op, 'usage');
  assert.deepEqual(command.args, { refresh: true });
  relay.handleDevice(device, raw({ type: 'agy-result', requestId: command.requestId, value: { groups: [] } }));
  assert.deepEqual(socket.last('agy-result').value, { groups: [] });
});

test('file contents are requested on demand and returned only to the requesting viewer', t => {
  const { relay, device, host, viewer, socket } = fixture(t);
  const item = { id: 'chat.files', kind: 'chat', project: 'test', title: 'Files', writable: false };
  relay.handleDevice(device, raw({ type: 'agy-catalog', items: [item] }));
  const target = { deviceId: device.id, sessionId: item.id };
  const otherSocket = new Socket(), other = trusted(relay, otherSocket);
  for (const page of [viewer, other]) relay.handleViewer(page, raw({ type: 'attach', provider: 'agy', ...target }));
  assert.equal(host.last('agy-call'), undefined);
  relay.handleViewer(viewer, raw({ type: 'agy-call', ...target, op: 'file', args: { path: 'src/a.ts', view: 'diff' }, requestId: 'file' }));
  const command = host.last('agy-call');
  assert.equal(relay.owners.size, 0);
  assert.equal(command.op, 'file');
  relay.handleDevice(device, raw({ type: 'agy-result', requestId: command.requestId, value: { content: 'source', diff: '+source' } }));
  assert.equal(socket.last('agy-result').value.content, 'source');
  assert.equal(otherSocket.last('agy-result'), undefined);
  assert.doesNotMatch(JSON.stringify(relay.catalog()), /source/);
  const args = { path: 'image.png', view: 'preview', offset: 196608, version: 'a'.repeat(64) };
  relay.handleViewer(viewer, raw({ type: 'agy-call', ...target, op: 'file', args, requestId: 'chunk' }));
  const chunk = host.last('agy-call');
  assert.deepEqual(chunk.args, args);
  relay.handleDevice(device, raw({ type: 'agy-result', requestId: chunk.requestId, value: { data: 'AP8B' } }));
  assert.equal(socket.last('agy-result').value.data, 'AP8B');
  assert.equal(otherSocket.last('agy-result'), undefined);
});

test('sending from a project acquires control atomically and follows readiness changes without reattaching', t => {
  const { relay, device, host, viewer, socket } = fixture(t);
  const other = trusted(relay, new Socket());
  const project = { id: 'project.test', project: 'empty', projectId: 'test', title: '新建会话', kind: 'project', writable: false };
  const target = { sessionId: project.id, deviceId: device.id };
  const publish = writable => relay.handleDevice(device, raw({ type: 'agy-catalog', items: [{ ...project, writable }], chatDetail: writable ? '就绪' : '未启用' }));
  publish(false);
  for (const page of [viewer, other]) relay.handleViewer(page, raw({ type: 'attach', provider: 'agy', ...target }));
  const create = { ...target, type: 'agy-call', requestId: 'new-chat', op: 'create', acquire: true, args: { text: 'first' } };
  assert.throws(() => relay.handleViewer(viewer, raw(create)), /无法投递/);
  publish(true);
  assert.equal(socket.last('catalog').devices[0].chatDetail, '就绪');
  relay.handleViewer(viewer, raw(create));
  assert.equal(host.last('agy-call').sessionId, project.id);
  assert.throws(() => relay.handleViewer(other, raw(create)), /控制权/);
  relay.handleViewer(viewer, raw({ type: 'detach' }));
  relay.handleViewer(other, raw(create));
  assert.equal(other.sessionId, project.id);
});

test('older terminal rows are read without input control and validated before reaching the viewer', t => {
  const { relay, host, device, viewer, socket, attach } = fixture(t);
  attach('s1');
  relay.handleViewer(viewer, raw({ type: 'scrollback', before: 1200, requestId: 'old1' }));
  const forwarded = host.last('scrollback');
  assert.deepEqual({ sessionId: forwarded.sessionId, before: forwarded.before }, { sessionId: 's1', before: 1200 });
  assert.throws(() => relay.handleViewer(viewer, raw({ type: 'scrollback', before: -1, requestId: 'old2' })), /历史位置/);
  // An input acknowledgement cannot answer a scrollback request.
  relay.handleDevice(device, raw({ type: 'input-result', requestId: forwarded.requestId }));
  assert.equal(socket.last('input-result'), undefined);
  assert.throws(() => relay.handleDevice(device, raw({ type: 'scrollback-result', requestId: forwarded.requestId, value: { first: 0, top: 2, floor: 0, cols: 80, lines: ['a'] } })), /历史分页/);
  const value = { first: 1198, top: 1200, floor: 0, cols: 80, lines: ['a', 'b'] };
  relay.handleDevice(device, raw({ type: 'scrollback-result', requestId: forwarded.requestId, value }));
  assert.deepEqual(socket.last('scrollback-result'), { type: 'scrollback-result', provider: 'terminal', requestId: 'old1', error: null, value });
});

test('wheel steps for a full-screen program are forwarded without a lease but not past another page that holds input', t => {
  const { relay, host, device, viewer, socket, attach, control } = fixture(t);
  attach('s1');
  relay.handleViewer(viewer, raw({ type: 'scroll', lines: -3, x: 4, y: 2, requestId: 'w1' }));
  const forwarded = host.last('scroll');
  assert.deepEqual({ sessionId: forwarded.sessionId, lines: forwarded.lines, x: forwarded.x, y: forwarded.y }, { sessionId: 's1', lines: -3, x: 4, y: 2 });
  for (const bad of [{ lines: 0 }, { lines: 11 }, { lines: 1, x: 0 }, { lines: 1.5 }]) {
    assert.throws(() => relay.handleViewer(viewer, raw({ type: 'scroll', ...bad, requestId: 'w2' })), /滚动/);
  }
  relay.handleDevice(device, raw({ type: 'scroll-result', requestId: forwarded.requestId }));
  assert.equal(socket.last('scroll-result').requestId, 'w1');
  const otherSocket = new Socket(), other = trusted(relay, otherSocket);
  relay.handleViewer(other, raw({ type: 'attach', deviceId: device.id, sessionId: 's1' }));
  control();
  assert.throws(() => relay.handleViewer(other, raw({ type: 'scroll', lines: 1, requestId: 'w3' })), /另一个页面/);
});

for (const terminal of ['powershell', 'shell']) test(`pages open ${terminal} sessions and close them under input control`, t => {
  const { relay, host, device, socket, viewer, attach, control } = fixture(t);
  assert.equal(socket.last('catalog').devices[0].terminal, 'iterm2');
  assert.throws(() => relay.handleViewer(viewer, raw({ type: 'terminal-create', deviceId: device.id, requestId: 'c0' })), /本机新建/);

  const iterm2 = { status: 'ready', detail: 'iTerm2 已连接' };
  relay.handleDevice(device, raw({ type: 'status', status: 'ready', terminal, ...(terminal === 'shell' && { iterm2 }) }));
  const catalog = terminal === 'shell' ? [...sessions, { ...sessions[0], id: 'pane', source: 'iterm2' }] : sessions;
  relay.handleDevice(device, raw({ type: 'sessions', sessions: catalog }));
  assert.equal(socket.last('catalog').devices[0].terminal, terminal);
  assert.throws(() => relay.handleDevice(device, raw({ type: 'status', status: 'ready', terminal: 'bash' })), /终端类型无效/);

  // Creating needs no attached session, only access to the device.
  relay.handleViewer(viewer, raw({ type: 'terminal-create', deviceId: device.id, requestId: 'c1' }));
  const forwarded = host.last('terminal-create');
  assert.equal(forwarded.sessionId, undefined);
  assert.notEqual(forwarded.requestId, 'c1');
  relay.handleDevice(device, raw({ type: 'terminal-create-result', requestId: forwarded.requestId, error: null, value: { sessionId: 'ps-new', extra: 1 } }));
  assert.deepEqual(socket.last('terminal-create-result'), { type: 'terminal-create-result', provider: 'terminal', requestId: 'c1', error: null, value: { sessionId: 'ps-new' } });

  const stranger = new Socket(), outsider = relay.addViewer(stranger, 'other');
  assert.throws(() => relay.handleViewer(outsider, raw({ type: 'terminal-create', deviceId: device.id, requestId: 'c2' })), /设备不可用/);

  const close = raw({ type: 'terminal-close', requestId: 'x1' });
  if (terminal === 'shell') {
    assert.deepEqual(socket.last('catalog').devices[0].iterm2, iterm2);
    attach('pane');
    control();
    assert.throws(() => relay.handleViewer(viewer, close), /本机关闭/);
  }

  attach('s1');
  assert.throws(() => relay.handleViewer(viewer, close), /控制权/);
  control();
  relay.handleViewer(viewer, close);
  const closing = host.last('terminal-close');
  assert.equal(closing.sessionId, 's1');
  relay.handleDevice(device, raw({ type: 'terminal-close-result', requestId: closing.requestId, error: null }));
  assert.equal(socket.last('terminal-close-result').error, null);
  relay.handleDevice(device, raw({ type: 'sessions', sessions: sessions.slice(1) }));
  assert.equal(socket.last('detached').reason, '此终端会话已关闭');
});
