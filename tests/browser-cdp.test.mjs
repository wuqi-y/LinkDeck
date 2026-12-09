import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ChromeCdp } from '../client/browser/cdp.ts';

class Socket extends EventEmitter {
  readyState = 0; bufferedAmount = 0; sent = [];
  send(raw, done) { this.sent.push(JSON.parse(raw)); done?.(); }
  terminate() { this.readyState = 3; this.emit('close'); }
  ping() { this.emit('pong'); }
  receive(message) { this.emit('message', Buffer.from(JSON.stringify(message)), false); }
}
function fixture(t) {
  const socket = new Socket(), closed = [], events = [];
  const rpc = new ChromeCdp('ws://127.0.0.1:9222/devtools/browser', { event: value => events.push(value), closed: error => closed.push(error) }, 10000,
    (url, options) => { assert.equal(url, 'ws://127.0.0.1:9222/devtools/browser'); assert.equal(options.followRedirects, false); assert.equal(options.handshakeTimeout, 120000); return socket; });
  t.after(() => rpc.close());
  const connect = async () => { const pending = rpc.connect(); socket.readyState = 1; socket.emit('open'); await pending; };
  return { rpc, socket, closed, events, connect };
}
test('CDP flattened sessions correlate out-of-order replies and route events without a second handshake', async t => {
  const f = fixture(t); await f.connect();
  const first = f.rpc.call('Page.enable', {}, 'page-a'), second = f.rpc.call('Page.enable', {}, 'page-b');
  const [a, b] = f.socket.sent;
  f.socket.receive({ id: b.id, sessionId: 'page-b', result: { value: 'b' } });
  f.socket.receive({ method: 'Page.screencastFrame', sessionId: 'page-b', params: { data: 'frame' } });
  f.socket.receive({ id: a.id, sessionId: 'page-a', result: { value: 'a' } });
  assert.deepEqual(await first, { value: 'a' }); assert.deepEqual(await second, { value: 'b' });
  assert.equal(f.events[0].sessionId, 'page-b');
});
test('CDP rejects session mixups and rejects every outstanding write on transport loss', async t => {
  const f = fixture(t); await f.connect();
  const pending = f.rpc.call('Input.insertText', { text: 'test' }, 'page-a');
  const rejected = assert.rejects(pending, /不匹配/);
  f.socket.receive({ id: f.socket.sent[0].id, sessionId: 'page-b', result: {} }); await rejected;
  assert.equal(f.socket.readyState, 3); assert.equal(f.closed.length, 1);
  await assert.rejects(f.rpc.call('Page.reload', {}, 'page-a'), /不匹配/);
  assert.equal(f.socket.sent.length, 1);
});
test('cancelling while Chrome consent is pending settles the handshake instead of hanging', async t => {
  const f = fixture(t), pending = f.rpc.connect(), rejected = assert.rejects(pending, /断开/);
  f.rpc.close(); await rejected; assert.equal(f.closed.length, 1);
});
test('CDP command timeout fails the connection and never retries a write', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = fixture(t); await f.connect();
  const pending = f.rpc.call('Input.insertText', { text: 'once' }), rejected = assert.rejects(pending, /确认超时.*不会自动重发/);
  t.mock.timers.tick(10000); await rejected;
  assert.equal(f.socket.sent.length, 1); assert.equal(f.socket.readyState, 3);
});
test('Page setup timeout rejects only that request and ignores late responses without disconnecting Chrome', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const f = fixture(t); await f.connect();
  const setup = f.rpc.call('Page.enable', {}, 'inactive-tab', { closeOnTimeout: false });
  const timedOut = f.socket.sent.at(-1), rejected = assert.rejects(setup, /Page.enable.*超时/);
  t.mock.timers.tick(10000); await rejected;
  assert.equal(f.socket.readyState, 1, 'one inactive page must not close the browser socket');
  assert.equal(f.closed.length, 0);
  const next = f.rpc.call('Page.enable', {}, 'active-tab', { closeOnTimeout: false });
  const current = f.socket.sent.at(-1);
  f.socket.receive({ id: timedOut.id, sessionId: 'inactive-tab', result: {} });
  f.socket.receive({ id: current.id, sessionId: 'active-tab', result: { ready: true } });
  assert.deepEqual(await next, { ready: true });
  assert.equal(f.socket.sent.filter(call => call.sessionId === 'inactive-tab').length, 1);
});
test('long resource loads have an explicit deadline without changing the default command timeout',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const f=fixture(t);await f.connect();
  const long=f.rpc.call('Network.loadNetworkResource',{},'page',{closeOnTimeout:false,timeoutMs:120000});
  const timedOut=assert.rejects(long,/Network.loadNetworkResource.*超时/);
  let settled=false;void long.then(()=>{settled=true;},()=>{settled=true;});
  const normal=f.rpc.call('Page.enable',{},'page',{closeOnTimeout:false});const normalTimeout=assert.rejects(normal,/Page.enable.*超时/);
  t.mock.timers.tick(10000);await normalTimeout;assert.equal(settled,false);assert.equal(f.socket.readyState,1);
  t.mock.timers.tick(110000);await timedOut;assert.equal(f.socket.readyState,1);
});
test('a native modal pauses the blocked page deadline until the user answers',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const f=fixture(t);await f.connect();
  const click=f.rpc.call('Input.dispatchMouseEvent',{},'source');
  const {id}=f.socket.sent.at(-1);
  f.socket.receive({method:'Page.javascriptDialogOpening',sessionId:'source',params:{type:'confirm'}});
  t.mock.timers.tick(30000);
  assert.equal(f.socket.readyState,1);
  f.socket.receive({method:'Page.javascriptDialogClosed',sessionId:'source',params:{}});
  f.socket.receive({id,sessionId:'source',result:{}});
  await click;
});
