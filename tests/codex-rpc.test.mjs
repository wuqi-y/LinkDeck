import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { AppServerRpc } from '../client/codex/rpc.ts';

class Socket extends EventEmitter {
  readyState = 1; sent = []; terminated = 0;
  send(text, done) { const message = JSON.parse(text); this.sent.push(message); done?.(); if (message.method === 'initialize') queueMicrotask(() => this.reply(message.id, { codexHome: '/home' })); }
  reply(id, result) { this.emit('message', Buffer.from(JSON.stringify({ id, result })), false); }
  terminate() { this.readyState = 3; this.terminated++; this.emit('close'); }
}
async function fixture(t, timeout = 1000) {
  const socket = new Socket(), failures = [], incoming = [], notifications = [];
  const rpc = new AppServerRpc('ws://127.0.0.1:4999', { disconnected: error => failures.push(error), request: (...args) => incoming.push(args), notification: (...args) => notifications.push(args) }, timeout, () => socket);
  t.after(() => rpc.close()); await rpc.connect(); return { socket, rpc, failures, incoming, notifications };
}
test('app-server RPC correlates out-of-order replies and routes notifications and server requests', async t => {
  const f = await fixture(t);
  const a = f.rpc.request('a', {}), b = f.rpc.request('b', {});
  const [first, second] = f.socket.sent.slice(-2);
  f.socket.reply(second.id, { value: 2 }); f.socket.reply(first.id, { value: 1 });
  assert.deepEqual(await Promise.all([a, b]), [{ value: 1 }, { value: 2 }]);
  for (const message of [{ method: 'notice', params: { threadId: 'one' } }, { id: 'approval', method: 'request', params: {} }]) f.socket.emit('message', Buffer.from(JSON.stringify(message)), false);
  assert.deepEqual(f.notifications, [['notice', { threadId: 'one' }]]); assert.deepEqual(f.incoming, [['approval', 'request', {}]]);
  f.rpc.respond('approval', { decision: 'decline' }); assert.deepEqual(f.socket.sent.at(-1), { id: 'approval', result: { decision: 'decline' } });
});
test('timeouts close the connection, reject all pending calls and never replay writes', async t => {
  const f = await fixture(t, 15);
  const calls = [f.rpc.request('turn/start', {}), f.rpc.request('thread/read', {})];
  const result = await Promise.allSettled(calls);
  assert.ok(result.every(r => r.status === 'rejected' && /结果未知/.test(r.reason.message)));
  assert.equal(f.socket.terminated, 1); assert.equal(f.socket.sent.filter(m => m.method === 'turn/start').length, 1);
  await assert.rejects(f.rpc.request('turn/start', {}), /结果未知/);
});
test('malformed replies and disconnects fail instead of manufacturing successful results', async t => {
  const f = await fixture(t); const pending = f.rpc.request('turn/start', {});
  f.socket.reply(9999, {}); await assert.rejects(pending, /ID 不匹配/);
  assert.equal(f.failures.length, 1);
  const g = await fixture(t); const call = g.rpc.request('turn/start', {});
  g.socket.emit('close'); await assert.rejects(call, /结果未知/);
  const h = await fixture(t), malformed = h.rpc.request('turn/start', {});
  h.socket.emit('message', Buffer.from(JSON.stringify({ id: h.socket.sent.at(-1).id, error: null })), false);
  await assert.rejects(malformed, /参数无效/);
});
test('approval submission waits for the transport and reports send failure', async t => {
  const f = await fixture(t); let flush;
  f.socket.send = (_text, callback) => { flush = callback; };
  const response = f.rpc.respond('approval', { decision: 'decline' });
  flush(new Error('write failed'));
  await assert.rejects(response, /write failed/);
  assert.equal(f.failures.length, 1); assert.equal(f.socket.terminated, 1);
});
