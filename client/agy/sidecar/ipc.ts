import type { SidecarCall } from '../types.ts';
export interface Endpoint { path: string; userTurns: boolean; media?: boolean }
import { errorCode } from '../../../shared/errors.ts';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { MAX_FRAME_BYTES } from '../../../shared/protocol.ts';

export const ipcDir = join(homedir(), '.remote-ssh-agy');
export async function privateDirectory(create = false) {
  if (create) await mkdir(ipcDir, { mode: 0o700, recursive: true });
  const st = await lstat(ipcDir);
  if (!st.isDirectory() || st.uid !== process.getuid!() || (st.mode & 0o077)) throw new Error('续聊扩展目录必须仅当前用户可访问');
}

export async function endpoint(dataDir: string): Promise<Endpoint | null> {
  try { await privateDirectory(); }
  catch (e) { if (errorCode(e) === 'ENOENT') return null; throw e; }
  let legacy, failure;
  for (const name of await readdir(ipcDir)) {
    if (!/^[1-9]\d{0,9}\.sock$/.test(name)) continue;
    const path = join(ipcDir, name);
    try {
      const st = await lstat(path);
      if (!st.isSocket() || st.uid !== process.getuid!()) continue;
      const capabilities = await exchange<{ dataDir?: string; userTurns?: boolean; media?: boolean }>(path, { ping: true }, 2500);
      if (capabilities?.dataDir && resolve(capabilities.dataDir) !== resolve(dataDir)) continue;
      if (capabilities?.userTurns) return { path, userTurns: true, media: capabilities.media === true };
      legacy = { path, userTurns: false };
    } catch (error) {
      if (!['ENOENT', 'ECONNREFUSED', 'ECONNRESET'].includes(errorCode(error) || '')) failure = error;
    }
  }
  if (legacy) return legacy;
  if (failure) throw failure;
  return null;
}

function exchange<T = unknown>(path: string, message: SidecarCall & { ping?: boolean }, timeout: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(timeout, () => socket.destroy(new Error('扩展确认超时，投递结果未知')));
    socket.on('error', reject);
    socket.on('connect', () => socket.write(JSON.stringify(message) + '\n'));
    socket.on('data', part => {
      response += part;
      const limit = message.op === 'activity' ? MAX_FRAME_BYTES : 64 * 1024;
      if (Buffer.byteLength(response) > limit) socket.destroy(new Error('扩展响应过大'));
    });
    socket.on('end', () => {
      try {
        const ack = JSON.parse(response);
        if (ack.ok !== true) throw new Error(ack.error || '扩展未确认投递');
        resolve(ack.value);
      } catch (error) { reject(error); }
    });
  });
}

export async function deliver<T = unknown>(socket: Endpoint, message: SidecarCall): Promise<T> {
  if (!socket.userTurns) throw new Error('会话开关已开启，扩展更新尚未就绪，请稍后重试');
  // Allow model/config reads to finish before the 20-second submission request.
  return exchange<T>(socket.path, message, 35_000);
}
