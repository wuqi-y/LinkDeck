import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { object } from '../../shared/agents.ts';
import { desktopServerPids, parseProcessTable } from './discovery.ts';
import { MAX_RPC_BYTES } from './socket.ts';
import type { AppRenderer } from './app-rpc.ts';
import { errorCode } from '../../shared/errors.ts';

const execute = promisify(execFile);
const run = (file: string, args: string[]) => execute(file, args, { timeout: 3000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' });
export const appDebugFile = join(homedir(), 'Library/Application Support/Codex/DevToolsActivePort');
export const appExecutable = (command: string) => /\/(?:ChatGPT|Codex)\.app\/Contents\/MacOS\/(?:ChatGPT|Codex)$/.test(command);

export function parseAppDebugPort(source: string) {
  const [port, path, extra] = source.trim().split(/\r?\n/);
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535 || extra || !/^\/devtools\/browser\/[\w-]+$/.test(path)) {
    throw new Error('App 本机调试入口无效');
  }
  return Number(port);
}

/** Parses `lsof -F pufdn` output into one record per open file. */
function listenerRecords(output: string) {
  const records: { pid: number; uid?: number; device?: string; name?: string }[] = [];
  let pid = 0, uid: number | undefined, record: typeof records[number] | undefined;
  for (const line of output.split('\n')) {
    const field = line[0], value = line.slice(1);
    if (field === 'p') { pid = Number(value); uid = undefined; record = undefined; }
    else if (field === 'u') uid = Number(value);
    else if (field === 'f') { record = { pid, uid }; records.push(record); }
    else if (field === 'd' && record) record.device = value;
    else if (field === 'n') {
      // Older fixtures / lsof builds may omit the f field; treat n as its own record.
      if (!record || record.name !== undefined) { record = { pid, uid }; records.push(record); }
      record.name = value;
    }
  }
  return records;
}

/** Electron helpers launched by the App (e.g. Codex Computer Use) can inherit the
 * listening fd. Those copies are the same kernel socket, so accept them only for
 * descendants of the single App listener; any other socket or process is refused. */
export function appDebugOwner(output: string, table: string, port: number, uid: number | undefined) {
  const records = listenerRecords(output);
  const processes = parseProcessTable(table);
  const refuse = () => new Error('调试端口不是当前用户 Codex App 独占的回环监听，已拒绝连接');
  if (!records.length || uid === undefined || records.some(r => r.uid !== uid ||
      ![`127.0.0.1:${port}`, `[::1]:${port}`].includes(r.name || ''))) throw refuse();
  const apps = [...new Set(records.map(r => r.pid))].filter(pid => appExecutable(processes.get(pid)?.command || ''));
  if (apps.length !== 1) throw refuse();
  const app = apps[0];
  const sockets = new Set(records.filter(r => r.pid === app && r.device).map(r => r.device));
  const descendant = (pid: number) => {
    const seen = new Set<number>();
    for (let parent = processes.get(pid)?.parent; parent !== undefined && !seen.has(parent); parent = processes.get(parent)?.parent) {
      if (parent === app) return true;
      seen.add(parent);
    }
    return false;
  };
  if (records.some(r => r.pid !== app && (!r.device || !sockets.has(r.device) || !descendant(r.pid)))) throw refuse();
  return app;
}

export async function inspectAppBridge() {
  const stat = await lstat(appDebugFile);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) || stat.size > 1024) {
    throw new Error('App 调试入口必须属于当前用户且禁止其他用户修改');
  }
  const parent = await lstat(join(appDebugFile, '..'));
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.() || (parent.mode & 0o022)) throw new Error('App 调试目录权限无效');
  const port = parseAppDebugPort(await readFile(appDebugFile, 'utf8'));
  const output = await run('/usr/sbin/lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-F', 'pufdn']).catch(error => {
    // A stale DevToolsActivePort after a normal App restart is a known off state;
    // permission failures and unexpected lsof errors must remain visible.
    if (errorCode(error) === '1' && !error.stdout && !error.stderr) throw Object.assign(new Error('App 调试端口未监听'), { code: 'APP_DEBUG_OFFLINE' });
    throw error;
  });
  const table = (await run('/bin/ps', ['-axo', 'pid=,ppid=,comm='])).stdout;
  return { port, pid: appDebugOwner(output.stdout, table, port, process.getuid?.()) };
}

