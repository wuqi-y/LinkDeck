import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { errorCode, errorMessage } from '../../shared/errors.ts';
import type { CodexSharedMode } from '../../shared/desktop.ts';
import { desktopServerPids, parseProcessTable } from './discovery.ts';
import { inspectAppBridge } from './app-discovery.ts';
import { codexHome } from './store.ts';

const execute = promisify(execFile);
const POLL_ATTEMPTS = 30, POLL_INTERVAL_MS = 1000;
const QUIT_SCRIPT = 'on run argv\n  tell application (item 1 of argv) to quit\nend run';
type Run = (file: string, args: string[], timeout?: number) => Promise<{ stdout: string }>;
interface RestartOptions {
  platform: string;
  locate: (table: string) => Promise<string>;
  probe: () => Promise<{ pid: number; port: number }>;
  run: Run;
  pause: (ms: number) => Promise<unknown>;
}
const appPids = (table: string, application: string) => [...parseProcessTable(table)]
  .filter(([, p]) => p.command === join(application, 'Contents/MacOS/ChatGPT')).map(([pid]) => pid);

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

// Keep the IPC contract stable; the button now enables App messaging instead
// of moving the App onto an externally initialized shared daemon.
export function createSharedModeController(overrides: Partial<RestartOptions> = {}) {
  const options: RestartOptions = {
    platform: process.platform, locate: locateChatGpt, probe: inspectAppBridge, pause,
    run: (file, args, timeout = 3000) => execute(file, args, { timeout, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }),
    ...overrides,
  };
  const processes = async () => (await options.run('/bin/ps', ['-axo', 'pid=,ppid=,comm='])).stdout;
  let busy = false;
  const assertPlatform = () => { if (options.platform !== 'darwin') throw new Error('App 直连目前仅支持 macOS ChatGPT.app'); };
  async function inspect(table: string, application: string): Promise<CodexSharedMode> {
    const pids = appPids(table, application);
    if (!pids.length) return { status: 'stopped', detail: 'ChatGPT 未运行；可点击启用 App 直连。' };
    try {
      const bridge = await options.probe();
      if (!pids.includes(bridge.pid)) throw new Error('调试入口属于另一个 App 进程');
      return { status: 'enabled', detail: 'App 本机入口已验证；保存并重连后检查消息桥、Codex Home 与后台进程。' };
    } catch (error) {
      if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'APP_DEBUG_OFFLINE') throw error;
      return { status: 'disabled', detail: 'App 直连尚未启用；首次启用需要重启 App。' };
    }
  }
  async function read() { assertPlatform(); const table = await processes(); return inspect(table, await options.locate(table)); }
  async function connect(): Promise<CodexSharedMode> {
    let application: string, previous: number[], previousServers: number[];
    try {
      assertPlatform();
      const table = await processes(); application = await options.locate(table);
      previous = appPids(table, application); previousServers = desktopServerPids(table, previous);
      const state = await inspect(table, application);
      if (state.status === 'enabled') return state;
    } catch (error) { throw new Error('重启前检查失败，ChatGPT 未被关闭：' + errorMessage(error), { cause: error }); }
    try {
      if (previous.length) await options.run('/usr/bin/osascript', ['-e', QUIT_SCRIPT, application], 30_000);
      for (let attempt = 0; ; attempt++) {
        const table = await processes(), running = parseProcessTable(table);
        if (!appPids(table, application).length && !previousServers.some(pid => running.has(pid))) break;
        if (attempt >= POLL_ATTEMPTS - 1) throw new Error('等待 ChatGPT 退出超时，请处理本机退出提示后重试');
        await options.pause(POLL_INTERVAL_MS);
      }
    } catch (error) { throw new Error('ChatGPT 未完成退出，未重新启动：' + errorMessage(error), { cause: error }); }
    try {
      // Per-launch flags only: the App owns initialization and its private CLI.
      // Port 0 chooses an unused loopback port; discovery validates its owner.
      await options.run('/usr/bin/open', ['-a', application,
        '--env', 'CODEX_APP_SERVER_FORCE_CLI=1', '--env', 'CODEX_APP_SERVER_WS_URL=',
        '--env', 'CODEX_APP_SERVER_USE_LOCAL_DAEMON=0', '--env', 'CODEX_CLI_PATH=', '--env', `CODEX_HOME=${resolve(codexHome)}`,
        '--args', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'], 10_000);
    } catch (error) { throw new Error('ChatGPT 重新启动失败，请手动打开 App：' + errorMessage(error), { cause: error }); }
    try {
      let confirmedPid: number | undefined;
      for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
        const table = await processes(), pids = appPids(table, application);
        if (pids.some(pid => previous.includes(pid))) throw new Error('ChatGPT 仍为重启前的进程');
        const state = await inspect(table, application);
        if (state.status === 'enabled' && pids.length === 1) {
          if (confirmedPid === pids[0]) return { ...state, detail: `ChatGPT ${previous.length ? '已重启' : '已启动'}。${state.detail}` };
          confirmedPid = pids[0];
        } else confirmedPid = undefined;
        if (attempt < POLL_ATTEMPTS - 1) await options.pause(POLL_INTERVAL_MS);
      }
      throw new Error('未发现 App 的本机调试入口；此 App 版本可能不支持启动参数');
    } catch (error) { throw new Error('ChatGPT 重启后的直连未验证：' + errorMessage(error), { cause: error }); }
  }
  return {
    get busy() { return busy; },
    async read() {
      const switching: CodexSharedMode = { status: 'unknown', detail: 'ChatGPT 正在重启并启用 App 直连，请稍后刷新。' };
      if (busy) return switching;
      const state = await read(); return busy ? switching : state;
    },
    async connect() {
      if (busy) throw new Error('ChatGPT 正在重启，请等待当前操作完成');
      busy = true;
      try { return await connect(); } finally { busy = false; }
    },
  };
}
