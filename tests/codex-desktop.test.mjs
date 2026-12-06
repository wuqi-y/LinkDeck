import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as desktop from '../client/codex/discovery.ts';
import { openCodexSocket } from '../client/codex/socket.ts';

test('shared service status uses only socket ownership and process metadata, never RPC initialize', async () => {
  assert.equal(typeof desktop.inspectSharedService, 'function');
  const calls = [];
  const run = async (file, args) => {
    calls.push({ file, args });
    if (file === '/usr/sbin/lsof') return { stdout: 'p900\nf19\ntunix\nd0xabc\nn/private/tmp/shared.sock\np900\nf33\ntunix\nd0xdef\nn/private/tmp/shared.sock\n' };
    if (file === '/bin/ps') return { stdout: '900 800 /fixture/daemon/bin/codex' };
    assert.fail('status discovery may not start a client or server');
  };
  const result = await desktop.inspectSharedService('unix://', '/fixture/home', {
    resolveSocket: async path => { assert.equal(path, '/fixture/home/app-server-control/app-server-control.sock'); return '/private/tmp/shared.sock'; }, run,
  });
  assert.deepEqual(result, { pid: 900, socketPath: '/private/tmp/shared.sock' });
  assert.equal(calls.length, 2);
  assert.ok(calls[0].args.includes('/private/tmp/shared.sock'));
  await assert.rejects(desktop.inspectSharedService('unix://', '/fixture/home', {
    resolveSocket: async () => '/private/tmp/shared.sock',
    run: async file => file === '/bin/ps' ? { stdout: '900 800 /fixture/unrelated-process' } : run(file, []),
  }), /无法确认.*Codex/);
});

// The desktop runtime and a CLI launched by this project use the same executable.
// Only process ancestry distinguishes their session ownership.
const processes = `
100 1 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT
101 100 /Applications/ChatGPT.app/Contents/Frameworks/Helper
102 101 /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex
103 102 /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex
200 1 /Applications/LinkDeck.app/Contents/MacOS/LinkDeck
201 200 /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex
300 1 /Users/test/.codex/bin/codex`;

test('desktop ownership ignores independent CLI children and nested tool processes', () => {
  assert.equal(typeof desktop.desktopServerPids, 'function');
  assert.deepEqual(desktop.desktopServerPids(processes), [102]);
});

class Socket extends EventEmitter {
  readyState = 1; sent = []; terminated = false;
  send(raw, done) {
    const message = JSON.parse(raw); this.sent.push(message); done?.();
    if (!('id' in message)) return;
    const result = message.method === 'initialize' ? { codexHome: '/home/test' } : { process: { id: this.pid } };
    queueMicrotask(() => this.emit('message', Buffer.from(JSON.stringify({ id: message.id, result })), false));
  }
  terminate() { this.terminated = true; this.readyState = 3; this.emit('close'); }
}

test('a separate daemon cannot claim to control the running desktop process', async () => {
  assert.equal(typeof desktop.DesktopRpc, 'function');
  for (const pid of [102, 300]) {
    const socket = new Socket(); socket.pid = pid;
    const rpc = new desktop.DesktopRpc('', '/home/test', { notification() {}, request() {}, disconnected() {} }, {
      processes: async () => processes, makeSocket: async () => socket,
    });
    try {
      if (pid === 102) assert.equal((await rpc.connect()).codexHome, '/home/test');
      else { await assert.rejects(rpc.connect(), /桌面.*独立.*共享服务/); assert.equal(socket.terminated, true); }
      assert.deepEqual(socket.sent.filter(m => m.id).map(m => m.method), ['initialize', 'server/diagnostics']);
    } finally { rpc.close(); }
  }
});

test('a missing shared service explains how to recover without a CLI fallback', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-desktop-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await assert.rejects(openCodexSocket('unix://', home), /未找到.*共享服务/);
});
