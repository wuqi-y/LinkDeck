import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as desktop from '../client/codex/discovery.ts';
import { openCodexSocket } from '../client/codex/socket.ts';

test('desktop discovery connects to the existing Unix service without selecting an independent CLI', async () => {
  const checked = [];
  const result = await desktop.detectCodexEndpoint({ endpoint: '', probe: async endpoint => checked.push(endpoint) });
  assert.deepEqual(checked, ['unix://']);
  assert.equal(result.endpoint, '');
  assert.match(result.detail, /共享服务/);
  assert.doesNotMatch(result.detail, /stdio/);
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
