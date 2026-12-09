import { lstat, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import WebSocket from 'ws';
import { object } from '../../shared/agents.ts';
import { appExecutable, desktopServerPids, parseProcessTable, processTable, runCommand, windowsTool, type Run } from './discovery.ts';
import { MAX_RPC_BYTES } from './socket.ts';
import type { AppRenderer } from './app-rpc.ts';
import { attachManagerFunction } from './app-renderer.ts';
import { errorCode } from '../../shared/errors.ts';

export { appExecutable };
export const appDebugFile = join(homedir(), 'Library/Application Support/Codex/DevToolsActivePort');
const DEBUG_FILE = 'DevToolsActivePort';
const offline = (message: string, code = 'APP_DEBUG_OFFLINE') => Object.assign(new Error(message), { code });

/** Where the App may keep DevToolsActivePort. Windows installers differ: a classic
 * install uses %APPDATA%, a Microsoft Store (MSIX) install redirects it into its package. */
export async function appDebugCandidates(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env, list = (dir: string) => readdir(dir)) {
  if (platform !== 'win32') return [appDebugFile];
  if (env.CODEX_APP_DATA_DIR) return [win32.join(env.CODEX_APP_DATA_DIR, DEBUG_FILE)];
  const names = ['Codex', 'ChatGPT'], candidates: string[] = [];
  function addRoaming(dir: string) {
    for (const name of names) candidates.push(win32.join(dir, name, DEBUG_FILE));
    // Recent Windows builds write the port into the Chromium profile. The
    // Store execution alias can select the chatgpt-desktop profile name.
    for (const profile of ['Codex', 'chatgpt-desktop']) {
      candidates.push(win32.join(dir, 'Codex', 'web', profile, DEBUG_FILE));
    }
  }
  if (env.APPDATA) addRoaming(env.APPDATA);
  if (env.LOCALAPPDATA) {
    const packages = win32.join(env.LOCALAPPDATA, 'Packages');
    const entries = await list(packages).catch(error => { if (['ENOENT', 'ENOTDIR'].includes(errorCode(error) || '')) return []; throw error; });
    for (const entry of entries.filter(entry => /openai|codex|chatgpt/i.test(entry)).sort()) {
      addRoaming(win32.join(packages, entry, 'LocalCache', 'Roaming'));
    }
  }
  return candidates;
}

/** The newest existing candidate: a stale file from another install must not win. */
export async function locateAppDebugFile(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env, stat = lstat) {
  let newest: { file: string; time: number } | undefined;
  for (const file of await appDebugCandidates(platform, env)) {
    const info = await stat(file).catch(error => { if (['ENOENT', 'ENOTDIR'].includes(errorCode(error) || '')) return null; throw error; });
    if (info && (!newest || info.mtimeMs > newest.time)) newest = { file, time: info.mtimeMs };
  }
  if (!newest) throw offline('未找到 App 调试入口', 'ENOENT');
  return newest.file;
}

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

/** `netstat -ano` rows for TCP listeners on the port. The state column is localized, so
 * a listener is recognised by its unconnected foreign address (port 0) instead. */
export function netstatListeners(output: string, port: number) {
  const listeners: { local: string; pid: number }[] = [];
  for (const line of output.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields[0]?.toUpperCase() !== 'TCP' || fields.length < 4) continue;
    const [, local, foreign] = fields, pid = Number(fields[fields.length - 1]);
    if (!local.endsWith(`:${port}`) || !/:0$/.test(foreign) || !Number.isSafeInteger(pid)) continue;
    listeners.push({ local, pid });
  }
  return listeners;
}

/** Windows shows one owner per socket, so exactly one App process may listen, only on
 * loopback. Processes of other users have no visible path and never match the App. */
export function windowsAppDebugOwner(output: string, table: string, port: number) {
  const listeners = netstatListeners(output, port);
  if (!listeners.length) throw offline('App 调试端口未监听');
  const processes = parseProcessTable(table);
  const pids = [...new Set(listeners.map(l => l.pid))];
  if (listeners.some(l => ![`127.0.0.1:${port}`, `[::1]:${port}`].includes(l.local)) || pids.length !== 1 || !appExecutable(processes.get(pids[0])?.command || '')) {
    throw new Error('调试端口不是当前用户 Codex App 独占的回环监听，已拒绝连接');
  }
  return pids[0];
}

export async function inspectAppBridge({ platform = process.platform, env = process.env, run = runCommand }: { platform?: string; env?: NodeJS.ProcessEnv; run?: Run } = {}) {
  const windows = platform === 'win32';
  const file = await locateAppDebugFile(platform, env);
  const stat = await lstat(file);
  // Windows has no POSIX owner or mode bits; the file lives in the user's own profile.
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 || (!windows && (stat.uid !== process.getuid?.() || (stat.mode & 0o022)))) {
    throw new Error('App 调试入口必须属于当前用户且禁止其他用户修改');
  }
  const parent = await lstat(join(file, '..'));
  if (!parent.isDirectory() || parent.isSymbolicLink() || (!windows && (parent.uid !== process.getuid?.() || (parent.mode & 0o022)))) throw new Error('App 调试目录权限无效');
  const port = parseAppDebugPort(await readFile(file, 'utf8'));
  if (windows) {
    const output = await run(windowsTool('netstat.exe'), ['-ano'], 10_000);
    return { port, pid: windowsAppDebugOwner(output.stdout, await processTable(run, platform), port) };
  }
  const output = await run('/usr/sbin/lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-F', 'pufdn']).catch(error => {
    // A stale DevToolsActivePort after a normal App restart is a known off state;
    // permission failures and unexpected lsof errors must remain visible.
    if (errorCode(error) === '1' && !error.stdout && !error.stderr) throw offline('App 调试端口未监听');
    throw error;
  });
  const table = await processTable(run, platform);
  return { port, pid: appDebugOwner(output.stdout, table, port, process.getuid?.()) };
}

export async function verifyAppRuntime(pid: number) {
  const bridge = await inspectAppBridge();
  const table = await processTable();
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
      async attachManager(key) {
        // Refresh the renderer lease before Runtime.queryObjects walks the V8 heap.
        await call('Runtime.evaluate', { expression: `window[${JSON.stringify(key)}]?.heartbeat?.()`, returnByValue: true });
        const proto = await call('Runtime.evaluate', { expression: 'Map.prototype', returnByValue: false });
        const protoId = typeof object(proto.result).objectId === 'string' ? String(object(proto.result).objectId) : '';
        if (!protoId) return false;
        let objectsId = '';
        try {
          const queried = await call('Runtime.queryObjects', { prototypeObjectId: protoId });
          objectsId = typeof object(queried.objects).objectId === 'string' ? String(object(queried.objects).objectId) : '';
          if (!objectsId) return false;
          const attached = await call('Runtime.callFunctionOn', {
            objectId: objectsId,
            arguments: [{ value: key }],
            returnByValue: true,
            awaitPromise: true,
            functionDeclaration: attachManagerFunction,
          });
          if (attached.exceptionDetails) {
            const details = object(attached.exceptionDetails);
            throw new Error(String(details.exception ? object(details.exception).description : details.text));
          }
          return object(attached.result).value === true;
        } finally {
          if (objectsId) void call('Runtime.releaseObject', { objectId: objectsId }).catch(() => {});
          void call('Runtime.releaseObject', { objectId: protoId }).catch(() => {});
        }
      },
      close: () => close(new Error('App 消息桥已关闭')),
    };
  } catch (error) { close(error as Error); throw error; }
}
