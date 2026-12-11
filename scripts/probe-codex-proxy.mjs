// Exercise the bundled CLI in a fresh home. No desktop or model connection is required.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { AppServerRpc } from '../client/codex/rpc.ts';
import { sameCodexPath } from '../client/codex/paths.ts';
import { locateWindowsApp } from '../client/codex/restart.ts';
import { processTable } from '../client/codex/discovery.ts';

async function bundledCli() {
  if (process.platform === 'darwin') return '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
  if (process.platform !== 'win32') return;
  const app = await locateWindowsApp(await processTable());
  const resources = join(dirname(app), 'resources');
  for (const relative of ['codex-cli/bin/codex.exe', 'codex.exe']) {
    const file = join(resources, relative);
    try { await access(file); return file; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

const cli = process.argv[2] ?? await bundledCli();
if (!cli || !isAbsolute(cli)) throw new Error('Pass the absolute path of the desktop-bundled Codex CLI');
await access(cli);
const home = await realpath(await mkdtemp(join(tmpdir(), 'ldp-')));
const children = [];
const clients = [];
const socketPath = join(home, 'control.sock');
const env = { CODEX_HOME: home, HOME: home, USERPROFILE: home };
for (const key of ['PATH', 'SystemRoot', 'USER', 'LANG', 'TMPDIR', 'TEMP', 'TMP']) {
  if (process.env[key]) env[key] = process.env[key];
}

function start(args, stdio) {
  const child = spawn(cli, args, { cwd: home, env, windowsHide: true, stdio });
  const closed = new Promise(resolve => child.once('close', resolve));
  children.push({ child, closed });
  return child;
}

async function connect() {
  const proxy = start(['app-server', 'proxy', '--sock', socketPath], ['pipe', 'pipe', 'ignore']);
  await once(proxy, 'spawn');
  const stream = Duplex.from({ readable: proxy.stdout, writable: proxy.stdin });
  const rpc = new AppServerRpc('unix://', {
    notification() {}, request() { throw new Error('Unexpected server request on isolated backend'); }, disconnected() {},
  }, 5000, () => new WebSocket('ws://localhost/rpc', { createConnection: () => stream, handshakeTimeout: 5000, followRedirects: false }));
  clients.push(rpc);
  const init = await rpc.connect();
  assert.ok(sameCodexPath(await realpath(init.codexHome), home), 'unexpected Codex Home');
  return rpc;
}

try {
  if (process.platform === 'win32') {
    for (const key of ['LOCALAPPDATA', 'APPDATA']) {
      env[key] = join(home, key);
      await mkdir(env[key]);
    }
  }
  await writeFile(join(home, 'config.toml'), 'cli_auth_credentials_store = "file"\n');
  const backend = start(['app-server', '--listen', 'unix://' + socketPath], 'ignore');
  await once(backend, 'spawn');
  const deadline = Date.now() + 20000;
  for (;;) {
    if (backend.exitCode !== null || backend.signalCode !== null) throw new Error('Isolated backend exited before socket startup');
    try { await access(socketPath); break; }
    catch (error) { if (error.code !== 'ENOENT' || Date.now() >= deadline) throw error; }
    await delay(100);
  }
  const projectName = 'LinkDeck proxy test';
  const writer = await connect();
  assert.equal((await writer.request('server/diagnostics', {})).process.id, backend.pid);
  const { project } = await writer.request('project/create', { name: projectName, roots: [{ path: home }], idempotencyKey: crypto.randomUUID() });
  writer.close();
  const reader = await connect();
  assert.equal((await reader.request('server/diagnostics', {})).process.id, backend.pid);
  assert.equal((await reader.request('project/read', { projectId: project.id })).project.name, projectName);
  console.log(JSON.stringify({ platform: process.platform, proxyHandshake: true, sameBackend: true, projectReadAfterReconnect: true }));
} finally {
  for (const rpc of clients) rpc.close();
  for (const { child, closed } of children.reverse()) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const stopped = await Promise.race([closed.then(() => true), delay(2000, false, { ref: false })]);
    if (!stopped) { child.kill('SIGKILL'); await closed; }
  }
  await rm(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}
