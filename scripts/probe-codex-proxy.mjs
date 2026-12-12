// Exercise the bundled CLI in a fresh home. No desktop or model connection is required.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openCliProxy, windowsBundledCli } from '../client/codex/cli-proxy.ts';
import { AppServerRpc } from '../client/codex/rpc.ts';
import { sameCodexPath } from '../client/codex/paths.ts';
import { locateWindowsApp } from '../client/codex/restart.ts';
import { processTable } from '../client/codex/discovery.ts';

async function bundledCli() {
  if (process.platform === 'darwin') return '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
  if (process.platform !== 'win32') return;
  const app = await locateWindowsApp(await processTable());
  return windowsBundledCli(app);
}

const cli = process.argv[2] ?? await bundledCli();
if (!cli || !isAbsolute(cli)) throw new Error('Pass the absolute path of the desktop-bundled Codex CLI');
await access(cli);
const home = await realpath(await mkdtemp(join(tmpdir(), 'ldp-')));
const clients = [];
// The CLI creates this parent with its private Windows DACL. mkdtemp alone
// does not guarantee the ACL required by validate_private_socket_path.
const socketPath = join(home, 'ipc', 'c.sock');
const env = { CODEX_HOME: home, HOME: home, USERPROFILE: home };
for (const key of ['PATH', 'SystemRoot', 'USER', 'LANG', 'TMPDIR', 'TEMP', 'TMP']) {
  if (process.env[key]) env[key] = process.env[key];
}

let backend, closed;

async function connect() {
  const rpc = new AppServerRpc('unix://', {
    notification() {}, request() { throw new Error('Unexpected server request on isolated backend'); }, disconnected() {},
  }, 5000, () => openCliProxy(cli, socketPath, env));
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
  backend = spawn(cli, ['app-server', '--listen', 'unix://' + socketPath], {
    cwd: home, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  closed = new Promise(resolve => backend.once('close', resolve));
  let startupError = '';
  backend.stderr.setEncoding('utf8').on('data', chunk => { startupError = (startupError + chunk).slice(-4096); });
  await once(backend, 'spawn');
  const deadline = Date.now() + 20000;
  for (;;) {
    if (backend.exitCode !== null || backend.signalCode !== null) {
      await closed;
      throw new Error(`Isolated backend exited before socket startup (${backend.exitCode ?? backend.signalCode})\n${startupError.trim()}`);
    }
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
  if (backend) {
    if (backend.exitCode === null && backend.signalCode === null) backend.kill();
    const stopped = await Promise.race([closed.then(() => true), delay(2000, false, { ref: false })]);
    if (!stopped) { backend.kill('SIGKILL'); await closed; }
  }
  await rm(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}
