import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { rendererBridgeExpression } from '../client/codex/app-renderer.ts';
import { AppBridgeRpc } from '../client/codex/app-rpc.ts';
import { localCodexUrl } from '../shared/codex.ts';
import { parseAppDebugPort, appDebugOwner, openAppRenderer } from '../client/codex/app-discovery.ts';

function renderer() {
  const listeners = new Set(), sent = [], received = [];
  const window = {
    location: { protocol: 'app:', hostname: '-' },
    electronBridge: { sendMessageFromView: async message => { sent.push(message); } },
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
    binding: data => received.push(JSON.parse(data)),
  };
  const context = vm.createContext({ window, setInterval: () => 1, clearInterval() {}, Date, Error, Set, Map, JSON });
  vm.runInContext(rendererBridgeExpression('bridge', 'binding'), context);
  const emit = data => { for (const listener of listeners) listener({ source: window, data }); };
  return { window, sent, received, emit, listeners };
}

test('App bridge uses the existing desktop connection without initialize or client identity changes', async () => {
  const f = renderer();
  await f.window.bridge.send({ id: 1, method: 'turn/start', params: { threadId: 'one', input: [{ type: 'text', text: 'hello' }] } });
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].type, 'mcp-request');
  assert.equal(f.sent[0].hostId, 'local');
  assert.equal(f.sent[0].request.method, 'turn/start');
  assert.equal(f.sent[0].request.params.input[0].text, 'hello');
  assert.equal(JSON.stringify(f.sent).includes('initialize'), false);
  f.emit({ type: 'mcp-response', hostId: 'local', message: { id: f.sent[0].request.id, result: { turn: { id: 'turn' } } } });
  assert.deepEqual(f.received, [{ id: 1, result: { turn: { id: 'turn' } } }]);
  await assert.rejects(f.window.bridge.send({ id: 2, method: 'initialize', params: {} }), /不允许/);
});

test('App transport is an explicit local endpoint without user-controlled code or remote targets', () => {
  assert.equal(localCodexUrl('app://'), 'app://');
  for (const endpoint of ['app://evil.example', 'app://?script=run', 'app:///tmp/script.js']) assert.throws(() => localCodexUrl(endpoint));
});

test('debug discovery requires one same-user App process listening only on loopback', () => {
  const table = '123 1 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
  const listener = 'p123\nu502\nn127.0.0.1:4999\n';
  assert.equal(parseAppDebugPort('4999\n/devtools/browser/test-id\n'), 4999);
  assert.equal(appDebugOwner(listener, table, 4999, 502), 123);
  for (const raw of ['0\n/devtools/browser/a', '65536\n/devtools/browser/a', '4999\nhttp://example.com', '4999\n/devtools/browser/a\nextra']) assert.throws(() => parseAppDebugPort(raw));
  for (const output of [listener.replace('127.0.0.1', '*'), listener.replace('502', '0'), listener + 'p124\nu502\nn127.0.0.1:4999\n', '']) assert.throws(() => appDebugOwner(output, table, 4999, 502));
  assert.throws(() => appDebugOwner(listener, table.replace('/Applications/ChatGPT.app/Contents/MacOS/ChatGPT', '/usr/bin/node'), 4999, 502));
});

test('debug discovery accepts the App socket inherited by its own helper, but no other listener', () => {
  const table = [
    '123 1 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
    '200 123 /Users/me/.codex/computer-use/Codex Computer Use.app/Contents/MacOS/SkyComputerUseService',
    '300 1 /usr/bin/node',
  ].join('\n');
  const record = (pid, device) => `p${pid}\nu502\nf72\nd${device}\nn127.0.0.1:4999\n`;
  assert.equal(appDebugOwner(record(123, '0xaa') + record(200, '0xaa'), table, 4999, 502), 123);
  // A different kernel socket, even from an App child, is a second listener.
  assert.throws(() => appDebugOwner(record(123, '0xaa') + record(200, '0xbb'), table, 4999, 502));
  // The same socket held by a process outside the App tree is refused.
  assert.throws(() => appDebugOwner(record(123, '0xaa') + record(300, '0xaa'), table, 4999, 502));
  // The inherited copy alone does not identify the App.
  assert.throws(() => appDebugOwner(record(200, '0xaa'), table, 4999, 502));
});

test('App queue start remains supported and approval responses require an observed live request', async () => {
  const f = renderer();
  await f.window.bridge.send({ id: 1, method: 'thread/queue/start', params: { threadId: 'one', queuedSubmissionId: 'q' } });
  assert.equal(f.sent[0].request.method, 'thread/queue/start');
  await assert.rejects(f.window.bridge.send({ id: 'unseen', result: { decision: 'accept' } }), /审批已过期/);
});

