import type { rendererUsage } from './usage-renderer.ts';
import { stripTypeScriptTypes } from 'node:module';
import { errorCode } from '../../shared/errors.ts';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import WebSocket from 'ws';

// Compile this isolated source with Node's type eraser: function.toString() from
// a loader may capture injected helpers that do not exist in the remote renderer.
declare const __AGY_RENDERER_SOURCE__: string | undefined;
const rendererSource = typeof __AGY_RENDERER_SOURCE__ !== 'undefined' ? __AGY_RENDERER_SOURCE__
  : stripTypeScriptTypes(await readFile(new URL('./usage-renderer.ts', import.meta.url), 'utf8'), { mode: 'strip' })
    .replace('export async function rendererUsage', 'async function rendererUsage').trim();
export function rendererUsageExpression(profile: string[], refresh: boolean) {
  return `(${rendererSource})(${JSON.stringify(profile)},${refresh === true})`;
}

async function connect(file: string) {
  let source;
  try { source = await readFile(file, 'utf8'); }
  catch (error) {
    if (errorCode(error) === 'ENOENT') throw new Error('未找到 Antigravity 本地调试入口，请保持 App 开启并启用远程调试', { cause: error });
    throw error;
  }
  const [port, path] = source.trim().split(/\r?\n/);
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535 || !/^\/devtools\/browser\/[\w-]+$/.test(path)) {
    throw new Error('Antigravity 本地调试入口无效');
  }
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { handshakeTimeout: 3000, maxPayload: 1024 * 1024 });
  let sequence = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void; timer: ReturnType<typeof setTimeout> }>();
  const fail = (error: unknown) => {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); }
    pending.clear();
  };
  socket.on('error', fail);
  socket.on('close', () => fail(new Error('Antigravity 窗口连接已关闭')));
  socket.on('message', raw => {
    let message;
    try { message = JSON.parse(raw.toString()); }
    catch { fail(new Error('Antigravity 调试响应无效')); socket.terminate(); return; }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id); clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  return {
    call<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('读取 Antigravity 本地用量超时')); }, 15_000);
        pending.set(id, { resolve: value => resolve(value as T), reject, timer });
        socket.send(JSON.stringify({ id, method, params, sessionId }), error => {
          if (error) { clearTimeout(timer); pending.delete(id); reject(error); }
        });
      });
    },
    close() { socket.close(); },
  };
}

/** Electron's userData directory of the Antigravity App, where it writes DevToolsActivePort. */
export function antigravityUserData(platform = process.platform, env = process.env, home = homedir()) {
  if (env.AGY_USER_DATA_DIR) return env.AGY_USER_DATA_DIR;
  if (platform === 'darwin') return join(home, 'Library/Application Support/Antigravity');
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Antigravity');
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Antigravity');
}

export async function localUsage(base: string, refresh = false, userData = antigravityUserData()) {
  const profile = relative(homedir(), resolve(base)).split(/[\\/]/);
  const client = await connect(join(userData, 'DevToolsActivePort'));
  try {
    const { targetInfos } = await client.call<{ targetInfos: { type: string; url: string; targetId: string }[] }>('Target.getTargets');
    for (const target of targetInfos) {
      // Exclude external pages and SSH windows before any cache read or action.
      if (target.type !== 'page' || !/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/|$)/.test(target.url)) continue;
      const { sessionId } = await client.call<{ sessionId: string }>('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      try {
        const result = await client.call<{ exceptionDetails?: { exception?: { description?: string } }; result?: { value?: Awaited<ReturnType<typeof rendererUsage>> } }>('Runtime.evaluate', {
          expression: rendererUsageExpression(profile, refresh),
          returnByValue: true, awaitPromise: true,
        }, sessionId);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || '读取本地用量失败');
        if (result.result?.value) return result.result.value;
      } finally { await client.call('Target.detachFromTarget', { sessionId }); }
    }
    throw new Error('没有找到当前数据目录的 Antigravity 本机窗口');
  } finally { client.close(); }
}
