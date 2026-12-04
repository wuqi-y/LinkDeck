import test from 'node:test';
import assert from 'node:assert/strict';
import { Relay } from '../server/relay.ts';
import { AgentManager } from '../client/agents/manager.ts';
import { agentCatalog } from '../shared/agents.ts';

class Socket {
  readyState = 1; bufferedAmount = 0; messages = [];
  send(raw) { this.messages.push(JSON.parse(raw)); }
  close() { this.readyState = 3; }
  last(type) { return this.messages.filter(m => m.type === type).at(-1); }
}
const item = { id: 'same-id', kind: 'chat', project: 'project', title: 'chat', writable: true, operations: ['history', 'message'] };
const raw = JSON.stringify;
test('Codex approval and steer writes use the same exclusive lease and capability boundary', t => {
  const f = fixture(t);
  f.catalog('codex', [{ ...item, operations: ['activity', 'steer', 'respond'] }]);
  const first = f.view('codex'), second = f.view('codex');
  first.call('activity'); assert.equal(f.relay.owners.size, 0);
  first.call('respond', { requestId: 'approval', acquire: true, args: { id: 'approval-one', decision: 'decline' } });
  assert.equal(f.relay.owners.size, 1);
  assert.throws(() => second.call('steer', { acquire: true, args: { text: 'hello', expectedTurnId: 'turn-one' } }), /控制权/);
  f.catalog('codex', [{ ...item, writable: false, operations: ['activity'] }]);
  assert.throws(() => first.call('respond', { requestId: 'again', acquire: true, args: { id: 'approval-one', decision: 'accept' } }), /无法回应/);
});
function fixture(t) {
  const relay = new Relay(), socket = new Socket();
  t.after(() => relay.close());
  const device = relay.addDevice(socket, { deviceId: 'mac', name: 'Mac' });
  const catalog = (provider, items = [item]) => relay.handleDevice(device, raw({ type: 'agent-catalog', provider, name: provider, detail: '', items }));
  catalog('agy'); catalog('example');
  const view = provider => {
    const socket = new Socket(), viewer = relay.addViewer(socket, 'login');
    relay.handleViewer(viewer, raw({ type: 'attach', deviceId: 'mac', provider, sessionId: 'same-id' }));
    const call = (op, extras = {}) => relay.handleViewer(viewer, raw({ type: 'agent-call', provider, deviceId: 'mac', sessionId: 'same-id', requestId: 'request', op, args: op === 'message' ? { text: 'hello' } : {}, ...extras }));
    return { socket, viewer, call };
  };
  return { relay, socket, device, catalog, view };
}

test('providers with the same session ID have separate leases and cannot forge results', t => {
  const f = fixture(t), a = f.view('agy'), b = f.view('example');
  a.call('message', { acquire: true });
  const first = f.socket.last('agent-call');
  b.call('message', { acquire: true });
  assert.equal(f.relay.owners.size, 2);
  f.relay.handleDevice(f.device, raw({ type: 'agent-result', provider: 'example', requestId: first.requestId, value: 'wrong' }));
  assert.equal(a.socket.last('agent-result'), undefined);
  f.relay.handleDevice(f.device, raw({ type: 'agent-result', provider: 'agy', requestId: first.requestId, value: 'correct' }));
  assert.equal(a.socket.last('agent-result').value, 'correct');
});

test('terminal status, screens and errors never detach or leak to an agent', t => {
  const f = fixture(t), a = f.view('example');
  f.relay.handleDevice(f.device, raw({ type: 'status', status: 'error', detail: 'terminal down' }));
  f.relay.handleDevice(f.device, raw({ type: 'session-error', sessionId: 'same-id', error: 'gone' }));
  f.relay.handleDevice(f.device, raw({ type: 'screen', sessionId: 'same-id', cols: 1, rows: 1, lines: ['x'], cursor: { x: 0, y: 0 } }));
  assert.equal(a.viewer.provider, 'example');
  assert.equal(a.socket.last('screen'), undefined);
  assert.deepEqual(f.socket.last('watch').sessionIds, []);
});