export async function verifyAppRuntime(pid: number) {
  const bridge = await inspectAppBridge();
  const table = (await run('/bin/ps', ['-axo', 'pid=,ppid=,comm='])).stdout;
  if (!desktopServerPids(table, [bridge.pid]).includes(pid)) throw new Error('App 仍连接外部共享后台，请完全退出后重新启用 App 直连，以免沿用旧后台身份');
}

export async function openAppRenderer(receive: (frame: string) => void, failed: (error: Error) => void, binding: string, {
  inspect = inspectAppBridge, fetcher = fetch,
  makeSocket = (url: URL) => new WebSocket(url, { maxPayload: MAX_RPC_BYTES, handshakeTimeout: 3000, followRedirects: false, perMessageDeflate: false }),
}: { inspect?: typeof inspectAppBridge; fetcher?: typeof fetch; makeSocket?: (url: URL) => WebSocket } = {}): Promise<AppRenderer> {
  const { port } = await inspect();
  const response = await fetcher(`http://127.0.0.1:${port}/json/list`, { redirect: 'error', signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error('无法读取 App 调试窗口');
  const targets: unknown = await response.json();
  if (!Array.isArray(targets)) throw new Error('App 调试窗口列表无效');
  const pages = targets.map(object).filter(t => t.type === 'page' && typeof t.url === 'string' && t.url.startsWith('app://-/') && !new URL(t.url).searchParams.has('window'));
  if (pages.length !== 1) throw new Error('请仅保留一个 Codex App 主窗口，再保存并重连');
  const url = new URL(String(pages[0].webSocketDebuggerUrl));
  if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || Number(url.port) !== port || url.username || url.password || url.search || url.hash || !/^\/devtools\/page\/[\w-]+$/.test(url.pathname)) throw new Error('App 窗口调试地址无效');
  const socket = makeSocket(url);
  const pending = new Map<number, { resolve(value: Record<string, unknown>): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  let sequence = 0, failure: Error | undefined, closed = false;
  const close = (error: Error) => {
    if (closed) return;
    closed = true; failure = error;
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear(); socket.terminate(); failed(error);
  };
  const call = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((resolve, reject) => {
    if (failure || closed) { reject(failure || new Error('App 调试连接已关闭')); return; }
    const id = ++sequence;
    const timer = setTimeout(() => close(new Error('App 调用超时，执行结果未知；不会自动重试')), 30_000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }), error => { if (error) close(error); });
  });
  socket.on('error', close);
  socket.on('close', () => close(new Error('App 窗口已断开，执行结果未知；不会自动重试')));
  socket.on('message', (raw, binary) => {
    try {
      if (binary) throw new Error('App 调试响应格式无效');
      const message = object(JSON.parse(raw.toString()));
      if (typeof message.method === 'string') {
        const params = object(message.params ?? {});
        if (message.method === 'Runtime.bindingCalled' && params.name === binding && typeof params.payload === 'string') receive(params.payload);
        if (['Inspector.detached', 'Runtime.executionContextsCleared'].includes(message.method)) close(new Error('App 窗口已重新加载，执行结果未知；请保存并重连'));
        return;
      }
      const request = pending.get(Number(message.id));
      if (!request) throw new Error('App 调试响应 ID 不匹配');
      pending.delete(Number(message.id)); clearTimeout(request.timer);
      if (message.error) request.reject(new Error(String(object(message.error).message)));
      else request.resolve(object(message.result));
    } catch (error) { close(error as Error); }
  });
  try {
    await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); socket.once('close', () => reject(failure || new Error('App 调试连接关闭'))); });
    await call('Runtime.enable');
    await call('Runtime.addBinding', { name: binding });
    return {
      async evaluate(expression) {
        const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) {
          const details = object(result.exceptionDetails);
          throw new Error(String(details.exception ? object(details.exception).description : details.text));
        }
        return object(result.result).value;
      },
      close: () => close(new Error('App 消息桥已关闭')),
    };
  } catch (error) { close(error as Error); throw error; }
}
