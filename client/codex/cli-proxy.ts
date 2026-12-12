import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { win32 } from 'node:path';
import { Duplex, Readable, Writable } from 'node:stream';
import type { ClientRequestArgs } from 'node:http';
import WebSocket from 'ws';
import { errorCode } from '../../shared/errors.ts';
import { MAX_RPC_BYTES } from './socket.ts';

export async function windowsBundledCli(application: string, exists = access) {
  const resources = win32.join(win32.dirname(application), 'resources');
  for (const relative of ['codex-cli/bin/codex.exe', 'codex.exe']) {
    const file = win32.join(resources, relative);
    try { await exists(file); return file; }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(errorCode(error) || '')) throw error; }
  }
  throw new Error('未找到桌面安装目录中的 Codex CLI');
}

/** The official proxy carries a WebSocket handshake and frames verbatim over stdio. */
export async function openCliProxy(cli: string, socketPath: string, env: NodeJS.ProcessEnv) {
  // This byte relay needs OS paths and the Codex home, but no LinkDeck tokens
  // or Electron switches from the process that requested the connection.
  const proxyEnv: NodeJS.ProcessEnv = {};
  for (const key of ['CODEX_HOME', 'SystemRoot', 'PATH', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (env[key]) proxyEnv[key] = env[key];
  }
  const proxy = spawn(cli, ['app-server', 'proxy', '--sock', socketPath], {
    env: proxyEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let detail = '';
  proxy.stderr.setEncoding('utf8').on('data', chunk => { detail = (detail + chunk).slice(-2048); });
  await once(proxy, 'spawn');
  const stream = Duplex.fromWeb({ readable: Readable.toWeb(proxy.stdout), writable: Writable.toWeb(proxy.stdin) });
  // HTTP accepts a duplex stream; @types/ws narrows that Node option to net.Socket.
  const transport: ClientRequestArgs = { createConnection: () => stream };
  const socket = new WebSocket('ws://localhost/rpc', {
    ...transport, handshakeTimeout: 5000, maxPayload: MAX_RPC_BYTES, followRedirects: false, perMessageDeflate: false,
  } as WebSocket.ClientOptions);
  proxy.once('exit', (code, signal) => {
    if ((code !== 0 || signal) && !stream.destroyed) stream.destroy(new Error(`Codex proxy exited (${code ?? signal}): ${detail.trim()}`));
  });
  socket.once('close', () => {
    if (proxy.exitCode === null && proxy.signalCode === null) proxy.kill();
    stream.destroy();
  });
  return socket;
}
