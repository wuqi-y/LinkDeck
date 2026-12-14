import type { SidecarCall } from '../types.ts';
export interface Endpoint { path: string; userTurns: boolean; media?: boolean; interactions?: boolean; fork?: boolean }
import { errorCode } from '../../../shared/errors.ts';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { MAX_FRAME_BYTES } from '../../../shared/protocol.ts';
import { ORCHESTRATOR_PREFIX } from './models.ts';

export const ipcDir = join(homedir(), '.remote-ssh-agy');
// New Orchestrator conversations and media submissions may take multiple native RPCs.
export function submissionTimeout(message: SidecarCall) {
  return message.attachments?.length || (message.op === 'create' && typeof message.model === 'string' && message.model.startsWith(ORCHESTRATOR_PREFIX))
    ? 130_000 : 35_000;
}
// Windows has no Unix sockets in a private directory. The sidecar listens on a
// random named pipe and publishes its name in `<pid>.pipe` inside the same directory.
const PIPE_PATH = /^\\\\\.\\pipe\\remote-ssh-agy-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function privateDirectory(create = false, dir = ipcDir, platform = process.platform) {
  if (create) await mkdir(dir, { mode: 0o700, recursive: true });
  const st = await lstat(dir);
  if (!st.isDirectory()) throw new Error('续聊扩展目录必须仅当前用户可访问');
  // Windows reports neither a POSIX owner nor mode bits; the directory sits in
  // the user's profile, whose ACL already limits it to that user.
  if (platform !== 'win32' && (!process.getuid || st.uid !== process.getuid() || (st.mode & 0o077))) throw new Error('续聊扩展目录必须仅当前用户可访问');
}

export function pipeName() { return `\\\\.\\pipe\\remote-ssh-agy-${randomUUID()}`; }

function running(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return errorCode(error) === 'EPERM'; }
}

/** Records the pipe of this sidecar process; the file is written whole and removed on exit. */
export async function publishPipe(path: string, dir = ipcDir, pid = process.pid) {
  if (!PIPE_PATH.test(path)) throw new Error('续聊扩展管道名称无效');
  // A sidecar ended with TerminateProcess never runs exit handlers; drop files of processes that are gone.
  for (const name of await readdir(dir)) {
    const owner = /^([1-9]\d{0,9})\.pipe$/.exec(name)?.[1];
    if (owner && Number(owner) !== pid && !running(Number(owner))) await rm(join(dir, name), { force: true });
  }
  const file = join(dir, pid + '.pipe'), temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify({ path }), { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } finally { await rm(temporary, { force: true }); }
  process.once('exit', () => { try { unlinkSync(file); } catch { /* already gone */ } });
  return file;
}

/** The pipe published in a `<pid>.pipe` file, or null when the file is not one. */
export async function publishedPipe(file: string) {
  const st = await lstat(file);
  if (!st.isFile() || st.size > 1024) return null;
  try {
    const { path } = JSON.parse(await readFile(file, 'utf8'));
    return typeof path === 'string' && PIPE_PATH.test(path) ? path : null;
  } catch (error) { if (error instanceof SyntaxError) return null; throw error; }
}

/** Addresses of running sidecars: Unix sockets, or named pipes on Windows. */
export async function candidates(dir = ipcDir, platform = process.platform) {
  const paths = [];
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if (platform === 'win32') {
      if (!/^[1-9]\d{0,9}\.pipe$/.test(name)) continue;
      try {
        const pipe = await publishedPipe(path);
        if (pipe) paths.push(pipe);
      } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
      continue;
    }
    if (!/^[1-9]\d{0,9}\.sock$/.test(name)) continue;
    try {
      const st = await lstat(path);
      if (st.isSocket() && st.uid === process.getuid!()) paths.push(path);
    } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  }
  return paths;
}

export async function endpoint(dataDir: string): Promise<Endpoint | null> {
  try { await privateDirectory(); }
  catch (e) { if (errorCode(e) === 'ENOENT') return null; throw e; }
  let writable, legacy, failure;
  for (const path of await candidates()) {
    try {
      const capabilities = await exchange<Partial<Endpoint> & { dataDir?: string }>(path, { ping: true }, 2500);
      if (capabilities?.dataDir && !samePath(capabilities.dataDir, dataDir)) continue;
      if (capabilities?.userTurns) {
        const socket = { path, userTurns: true, media: capabilities.media === true, interactions: capabilities.interactions === true, fork: capabilities.fork === true };
        // The old supervisor process may still be listening during an upgrade.
        if (socket.fork) return socket;
        writable ??= socket;
      } else legacy = { path, userTurns: false };
    } catch (error) {
      // A stale `.pipe` file of an exited sidecar points at a pipe that no longer exists.
      if (!['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(errorCode(error) || '')) failure = error;
    }
  }
  if (writable) return writable;
  if (legacy) return legacy;
  if (failure) throw failure;
  return null;
}

function samePath(a: string, b: string, platform = process.platform) {
  return platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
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
  return exchange<T>(socket.path, message, submissionTimeout(message));
}