test('renderer never forwards configuration secrets, unrelated requests, or raw reasoning', async () => {
  const f = renderer();
  await f.window.bridge.send({ id: 1, method: 'config/read', params: { includeLayers: true } });
  f.emit({ type: 'mcp-response', hostId: 'local', message: { id: f.sent[0].request.id, result: {
    config: { secret: 'DO_NOT_FORWARD' }, layers: [{ name: { type: 'user', file: '/home/config.toml' }, config: { secret: 'DO_NOT_FORWARD' } }],
  } } });
  assert.equal(JSON.stringify(f.received).includes('DO_NOT_FORWARD'), false);
  await f.window.bridge.send({ id: 2, method: 'thread/resume', params: { threadId: 'one' } });
  f.emit({ type: 'mcp-response', hostId: 'local', message: { id: f.sent[1].request.id, result: { thread: { id: 'one' } } } });
  const count = f.received.length;
  f.emit({ type: 'mcp-request', hostId: 'local', request: { id: 3, method: 'item/commandExecution/requestApproval', params: { threadId: 'other' } } });
  f.emit({ type: 'mcp-notification', hostId: 'local', method: 'item/reasoning/textDelta', params: { threadId: 'one', delta: 'PRIVATE' } });
  f.emit({ type: 'mcp-notification', hostId: 'ssh:remote', method: 'turn/started', params: { threadId: 'one' } });
  assert.equal(f.received.length, count);
  f.emit({ type: 'mcp-notification', hostId: 'local', method: 'turn/started', params: { threadId: 'one' } });
  assert.equal(f.received.length, count + 1);
  await f.window.bridge.send({ id: 4, method: 'thread/unsubscribe', params: { threadId: 'one' } });
  assert.equal(f.sent.length, 2, 'unsubscribe must not affect the desktop connection');
  assert.equal(f.received.at(-1).result.status, 'unsubscribed');
  f.window.bridge.dispose(); assert.equal(f.listeners.size, 0);
});

test('desktop transport verifies the App home without initializing a second model client', async t => {
  const f = renderer(), evaluated = [], calls = [], failures = [];
  let emit;
  f.window.electronBridge.sendMessageFromView = async message => {
    const request = message.request; calls.push(request);
    const result = request.method === 'config/read' ? { layers: [{ name: { type: 'user', file: '/home/codex/config.toml', profile: null } }] }
      : request.method === 'server/diagnostics' ? { process: { id: 123 } } : { turn: { id: 'turn' } };
    emit({ id: request.id, result });
  };
  const rpc = new AppBridgeRpc({ notification() {}, request() {}, disconnected: error => failures.push(error) }, {
    open: async (onFrame, _onError) => {
      emit = message => onFrame(JSON.stringify({ ...message, id: Number(message.id.split(':').at(-1)) }));
      return {
        evaluate: async expression => {
          evaluated.push(expression);
          if (expression.includes('.send(')) return vm.runInNewContext(expression, { window: { [rpc.key]: f.window.bridge } });
          return true;
        },
        close() {},
      };
    },
    verify: async pid => assert.equal(pid, 123),
  });
  t.after(() => rpc.close());
  assert.deepEqual(await rpc.connect(), { codexHome: '/home/codex' });
  assert.deepEqual(await rpc.request('turn/start', { threadId: 'one' }), { turn: { id: 'turn' } });
  assert.deepEqual(calls.map(call => call.method), ['config/read', 'server/diagnostics', 'turn/start']);
  assert.equal(failures.length, 0); assert.ok(evaluated.length >= 4);
});

test('CDP transport runs the real injected adapter and does not replay a timed-out send', async t => {
  const listeners = new Set(), sent = [], failures = [];
  let bound, socket;
  const window = {
    location: { protocol: 'app:', hostname: '-' },
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
    electronBridge: { sendMessageFromView: async message => {
      sent.push(message);
      const request = message.request;
      const result = request.method === 'config/read' ? { config: { secret: 'private' }, layers: [{ name: { type: 'user', file: '/tmp/codex/config.toml' }, config: { secret: 'private' } }] }
        : request.method === 'server/diagnostics' ? { process: { id: 123 } } : null;
      if (result) for (const listener of listeners) listener({ source: window, data: { type: 'mcp-response', hostId: 'local', message: { id: request.id, result } } });
    } },
  };
  const context = vm.createContext({ window, setInterval, clearInterval, Date, Error, Set, Map, JSON });
  class Socket extends EventEmitter {
    readyState = 0;
    constructor() { super(); queueMicrotask(() => { this.readyState = 1; this.emit('open'); }); }
    reply(value) { this.emit('message', Buffer.from(JSON.stringify(value)), false); }
    send(raw, callback) {
      const request = JSON.parse(raw); callback?.();
      if (request.method === 'Runtime.addBinding') {
        bound = request.params.name;
        window[bound] = payload => this.reply({ method: 'Runtime.bindingCalled', params: { name: bound, payload } });
      }
      if (request.method === 'Runtime.evaluate') {
        Promise.resolve(vm.runInContext(request.params.expression, context)).then(value => this.reply({ id: request.id, result: { result: { value } } }), error => this.reply({ id: request.id, result: { exceptionDetails: { text: error.message } } }));
      } else this.reply({ id: request.id, result: {} });
    }
    terminate() { this.readyState = 3; this.emit('close'); }
  }
  const rpc = new AppBridgeRpc({ notification() {}, request() {}, disconnected: e => failures.push(e) }, {
    timeout: 20, verify: async () => {},
    open: (receive, failed, binding) => openAppRenderer(receive, failed, binding, {
      inspect: async () => ({ pid: 123, port: 4999 }),
      fetcher: async () => new Response(JSON.stringify([{ type: 'page', url: 'app://-/threads/one', webSocketDebuggerUrl: 'ws://127.0.0.1:4999/devtools/page/one' }])),
      makeSocket: () => socket = new Socket(),
    }),
  });
  t.after(() => rpc.close());
  assert.deepEqual(await rpc.connect(), { codexHome: '/tmp/codex' });
  await assert.rejects(rpc.request('turn/start', { threadId: 'one' }), /结果未知/);
  await assert.rejects(rpc.request('turn/start', { threadId: 'one' }), /结果未知/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.filter(m => m.request.method === 'turn/start').length, 1);
  assert.equal(failures.length, 1); assert.equal(listeners.size, 0); assert.equal(socket.readyState, 3);
});