test('revoking one provider cancels its pending reads and discards late replies only for that provider', t => {
  const f = fixture(t), a = f.view('agy'), b = f.view('example');
  a.call('history'); const pending = f.socket.last('agent-call');
  f.catalog('agy', []);
  assert.equal(a.viewer.provider, null);
  assert.match(a.socket.last('agent-result').error, /断开/);
  assert.equal(b.viewer.provider, 'example');
  const count = a.socket.messages.length;
  f.relay.handleDevice(f.device, raw({ type: 'agent-result', provider: 'agy', requestId: pending.requestId, value: 'private' }));
  assert.equal(a.socket.messages.length, count);
});

test('unadvertised operations, provider confusion and writes after permission revocation fail', t => {
  const f = fixture(t), a = f.view('example');
  assert.throws(() => a.call('history', { provider: 'agy' }), /改变/);
  assert.throws(() => a.call('file', { args: { path: '/private' } }), /不支持/);
  f.catalog('example', [{ ...item, writable: false }]);
  assert.throws(() => a.call('message', { acquire: true }), /无法投递/);
  assert.equal(f.relay.pending.size, 0);
});

test('generic provider registry admits a new provider without modifying relay logic', t => {
  const f = fixture(t);
  f.catalog('third-agent');
  const a = f.view('third-agent'); a.call('history');
  assert.equal(f.socket.last('agent-call').provider, 'third-agent');
  assert.throws(() => agentCatalog([{ ...item, operations: ['shell'] }]), /能力/);
  assert.throws(() => agentCatalog([item, item]), /格式/);
});

test('manager isolates startup failures and suppresses publications after disconnect', async () => {
  const events = [], statuses = [];
  let publish, closed = 0;
  const manager = new AgentManager([
    { id: 'broken', name: 'Broken', enabled: () => true, create: () => { throw new Error('unavailable'); } },
    { id: 'working', name: 'Working', enabled: () => true, create(_config, emit) {
      publish = emit;
      return { start() { emit({ type: 'agent-catalog', items: [item], detail: '' }); }, handle() {}, close() { closed++; } };
    } },
  ], msg => events.push(msg), (...args) => statuses.push(args));
  await manager.start({});
  assert.ok(events.some(e => e.provider === 'working' && e.items.length === 1));
  assert.match(statuses.find(s => s[0] === 'broken')[1], /unavailable/);
  manager.close(); const count = events.length;
  publish({ type: 'agent-catalog', items: [item], detail: 'late' });
  assert.equal(events.length, count); assert.equal(closed, 1);
});

test('oversized provider catalogs are rejected before they can disconnect unrelated viewers', t => {
  const f = fixture(t), viewer = f.view('example');
  const large = Array.from({ length: 512 }, (_, i) => ({ ...item, id: `chat-${i}`, title: '汉'.repeat(256), project: '汉'.repeat(200) }));
  assert.throws(() => f.catalog('agy', large), /目录超过传输上限/);
  assert.equal(viewer.socket.readyState, 1);
  assert.equal(f.device.agents.get('agy').items[0].id, item.id);
});

test('takeover and fork require exclusive leases even when the saved thread is read-only', t => {
  const f = fixture(t);
  f.catalog('codex', [{ ...item, writable: false, operations: ['history', 'takeover', 'fork'] }]);
  const a = f.view('codex'), b = f.view('codex');
  assert.throws(() => a.call('takeover'), /控制权/);
  a.call('takeover', { acquire: true });
  assert.equal(f.socket.last('agent-call').op, 'takeover');
  assert.throws(() => b.call('fork', { acquire: true }), /控制权/);
  assert.throws(() => a.call('fork', { acquire: true, args: { cwd: '/private' } }), /额外参数/);
  f.catalog('codex', [{ ...item, writable: false, operations: ['history'] }]);
  assert.throws(() => a.call('fork', { acquire: true }), /不支持/);
});
