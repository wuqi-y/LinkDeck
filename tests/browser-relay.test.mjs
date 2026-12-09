import test from 'node:test';
import assert from 'node:assert/strict';
import { Relay } from '../server/relay.ts';
import { BrowserMedia } from '../server/browser-media.ts';
import { ClientAuth } from '../server/auth.ts';
import { authorizeUpgrade } from '../server/http.ts';

class Socket {
  readyState = 1; bufferedAmount = 0; messages = [];
  send(raw) { this.messages.push(JSON.parse(raw)); }
  close(code, reason) { this.readyState = 3; this.closed = { code, reason }; }
  last(type) { return this.messages.filter(m => m.type === type).at(-1); }
}
const raw = JSON.stringify;
const chrome = { status: 'ready', epoch: 'epoch', detail: 'ready', tabs: [{ id: 'tab1', title: 'Local', url: 'http://localhost:3000' }, { id: 'tab2', title: 'Other', url: 'https://example.test' }] };
function fixture(t) {
  const relay = new Relay(), host = new Socket(), verifier = { salt: 'A'.repeat(22), hash: 'A'.repeat(43) };
  t.after(() => relay.close());
  const device = relay.addDevice(host, { deviceId: 'mac', name: 'Mac', verifier });
  relay.handleDevice(device, raw({ type: 'browser-catalog', chrome }));
  const socket = new Socket(), viewer = relay.addViewer(socket); viewer.authorized.add('mac');
  const send = m => relay.handleViewer(viewer, raw(m));
  const attach = (id = 'tab1') => send({ type: 'attach', provider: 'browser', deviceId: 'mac', sessionId: id });
  const control = acquire => send({ type: 'control', provider: 'browser', deviceId: 'mac', sessionId: viewer.sessionId, acquire });
  const command = (action = { op: 'reload' }) => send({ type: 'browser-call', deviceId: 'mac', sessionId: viewer.sessionId, epoch: 'epoch', requestId: 'r1', action });
  return { relay, host, device, viewer, socket, send, attach, control, command, verifier };
}
test('browser shares device auth, independently of terminal readiness, and enforces exclusive control', t => {
  const f = fixture(t); f.attach();
  assert.equal(f.device.status, 'connecting'); assert.equal(f.socket.last('attached').provider, 'browser');
  assert.throws(() => f.command(), /控制权/);
  f.control(true); f.command();
  const call = f.host.last('browser-call'); assert.ok(call.leaseId); assert.equal(call.epoch, 'epoch');
  assert.equal(call.streamId, f.host.last('browser-watch').watches[0].streamId);
  const stranger = f.relay.addViewer(new Socket());
  assert.throws(() => f.relay.handleViewer(stranger, raw({ type: 'attach', provider: 'browser', deviceId: 'mac', sessionId: 'tab1' })), /不可用/);
  stranger.authorized.add('mac'); f.relay.handleViewer(stranger, raw({ type: 'attach', provider: 'browser', deviceId: 'mac', sessionId: 'tab1' }));
  assert.throws(() => f.relay.handleViewer(stranger, raw({ type: 'control', provider: 'browser', deviceId: 'mac', sessionId: 'tab1', acquire: true })), /另一个/);
  f.control(false); assert.equal(f.host.last('browser-watch').watches[0].leaseId, null);
  assert.throws(() => f.command(), /控制权/);
});
test('media tickets cannot cross roles, replay, or survive authorization revocation', t => {
  const f = fixture(t); f.attach();
  const ticket = f.socket.last('browser-media-ticket');
  assert.throws(() => f.relay.browserMedia.bind(new Socket(), 'browser-client', ticket.token), /失效/);
  const remoteMedia = new Socket(); f.relay.browserMedia.bind(remoteMedia, 'browser-web', ticket.token);
  assert.throws(() => f.relay.browserMedia.bind(new Socket(), 'browser-web', ticket.token), /失效/);
  f.relay.handleDevice(f.device, raw({ type: 'browser-media' }));
  const localMedia = new Socket(), local = f.relay.browserMedia.bind(localMedia, 'browser-client', f.host.last('browser-media-ticket').token);
  const frame = { type: 'browser-frame', tabId: 'tab1', streamId: ticket.streamId, sequence: 1, data: '/9j/AAAA', width: 1280, height: 800 };
  local.receive(raw(frame)); assert.equal(remoteMedia.last('browser-frame').sequence, 1);
  local.receive(raw({ ...frame, tabId: 'tab2' })); assert.equal(remoteMedia.messages.filter(m => m.type === 'browser-frame').length, 1);
  f.relay.revoke(f.viewer, 'mac', 'password changed'); assert.equal(remoteMedia.readyState, 3);
  local.receive(raw({ ...frame, sequence: 2 })); assert.equal(remoteMedia.last('browser-frame').sequence, 1);
  f.relay.removeDevice(f.device); assert.equal(localMedia.readyState, 3);
  assert.throws(() => local.receive(raw(frame)), /不能发送/);
});
test('switching tabs clears frames and queued results cannot be delivered to a new attachment', t => {
  const f = fixture(t); f.attach(); f.control(true); f.command();
  const call = f.host.last('browser-call'), ticket = f.socket.last('browser-media-ticket');
  f.attach('tab2'); assert.match(f.socket.last('browser-result').error, /结果未知/);
  assert.throws(() => f.relay.browserMedia.bind(new Socket(), 'browser-web', ticket.token), /失效/);
  f.relay.handleDevice(f.device, raw({ type: 'browser-result', requestId: call.requestId, value: 'late' }));
  assert.notEqual(f.socket.last('browser-result').value, 'late');
  f.relay.handleDevice(f.device, raw({ type: 'browser-catalog', chrome: { ...chrome, epoch: 'new' } }));
  assert.equal(f.viewer.sessionId, null); assert.equal(f.relay.owners.size, 0);
});
test('local Chrome disconnection revokes both connected media and unconsumed tickets', t => {
  const f = fixture(t); f.attach(); f.control(true);
  const remoteTicket = f.socket.last('browser-media-ticket');
  f.relay.handleDevice(f.device, raw({ type: 'browser-media' }));
  const socket = new Socket(), local = f.relay.browserMedia.bind(socket, 'browser-client', f.host.last('browser-media-ticket').token);
  const frame = { type: 'browser-frame', tabId: 'tab1', streamId: remoteTicket.streamId, sequence: 1, data: '/9j/AAAA', width: 1280, height: 800 };
  local.receive(raw(frame)); assert.equal(f.device.browserFrames.size, 1);
  f.relay.handleDevice(f.device, raw({ type: 'browser-catalog', chrome: { status: 'disconnected', epoch: null, tabs: [], detail: 'off' } }));
  assert.equal(socket.readyState, 3); assert.equal(f.device.browserFrames.size, 0); assert.equal(f.device.browserWatches.size, 0);
  assert.equal(f.viewer.sessionId, null); assert.equal(f.relay.owners.size, 0);
  assert.throws(() => local.receive(raw(frame)), /不能发送/);
  assert.throws(() => f.relay.browserMedia.bind(new Socket(), 'browser-web', remoteTicket.token), /失效/);
  assert.throws(() => f.relay.handleDevice(f.device, raw({ type: 'browser-media' })), /尚未连接/);
  f.relay.handleDevice(f.device, raw({ type: 'browser-catalog', chrome: { ...chrome, epoch: 'second' } }));
  f.relay.handleDevice(f.device, raw({ type: 'browser-media' }));
  const unconsumed = f.host.last('browser-media-ticket').token;
  f.relay.handleDevice(f.device, raw({ type: 'browser-catalog', chrome: { ...chrome, epoch: 'third' } }));
  assert.throws(() => f.relay.browserMedia.bind(new Socket(), 'browser-client', unconsumed), /失效/);
});
test('browser command replies are bound to their device; creation requires live explicit Chrome access', t => {
  const f = fixture(t); f.command({ op: 'create', url: 'about:blank' });
  const call = f.host.last('browser-call');
  const other = f.relay.addDevice(new Socket(), { deviceId: 'other', name: 'other', verifier: f.verifier });
  f.relay.handleDevice(other, raw({ type: 'browser-result', requestId: call.requestId, value: 'wrong' }));
  assert.equal(f.socket.last('browser-result'), undefined);
  f.relay.handleDevice(f.device, raw({ type: 'browser-result', requestId: call.requestId, value: { targetId: 'new' } }));
  assert.equal(f.socket.last('browser-result').value.targetId, 'new');
  f.relay.handleDevice(f.device, raw({ type: 'browser-catalog', chrome: { status: 'disconnected', epoch: null, tabs: [], detail: 'off' } }));
  assert.throws(() => f.command({ op: 'create', url: 'about:blank' }), /未连接/);
});
test('slow media never blocks control and single-use tickets expire', t => {
  const broker = new BrowserMedia(); t.after(() => broker.close());
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const owner = {}, token = broker.issue(owner, 'browser-web');
  t.mock.timers.tick(20_001); assert.throws(() => broker.bind(new Socket(), 'browser-web', token), /失效/);
  const socket = new Socket(); broker.bind(socket, 'browser-web', broker.issue(owner, 'browser-web'));
  socket.bufferedAmount = 900000;
  broker.send(owner, { type: 'browser-frame' }); assert.equal(socket.readyState, 1); assert.equal(socket.last('browser-frame'), undefined);
  broker.send(owner, { type: 'browser-frame', sequence: 2 });
  socket.bufferedAmount = 0; t.mock.timers.tick(100);
  assert.equal(socket.last('browser-frame').sequence, 2, 'latest frame is eventually sent even if no new frame arrives');
});
test('media upgrades require same origin or a Client token before any ticket is accepted', () => {
  const token = 't'.repeat(40), auth = new ClientAuth(token);
  const request = (url, headers = {}) => ({ url, headers: { host: 'relay.test', ...headers }, socket: {} });
  assert.equal(authorizeUpgrade(request('/connect/browser-web', { origin: 'http://evil.test' }), auth, '').status, 403);
  assert.equal(authorizeUpgrade(request('/connect/browser-web', { origin: 'http://relay.test' }), auth, '').role, 'browser-web');
  assert.equal(authorizeUpgrade(request('/connect/browser-client'), auth, '').status, 401);
  assert.equal(authorizeUpgrade(request('/connect/browser-client', { authorization: `Bearer ${token}` }), auth, '').role, 'browser-client');
});
