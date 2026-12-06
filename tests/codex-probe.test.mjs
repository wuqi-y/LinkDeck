import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inspectCodexConnection, localCodexUrl, probeCodex } from '../scripts/probe-codex.ts';

const threadId = '12345678-1234-1234-1234-123456789abc';
const metadata = { userAgent: 'codex/fixture', codexHome: '/fixture/codex', platformFamily: 'unix', platformOs: 'macos' };

test('CLI metadata queries require explicit RPC opt-in because initialize changes daemon identity', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-probe-opt-in-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'regular-file'); await writeFile(file, 'not a socket');
  await assert.rejects(promisify(execFile)(process.execPath, ['--import=tsx', 'scripts/probe-codex.ts', '--socket', file, '--thread', threadId]),
    error => /--rpc/.test(error.stderr) && /身份/.test(error.stderr));
});
class Socket extends EventEmitter {
  readyState = 0;
  sent = [];
  terminated = false;
  constructor(reply) { super(); this.reply = reply; }
  open() { this.readyState = 1; this.emit('open'); }
  send(raw) {
    const message = JSON.parse(raw);
    this.sent.push(message);
    queueMicrotask(() => {
      const response = this.reply(message, this);
      if (response) this.emit('message', Buffer.from(JSON.stringify(response)), false);
    });
  }
  terminate() { this.terminated = true; }
}
function answer(message) {
  if (!('id' in message)) return;
  const result = message.method === 'initialize' ? metadata : message.method === 'server/diagnostics' ? { process: { id: 123 } } : { data: [threadId], nextCursor: null };
  return { id: message.id, result };
}
function run(reply = answer, timeout = 1000) {
  const socket = new Socket(reply);
  const pending = inspectCodexConnection(socket, timeout, threadId);
  socket.open();
  return { socket, pending };
}

test('probe handshakes, pages metadata and never resumes or submits a turn', async () => {
  const { socket, pending } = run(message => {
    if (message.method === 'thread/loaded/list' && !message.params.cursor) return { id: message.id, result: { data: [], nextCursor: 'page2' } };
    return answer(message);
  });
  const result = await pending;
  assert.equal(result.server.processId, 123);
  assert.equal(result.loadedThreadCount, 1);
  assert.equal(result.referenceThreadLoaded, true);
  assert.equal(result.desktopOwnership, 'unverified');
  assert.equal(result.writesTested, false);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(threadId));
  assert.deepEqual(socket.sent.map(m => m.method), ['initialize', 'initialized', 'server/diagnostics', 'thread/loaded/list', 'thread/loaded/list']);
  assert.equal(socket.terminated, true);
});

test('probe reports missing reference thread without inferring desktop ownership', async () => {
  const { pending } = run(message => message.method === 'thread/loaded/list' ? { id: message.id, result: { data: [], nextCursor: null } } : answer(message));
  const result = await pending;
  assert.equal(result.referenceThreadLoaded, false);
  assert.equal(result.desktopOwnership, 'unverified');
});

test('probe refuses server requests without answering approval or exposing its contents', async () => {
  const { socket, pending } = run(message => message.method === 'server/diagnostics'
    ? { id: 'approval', method: 'item/commandExecution/requestApproval', params: { command: 'SECRET COMMAND' } } : answer(message));
  await assert.rejects(pending, error => /不处理审批/.test(error.message) && !error.message.includes('SECRET'));
  assert.equal(socket.sent.some(m => m.id === 'approval'), false);
  assert.equal(socket.terminated, true);
});

test('unsupported RPC fails explicitly instead of falling back to another server', async () => {
  const { socket, pending } = run(message => message.method === 'server/diagnostics'
    ? { id: message.id, error: { code: -32601, message: 'Method not found' } } : answer(message));
  await assert.rejects(pending, /-32601.*Method not found/);
  assert.deepEqual(socket.sent.map(m => m.method), ['initialize', 'initialized', 'server/diagnostics']);
  assert.equal(socket.terminated, true);
});

test('probe rejects invalid responses and repeated cursors', async () => {
  for (const response of [
    message => ({ id: message.id + 1, result: metadata }),
    message => ({ id: message.id, result: null }),
    message => message.method === 'thread/loaded/list' ? { id: message.id, result: { data: [], nextCursor: 'repeated' } } : answer(message),
    message => message.method === 'thread/loaded/list' ? { id: message.id, result: { data: ['invalid'], nextCursor: null } } : answer(message),
  ]) {
    const { socket, pending } = run(response);
    await assert.rejects(pending, /无效|不匹配|重复/);
    assert.equal(socket.terminated, true);
  }
});

test('timeouts and disconnects do not retry, replay or leave socket open', async () => {
  const timed = run(() => undefined, 10);
  await assert.rejects(timed.pending, /确认超时/);
  assert.equal(timed.socket.sent.length, 1);
  assert.equal(timed.socket.terminated, true);
  const closed = run((_message, socket) => socket.emit('close') && undefined);
  await assert.rejects(closed.pending, /连接已关闭/);
  assert.equal(closed.socket.sent.length, 1);
  assert.equal(closed.socket.terminated, true);
  const socket = new Socket(answer);
  await assert.rejects(inspectCodexConnection(socket, 10), /握手超时/);
  assert.equal(socket.terminated, true);
});

test('probe rejects relative paths, regular files, symlinks and invalid thread IDs before connecting', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-probe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'file'), link = join(dir, 'link');
  await writeFile(file, 'not a socket', { mode: 0o600 });
  await symlink(file, link);
  await assert.rejects(probeCodex('relative.sock'), /绝对路径/);
  await assert.rejects(probeCodex(file), /socket 必须/);
  await assert.rejects(probeCodex(link), /socket 必须/);
  await assert.rejects(probeCodex(file, 'invalid'), /UUID/);
});

test('WebSocket diagnostic only accepts numeric loopback without credentials or query tokens', () => {
  assert.equal(localCodexUrl('ws://127.0.0.1:4500'), 'ws://127.0.0.1:4500/');
  assert.equal(localCodexUrl('ws://[::1]:4500/rpc'), 'ws://[::1]:4500/rpc');
  for (const url of ['ws://example.com:4500', 'ws://127.0.0.1', 'ws://127.0.0.1:4500?token=secret', 'ws://user:secret@127.0.0.1:4500', 'ws://127.0.0.1:4500/other', 'ws://localhost:4500', 'wss://127.0.0.1:4500']) {
    assert.throws(() => localCodexUrl(url), /仅支持/);
  }
});
