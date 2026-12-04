import { lstat, realpath } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import WebSocket from 'ws';
import { localCodexUrl } from '../../shared/codex.ts';
import { errorCode } from '../../shared/errors.ts';

export const MAX_RPC_BYTES = 8 * 1024 * 1024;

/** Codex publishes a symlink into a private temporary directory on macOS.
 * Validate both the published path and its resolved target before connecting. */
export async function codexSocketPath(path: string): Promise<string> {
  if (!isAbsolute(path) || /[\0\r\n]/.test(path)) throw new Error('socket 必须是本机绝对路径');
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error('此连接仅支持 Unix socket');
  const original = await lstat(path);
  if (original.uid !== uid) throw new Error('socket 必须属于当前用户');
  const resolved = await realpath(path);
  const target = await lstat(resolved);
  if (!target.isSocket() || target.uid !== uid || (target.mode & 0o077)) throw new Error('socket 必须属于当前用户且仅当前用户可访问');
  for (const parent of new Set([dirname(path), dirname(resolved)])) {
    const directory = await lstat(parent);
    if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== uid || (directory.mode & 0o022)) {
      throw new Error('socket 父目录必须属于当前用户且禁止其他用户写入');
    }
  }
  return resolved;
}

export async function openCodexSocket(endpoint: string, home = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  const url = localCodexUrl(endpoint);
  const options = { maxPayload: MAX_RPC_BYTES, handshakeTimeout: 5000, followRedirects: false, perMessageDeflate: false };
  if (!url.startsWith('unix://')) return new WebSocket(url, options);
  const path = await codexSocketPath(url.slice('unix://'.length) || join(home, 'app-server-control', 'app-server-control.sock')).catch(error => {
    if (errorCode(error) === 'ENOENT') throw new Error('未找到本机 Codex 共享服务；请先配置桌面使用共享服务，再保存并重连', { cause: error });
    throw error;
  });
  return new WebSocket('ws://localhost/rpc', { ...options, createConnection: () => createConnection(path) });
}
