import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { rendererBridgeExpression, attachManagerFunction } from '../client/codex/app-renderer.ts';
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
  const context = vm.createContext({ window, setInterval: () => 1, clearInterval() {}, Date, Error, Set, Map, JSON, Symbol });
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

test('App bridge forwards structured async questions for the joined thread', async () => {
  const f = renderer();
  await f.window.bridge.send({ id: 1, method: 'thread/resume', params: { threadId: 'one' } });
  f.emit({ type: 'mcp-response', hostId: 'local', message: { id: f.sent[0].request.id, result: { thread: { id: 'one' } } } });
  const params = { threadId: 'one', turnId: 'turn-one', item: { id: 'question', type: 'agentMessage', delivery: 'async', text: '域名？', questions: [{ title: '域名？', options: ['稍后提供', '本地验证'] }] } };
  f.emit({ type: 'mcp-notification', hostId: 'local', method: 'item/started', params });
  assert.deepEqual(f.received.at(-1), { method: 'item/started', params });
  const count = f.received.length;
  f.emit({ type: 'mcp-notification', hostId: 'local', method: 'item/started', params: { ...params, threadId: 'other' } });
  assert.equal(f.received.length, count);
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
  const context = vm.createContext({ window, setInterval, clearInterval, Date, Error, Set, Map, JSON, Symbol });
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

function fakeManager(hostId = 'local') {
  const subs = [];
  const replies = { userInput: [], command: [], fileChange: [] };
  const broken = [];
  let dups = 0, disposedDups = 0, rootDisposed = 0;
  const makeStub = (isDup) => {
    const stub = {
      toString: () => '[object RpcStub]',
      dup: () => { dups++; return makeStub(true); },
      onRpcBroken: fn => { broken.push(fn); },
      getHostId: async () => hostId,
      subscribe(opts) {
        let disposed = false;
        const handle = { [Symbol.dispose]() { disposed = true; } };
        const entry = { opts, get disposed() { return disposed; } };
        subs.push(entry);
        return Object.assign(Promise.resolve(handle), { [Symbol.dispose]() { disposed = true; } });
      },
      replyWithUserInputResponse: async (threadId, requestId, result) => { replies.userInput.push({ threadId, requestId, result }); },
      replyWithCommandExecutionApprovalDecision: async (threadId, requestId, decision) => { replies.command.push({ threadId, requestId, decision }); },
      replyWithFileChangeApprovalDecision: async (threadId, requestId, decision) => { replies.fileChange.push({ threadId, requestId, decision }); },
      [Symbol.dispose]() { if (isDup) disposedDups++; else rootDisposed++; },
    };
    return stub;
  };
  return {
    stub: makeStub(false),
    subs,
    replies,
    triggerBroken: () => { for (const fn of [...broken]) fn(new Error('utility exited')); },
    counts: () => ({ dups, disposedDups, rootDisposed }),
  };
}

test('App bridge syncs pending requestUserInput, approvals, notifications, and replies via Utility AppServerManager', async () => {
  const f = renderer();
  const mgr = fakeManager('local');
  const otherMgr = fakeManager('ssh:remote');
  const maps = [
    new Map([['local', { active: true, connection: { client: otherMgr.stub, connectedAt: 1 } }]]),
    new Map([['local', { active: true, connection: { client: mgr.stub, connectedAt: 2 } }]]),
  ];
  const attach = vm.runInContext(`(${attachManagerFunction})`, vm.createContext({ window: f.window, Symbol }));
  assert.equal(await attach.call(maps, 'bridge'), true);
  assert.equal(f.window.bridge.attachManager, undefined, 'attachManager must be one-shot');

  await f.window.bridge.send({ id: 1, method: 'thread/resume', params: { threadId: 'one' } });
  f.emit({ type: 'mcp-response', hostId: 'local', message: { id: f.sent[0].request.id, result: { thread: { id: 'one' } } } });
  assert.equal(mgr.subs.length, 2);
  const listSub = mgr.subs.find(s => s.opts.type === 'thread' && s.opts.field === 'listState');
  const notifSub = mgr.subs.find(s => s.opts.type === 'notification');
  assert.ok(listSub && notifSub);
  assert.equal(notifSub.opts.methods.includes('item/reasoning/textDelta'), false, 'private reasoning must never be subscribed');

  // Deliver initial pending requestUserInput (with wireId 0), plus unsupported/completed items to filter out.
  const qReq = {
    id: 0,
    method: 'item/tool/requestUserInput',
    params: { threadId: 'one', turnId: 'turn-1', itemId: 'call-1', questions: [{ id: 'q1', question: '选哪个？', options: [{ label: 'A', description: '' }] }] },
  };
  const cmdReq = { id: 1, method: 'item/commandExecution/requestApproval', params: { threadId: 'one', turnId: 'turn-1', itemId: 'cmd-1' } };
  const fileReq = { id: 2, method: 'item/fileChange/requestApproval', params: { threadId: 'one', turnId: 'turn-1', itemId: 'file-1' } };
  const rejectedReq = { id: 3, method: 'item/fileChange/requestApproval', params: { threadId: 'one', turnId: 'turn-1', itemId: 'big-file' } };
  listSub.opts.listener({
    requests: [
      qReq,
      cmdReq,
      fileReq,
      rejectedReq,
      { id: 9, method: 'item/tool/call', params: { threadId: 'one' } },
      { id: 10, method: 'item/tool/requestUserInput', completed: true, params: { threadId: 'one' } },
      { id: 11, method: 'item/tool/requestUserInput', params: { threadId: 'other' } },
    ],
  });
  assert.deepEqual(f.received.slice(-4), [qReq, cmdReq, fileReq, rejectedReq]);

  // Duplicate listState snapshot does not re-emit already seen requests.
  const afterInitial = f.received.length;
  listSub.opts.listener({ requests: [qReq, cmdReq, fileReq, rejectedReq] });
  assert.equal(f.received.length, afterInitial);

  // Reply to userInput, command approval, and fileChange approval through manager RPCs.
  await f.window.bridge.send({ id: 0, result: { answers: { q1: { answers: ['A'] } } } });
  await f.window.bridge.send({ id: 1, result: { decision: 'accept' } });
  await f.window.bridge.send({ id: 2, result: { decision: 'decline' } });
  assert.deepEqual(mgr.replies.userInput, [{ threadId: 'one', requestId: 0, result: { answers: { q1: { answers: ['A'] } } } }]);
  assert.deepEqual(mgr.replies.command, [{ threadId: 'one', requestId: 1, decision: 'accept' }]);
  assert.deepEqual(mgr.replies.fileChange, [{ threadId: 'one', requestId: 2, decision: 'decline' }]);
  assert.equal(f.sent.filter(m => m.type === 'mcp-response').length, 0, 'manager replies must use manager RPC, not mcp-response');

  // Local rejection leaves the native Desktop request intact and suppresses re-emission.
  await f.window.bridge.send({ id: 3, error: { code: -32601, message: '审批内容过大' } });
  assert.equal(f.sent.filter(m => m.type === 'mcp-response').length, 0);
  const beforeReEmit = f.received.length;
  listSub.opts.listener({ requests: [rejectedReq] });
  assert.equal(f.received.some((msg, i) => i >= beforeReEmit && msg.id === 3), false);
  // Previous requests 0, 1, 2 disappeared from listState -> serverRequest/resolved emitted.
  const resolvedIds = f.received.slice(beforeReEmit).filter(m => m.method === 'serverRequest/resolved').map(m => m.params.requestId).sort();
  assert.deepEqual(resolvedIds, [0, 1, 2]);

  // Manager notifications stream without duplicating window mcp-notification.
  const countBeforeNotif = f.received.length;
  f.emit({ type: 'mcp-notification', hostId: 'local', method: 'item/agentMessage/delta', params: { threadId: 'one', turnId: 'turn-1', itemId: 'm1', delta: 'dup' } });
  assert.equal(f.received.length, countBeforeNotif, 'window mcp-notification must not duplicate active manager stream');
  notifSub.opts.listener({ method: 'item/agentMessage/delta', params: { threadId: 'one', turnId: 'turn-1', itemId: 'm1', delta: 'hi' } });
  assert.deepEqual(f.received.at(-1), { method: 'item/agentMessage/delta', params: { threadId: 'one', turnId: 'turn-1', itemId: 'm1', delta: 'hi' } });

  // Unsubscribe disposes subscriptions for that thread without disposing the manager itself.
  await f.window.bridge.send({ id: 2, method: 'thread/unsubscribe', params: { threadId: 'one' } });
  assert.equal(listSub.disposed, true);
  assert.equal(notifSub.disposed, true);

  // Disposing the bridge releases only our dup() handle, never the App's own manager handle.
  f.window.bridge.dispose();
  assert.equal(mgr.counts().rootDisposed, 0);
  assert.equal(mgr.counts().disposedDups, mgr.counts().dups);
});

test('App bridge signals bridgeError and disposes when Utility AppServerManager breaks', async () => {
  const f = renderer();
  const mgr = fakeManager('local');
  const maps = [new Map([['local', { hostId: 'local', directPortGeneration: 'gen-1', rpc: mgr.stub }]])];
  const attach = vm.runInContext(`(${attachManagerFunction})`, vm.createContext({ window: f.window, Symbol }));
  assert.equal(await attach.call(maps, 'bridge'), true);
  mgr.triggerBroken();
  assert.match(f.received.at(-1).bridgeError, /后台连接发生变化/);
  assert.equal(f.listeners.size, 0);
  assert.equal(mgr.counts().rootDisposed, 0);
  assert.equal(mgr.counts().disposedDups, mgr.counts().dups);
});

test('CDP attachManager queries Map instances, releases remote objects, and delivers pending userInput through AppBridgeRpc', async t => {
  const listeners = new Set(), requests = [], released = [];
  const mgr = fakeManager('local');
  const heapMaps = [new Map([['local', { active: true, connection: { client: mgr.stub, connectedAt: 10 } }]])];
  const window = {
    location: { protocol: 'app:', hostname: '-' },
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
    electronBridge: { sendMessageFromView: async message => {
      const req = message.request;
      const result = req.method === 'config/read' ? { layers: [{ name: { type: 'user', file: '/tmp/codex/config.toml' } }] }
        : req.method === 'server/diagnostics' ? { process: { id: 123 } }
        : req.method === 'thread/resume' ? { thread: { id: req.params.threadId } } : {};
      for (const listener of listeners) listener({ source: window, data: { type: 'mcp-response', hostId: 'local', message: { id: req.id, result } } });
    } },
  };
  const context = vm.createContext({ window, setInterval, clearInterval, Date, Error, Set, Map, JSON, Symbol });
  class Socket extends EventEmitter {
    readyState = 0;
    constructor() { super(); queueMicrotask(() => { this.readyState = 1; this.emit('open'); }); }
    reply(value) { this.emit('message', Buffer.from(JSON.stringify(value)), false); }
    send(raw, callback) {
      const req = JSON.parse(raw); callback?.();
      if (req.method === 'Runtime.addBinding') {
        window[req.params.name] = payload => this.reply({ method: 'Runtime.bindingCalled', params: { name: req.params.name, payload } });
        this.reply({ id: req.id, result: {} });
      } else if (req.method === 'Runtime.evaluate') {
        if (req.params.returnByValue === false && req.params.expression === 'Map.prototype') {
          this.reply({ id: req.id, result: { result: { objectId: 'proto:Map' } } });
        } else {
          Promise.resolve(vm.runInContext(req.params.expression, context)).then(
            value => this.reply({ id: req.id, result: { result: { value } } }),
            error => this.reply({ id: req.id, result: { exceptionDetails: { text: error.message } } }),
          );
        }
      } else if (req.method === 'Runtime.queryObjects' && req.params.prototypeObjectId === 'proto:Map') {
        this.reply({ id: req.id, result: { objects: { objectId: 'objs:Map' } } });
      } else if (req.method === 'Runtime.callFunctionOn' && req.params.objectId === 'objs:Map') {
        const fn = vm.runInContext(`(${req.params.functionDeclaration})`, context);
        Promise.resolve(fn.apply(heapMaps, (req.params.arguments || []).map(a => a.value))).then(
          value => this.reply({ id: req.id, result: { result: { value } } }),
          error => this.reply({ id: req.id, result: { exceptionDetails: { text: error.message } } }),
        );
      } else if (req.method === 'Runtime.releaseObject') {
        released.push(req.params.objectId);
        this.reply({ id: req.id, result: {} });
      } else this.reply({ id: req.id, result: {} });
    }
    terminate() { this.readyState = 3; this.emit('close'); }
  }
  const rpc = new AppBridgeRpc({
    notification() {},
    request: (id, method, params) => requests.push({ id, method, params }),
    disconnected() {},
  }, {
    verify: async () => {},
    open: (receive, failed, binding) => openAppRenderer(receive, failed, binding, {
      inspect: async () => ({ pid: 123, port: 4999 }),
      fetcher: async () => new Response(JSON.stringify([{ type: 'page', url: 'app://-/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1:4999/devtools/page/one' }])),
      makeSocket: () => new Socket(),
    }),
  });
  t.after(() => rpc.close());
  assert.deepEqual(await rpc.connect(), { codexHome: '/tmp/codex' });
  assert.deepEqual(released.sort(), ['objs:Map', 'proto:Map']);

  await rpc.request('thread/resume', { threadId: 'one' });
  const listSub = mgr.subs.find(s => s.opts.field === 'listState');
  assert.ok(listSub);
  listSub.opts.listener({
    requests: [{ id: 0, method: 'item/tool/requestUserInput', params: { threadId: 'one', turnId: 't1', itemId: 'c1', questions: [{ id: 'k', question: 'Q?', options: [] }] } }],
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].id, 0);
  assert.equal(requests[0].method, 'item/tool/requestUserInput');

  await rpc.respond(0, { answers: { k: { answers: ['Yes'] } } });
  assert.deepEqual(JSON.parse(JSON.stringify(mgr.replies.userInput)), [{ threadId: 'one', requestId: 0, result: { answers: { k: { answers: ['Yes'] } } } }]);
});
