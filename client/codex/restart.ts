import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { errorCode, errorMessage } from '../../shared/errors.ts';
import type { CodexSharedMode } from '../../shared/desktop.ts';
import { codexServerPid, desktopServerPids, parseProcessTable, verifyCodexHome } from './discovery.ts';
import { AppServerRpc } from './rpc.ts';
import { codexSocketPath, MAX_RPC_BYTES } from './socket.ts';
import { codexHome } from './store.ts';

const execute = promisify(execFile);
const POLL_ATTEMPTS = 30, POLL_INTERVAL_MS = 1000;
const QUIT_SCRIPT = 'on run argv\n  tell application (item 1 of argv) to quit\nend run';
type Run = (file: string, args: string[], timeout?: number) => Promise<{ stdout: string }>;
interface Service { pid: number; socketPath: string }
interface RestartOptions {
  platform: string;
  locate: (table: string) => Promise<string>;
  probe: () => Promise<Service>;
  run: Run;
  pause: (ms: number) => Promise<unknown>;
}
const appPids = (table: string, application: string) => [...parseProcessTable(table)]
  .filter(([, p]) => p.command === join(application, 'Contents/MacOS/ChatGPT')).map(([pid]) => pid);

export function desktopSharedSocketUrl(socketPath: string) {
  if (!isAbsolute(socketPath) || /[:\0\r\n]/.test(socketPath)) throw new Error('共享 socket 路径不能转换为桌面连接地址');
  // The desktop routes non-loopback hostnames through SOCKS. Keep localhost
  // explicit even though ws+unix uses only the private filesystem socket.
  const url = new URL(`ws+unix://localhost${socketPath}:/rpc`);
  if (url.hostname !== 'localhost' || url.pathname !== `${socketPath}:/rpc` || url.search || url.hash) {
    throw new Error('共享 socket 路径不能转换为桌面连接地址');
  }
  return url.href;
}

function appClientPids(table: string, application: string, mainPids: number[]) {
  const processes = parseProcessTable(table), clients = new Set(mainPids);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [pid, p] of processes) {
      // The current desktop opens its transport in an Electron utility process.
      // Only include bundled helpers descended from this App, never CLI tools.
      if (!clients.has(pid) && clients.has(p.parent) && p.command.startsWith(join(application, 'Contents/Frameworks') + '/')) {
        clients.add(pid); changed = true;
      }
    }
  }
  return [...clients];
}

async function locateChatGpt(table: string) {
  const candidates = ['/Applications/ChatGPT.app', join(homedir(), 'Applications/ChatGPT.app')];
  const running = candidates.filter(path => appPids(table, path).length);
  if (running.length > 1) throw new Error('发现多个 ChatGPT 安装正在运行，请先关闭多余实例');
  for (const application of running.length ? running : candidates) {
    try { await access(join(application, 'Contents/MacOS/ChatGPT'), constants.X_OK); return application; }
    catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  }
  throw new Error('未找到 /Applications 或 ~/Applications 中的 ChatGPT.app');
}

async function inspectService(): Promise<Service> {
  const socketPath = await codexSocketPath(join(codexHome, 'app-server-control/app-server-control.sock')).catch(error => {
    if (errorCode(error) === 'ENOENT') throw new Error('未找到本机 Codex 共享服务；请先通过官方 CLI 启动 daemon，再开启共享模式', { cause: error });
    throw error;
  });
  // Preflight must allow the old desktop's independent runtime, but never bypass
  // socket ownership or Codex Home validation. It sends no model/session writes.
  const rpc = new AppServerRpc('unix://', {
    notification() {}, disconnected() {}, request() { rpc.close(); },
  }, 5000, () => new WebSocket(desktopSharedSocketUrl(socketPath), {
    handshakeTimeout: 5000, maxPayload: MAX_RPC_BYTES, followRedirects: false, perMessageDeflate: false,
  }));
  try {
    await verifyCodexHome(await rpc.connect());
    return { socketPath, pid: codexServerPid(await rpc.request('server/diagnostics', {})) };
  } finally { rpc.close(); }
}

