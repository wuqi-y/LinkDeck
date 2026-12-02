import test from 'node:test';
import assert from 'node:assert/strict';
import { Relay } from '../server/relay.mjs';

class Socket {
  readyState = 1;
  bufferedAmount = 0;
  messages = [];
  send(raw) { this.messages.push(JSON.parse(raw)); }
  close(code, reason) { this.readyState = 3; this.closed = { code, reason }; }
  last(type) { return this.messages.filter(message => message.type === type).at(-1); }
}
const raw = message => JSON.stringify(message);
const sessions = ['s1', 's2'].map(id => ({ id, title: id, window: '1', tab: '1' }));
function fixture(t) {
  const relay = new Relay(), host = new Socket();
  t.after(() => relay.close());
  const device = relay.addDevice(host, { deviceId: 'mac1', name: 'My Mac' });
  relay.handleDevice(device, raw({ type: 'status', status: 'ready' }));
  relay.handleDevice(device, raw({ type: 'sessions', sessions }));
  const socket = new Socket(), viewer = relay.addViewer(socket, 'login');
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
  const otherSocket = new Socket(), other = relay.addViewer(otherSocket, 'another-login');
  relay.handleViewer(other, raw({ type: 'attach', deviceId: device.id, sessionId: 's1' }));
  assert.equal(otherSocket.last('control').busy, true);
  assert.throws(() => relay.handleViewer(other, raw({ type: 'control', acquire: true })), /另一个页面/);
  relay.handleViewer(viewer, command);
  const forwarded = host.last('input');
  assert.equal(forwarded.sessionId, 's1');
  assert.equal(forwarded.text, 'pwd\r');
  const otherHost = relay.addDevice(new Socket(), { deviceId: 'mac2', name: 'Other Mac' });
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
  relay.addDevice(reconnectedSocket, { deviceId: device.id, name: device.name });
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
  const next = relay.addDevice(new Socket(), { deviceId: device.id, name: device.name });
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
  const second = relay.addViewer(new Socket(), 'second');
  relay.handleViewer(second, raw({ type: 'attach', deviceId: 'mac1', sessionId: 's1' }));
  relay.removeViewer(second);
  assert.deepEqual(host.last('watch').sessionIds, ['s1']);
  assert.equal(relay.owners.get(relay.key(viewer)), viewer);
});