function hasSharedConnection(output: string, desktops: number[], service: Service) {
  const records: { pid: number; type: string; device: string; name: string }[] = [];
  let pid = 0, record: typeof records[number] | undefined;
  for (const line of output.split('\n')) {
    if (line.startsWith('p') || line.startsWith('f')) {
      if (record) records.push(record);
      record = undefined;
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else record = { pid, type: '', device: '', name: '' };
    } else if (record) {
      if (line.startsWith('t')) record.type = line.slice(1);
      if (line.startsWith('d')) record.device = line.slice(1);
      if (line.startsWith('n')) record.name = line.slice(1);
    }
  }
  if (record) records.push(record);
  // On macOS, a client's Unix peer address identifies the daemon's accepted
  // socket. Seeing only a listener or no private CLI is not positive evidence.
  const peers = new Set(records.filter(r => r.pid === service.pid && r.type === 'unix'
    && r.name === service.socketPath && /^0x[\da-f]+$/i.test(r.device)).map(r => '->' + r.device));
  return records.some(r => desktops.includes(r.pid) && r.type === 'unix' && peers.has(r.name));
}

export function createSharedModeController(overrides: Partial<RestartOptions> = {}) {
  const options: RestartOptions = {
    platform: process.platform, locate: locateChatGpt, probe: inspectService, pause,
    run: (file, args, timeout = 3000) => execute(file, args, { timeout, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }),
    ...overrides,
  };
  const processes = async () => (await options.run('/bin/ps', ['-axo', 'pid=,ppid=,comm='])).stdout;
  let busy = false;

  // Reading and post-restart verification use the same evidence. A missing
  // socket is unknown; only an App-owned private runtime establishes "off".
  async function inspect(table: string, application: string, service?: Service): Promise<CodexSharedMode> {
    const desktops = appPids(table, application);
    if (!desktops.length) return { status: 'stopped', detail: 'ChatGPT 未运行；开启共享模式会启动 App。' };
    if (desktopServerPids(table, desktops).some(pid => pid !== service?.pid)) {
      return { status: 'disabled', detail: '共享模式已关闭，ChatGPT 正在使用独立进程。' };
    }
    if (desktopServerPids(table).some(pid => pid !== service?.pid)) {
      return { status: 'unknown', detail: '其他桌面 App 仍在使用独立进程，请关闭多余实例后刷新。' };
    }
    if (service) {
      const clients = appClientPids(table, application, desktops);
      const sockets = (await options.run('/usr/sbin/lsof', ['-nP', '-a', '-U', '-p', [...clients, service.pid].join(','), '-F', 'pftdn'])).stdout;
      if (hasSharedConnection(sockets, clients, service)) return { status: 'enabled', detail: '共享模式已开启，已验证 ChatGPT 连接本机共享服务。' };
    }
    return { status: 'unknown', detail: '未发现 ChatGPT 与共享服务的实际共享连接，也未确认独立进程；请稍后刷新。' };
  }

  async function read(): Promise<CodexSharedMode> {
    if (options.platform !== 'darwin') throw new Error('共享模式目前仅支持 macOS ChatGPT.app');
    const table = await processes(), application = await options.locate(table);
    const state = await inspect(table, application);
    if (state.status !== 'unknown') return state;
    const service = await options.probe();
    // The App may have restarted during the RPC handshake; refresh its PIDs.
    return inspect(await processes(), application, service);
  }

  async function restart(enabled: boolean): Promise<CodexSharedMode> {
    let application: string, service: Service | undefined, websocketUrl = '', previous: number[], previousServers: number[];
    try {
      if (options.platform !== 'darwin') throw new Error('共享模式目前仅支持 macOS ChatGPT.app');
      const table = await processes();
      application = await options.locate(table); previous = appPids(table, application);
      if (enabled) {
        service = await options.probe();
        websocketUrl = desktopSharedSocketUrl(service.socketPath);
      }
      previousServers = desktopServerPids(table, previous).filter(pid => pid !== service?.pid);
    } catch (error) { throw new Error('重启前检查失败，ChatGPT 未被关闭：' + errorMessage(error), { cause: error }); }

    try {
      if (previous.length) await options.run('/usr/bin/osascript', ['-e', QUIT_SCRIPT, application], 30_000);
      for (let attempt = 0; ; attempt++) {
        const table = await processes(), running = parseProcessTable(table);
        // A private writer may briefly outlive the window process. Capture its
        // original PID before quitting so reparenting cannot hide it from us.
        if (!appPids(table, application).length && !previousServers.some(pid => running.has(pid))) break;
        if (attempt >= POLL_ATTEMPTS - 1) throw new Error('等待 ChatGPT 退出超时，请处理本机退出提示后重试');
        await options.pause(POLL_INTERVAL_MS);
      }
    } catch (error) { throw new Error('ChatGPT 未完成退出，未重新启动：' + errorMessage(error), { cause: error }); }

    try {
      // LaunchServices applies these only to the new process. Do not change
      // login-wide environment, force-kill the app, or patch its installation.
      await options.run('/usr/bin/open', ['-a', application,
        // An explicit URL is chosen before the desktop's per-launch config
        // overrides, which otherwise disable USE_LOCAL_DAEMON in this version.
        '--env', `CODEX_APP_SERVER_WS_URL=${websocketUrl}`, '--env', 'CODEX_APP_SERVER_FORCE_CLI=0',
        // Disabling must also clear the legacy sharing flag, without forcing
        // the CLI for unrelated hosted/cloud routes or stopping the daemon.
        ...(!enabled ? ['--env', 'CODEX_APP_SERVER_USE_LOCAL_DAEMON=0'] : []),
        '--env', 'CODEX_CLI_PATH=', '--env', `CODEX_HOME=${resolve(codexHome)}`], 10_000);
    } catch (error) { throw new Error('ChatGPT 重新启动失败，请手动打开 App：' + errorMessage(error), { cause: error }); }

    try {
      let confirmed = false;
      for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
        const table = await processes(), desktops = appPids(table, application);
        if (desktops.some(pid => previous.includes(pid))) throw new Error('ChatGPT 仍为重启前的进程');
        const state = await inspect(table, application, service);
        if (enabled && state.status === 'disabled') throw new Error(state.detail);
        if (state.status === (enabled ? 'enabled' : 'disabled')) {
          // Require two observations so a newly opened window alone cannot pass.
          if (confirmed) {
            if (service) {
              const current = await options.probe();
              if (current.pid !== service.pid || current.socketPath !== service.socketPath) throw new Error('验证期间共享服务发生变化，请重试');
            }
            return { ...state, detail: `ChatGPT ${previous.length ? '已重启' : '已启动'}。${state.detail}请确认项目及远程操作权限后保存并重连。` };
          }
          confirmed = true;
        } else confirmed = false;
        if (attempt < POLL_ATTEMPTS - 1) await options.pause(POLL_INTERVAL_MS);
      }
      throw new Error(enabled ? '未发现 ChatGPT 与共享服务的实际共享连接，请检查 App 版本及 CLI 启动配置' : '未确认 ChatGPT 使用独立进程，共享模式关闭未验证，请刷新状态后重试');
    } catch (error) { throw new Error('ChatGPT 重启后的共享模式未验证：' + errorMessage(error), { cause: error }); }
  }

  return {
    get busy() { return busy; },
    async read() {
      const switching: CodexSharedMode = { status: 'unknown', detail: 'ChatGPT 正在重启并切换共享模式，请稍后刷新。' };
      if (busy) return switching;
      const state = await read();
      return busy ? switching : state;
    },
    async set(enabled: unknown) {
      if (typeof enabled !== 'boolean') throw new Error('共享模式开关必须是布尔值');
      if (busy) throw new Error('ChatGPT 正在重启，请等待当前操作完成');
      busy = true;
      try { return await restart(enabled); } finally { busy = false; }
    },
  };
}
