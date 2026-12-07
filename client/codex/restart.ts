import { spawn as spawnProcess, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { errorCode, errorMessage } from '../../shared/errors.ts';
import type { CodexSharedMode } from '../../shared/desktop.ts';
import { appExecutable, desktopServerPids, parseProcessTable, processTable, runCommand, windowsTool, type Run } from './discovery.ts';
import { inspectAppBridge } from './app-discovery.ts';
import { codexHome } from './store.ts';

const POLL_ATTEMPTS = 30, POLL_INTERVAL_MS = 1000;
const QUIT_SCRIPT = 'on run argv\n  tell application (item 1 of argv) to quit\nend run';
// Port 0 chooses an unused loopback port; discovery validates its owner.
export const APP_DEBUG_ARGS = ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'];
type Spawn = (file: string, args: string[], options: SpawnOptions) => ChildProcess;
interface RestartOptions {
  platform: string;
  locate: (table: string) => Promise<string>;
  probe: () => Promise<{ pid: number; port: number }>;
  run: Run;
  pause: (ms: number) => Promise<unknown>;
  /** Starts the App on Windows, where there is no `open`. */
  spawn: Spawn;
  env: NodeJS.ProcessEnv;
}

/** Per-launch flags only: the App owns initialization and its private CLI. */
const launchValues = (home = resolve(codexHome)) => ({
  CODEX_APP_SERVER_FORCE_CLI: '1', CODEX_APP_SERVER_WS_URL: '', CODEX_APP_SERVER_USE_LOCAL_DAEMON: '0', CODEX_CLI_PATH: '', CODEX_HOME: home,
});

/** The App's environment on Windows: this Client's Electron, Node and token variables
 * must not leak into another Electron App. Windows names are case-insensitive. */
export function appLaunchEnv(source: NodeJS.ProcessEnv, home = resolve(codexHome)) {
  const values = launchValues(home), env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    const name = key.toUpperCase();
    if (/^(?:ELECTRON_|REMOTE_SSH_)/.test(name) || ['NODE_OPTIONS', 'CLIENT_TOKEN', 'WEB_TOKEN'].includes(name) || name in values) continue;
    env[key] = value;
  }
  return { ...env, ...values };
}

const fileName = (command: string) => (command.split(/[\\/]/).pop() || '').toLowerCase();
const macPids = (table: string, application: string) => [...parseProcessTable(table)]
  .filter(([, p]) => p.command === join(application, 'Contents/MacOS/ChatGPT')).map(([pid]) => pid);
/** Top-level App processes on Windows. Electron helpers run the same executable as
 * children of the App; a Squirrel stub may start a versioned copy, so match by name. */
export function windowsAppPids(table: string, application: string) {
  const processes = parseProcessTable(table), name = fileName(application);
  const same = (command = '') => appExecutable(command) && fileName(command) === name;
  return [...processes].filter(([, p]) => same(p.command) && !same(processes.get(p.parent)?.command)).map(([pid]) => pid);
}
const storeApp = (application: string) => /[\\/]WindowsApps[\\/]/i.test(application);
const windowsName = (application: string) => win32.basename(application).replace(/\.exe$/i, '') || 'App';
const manualSteps = (application: string) => `请设置环境变量 CODEX_APP_PATH 指向官网安装版的 Codex.exe 或 ChatGPT.exe 后重试；或先从托盘菜单完全退出 App，再在 PowerShell 中运行 & "${application}" ${APP_DEBUG_ARGS.join(' ')}`;

async function locateChatGpt(table: string) {
  const candidates = ['/Applications/ChatGPT.app', join(homedir(), 'Applications/ChatGPT.app')];
  const running = candidates.filter(path => macPids(table, path).length);
  if (running.length > 1) throw new Error('发现多个 ChatGPT 安装正在运行，请先关闭多余实例');
  for (const application of running.length ? running : candidates) {
    try { await access(join(application, 'Contents/MacOS/ChatGPT'), constants.X_OK); return application; }
    catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  }
  throw new Error('未找到 /Applications 或 ~/Applications 中的 ChatGPT.app');
}

/** The Windows App: CODEX_APP_PATH, else the running App, else a per-user install. */
export async function locateWindowsApp(table: string, env: NodeJS.ProcessEnv = process.env, exists = (file: string) => access(file, constants.F_OK)) {
  const present = async (file: string) => {
    try { await exists(file); return true; } catch (error) { if (errorCode(error) === 'ENOENT') return false; throw error; }
  };
  const configured = env.CODEX_APP_PATH;
  if (configured) {
    if (!win32.isAbsolute(configured) || !/\.exe$/i.test(configured)) throw new Error('CODEX_APP_PATH 必须是 Codex.exe 或 ChatGPT.exe 的绝对路径');
    if (!await present(configured)) throw new Error(`CODEX_APP_PATH 指向的文件不存在：${configured}`);
    return configured;
  }
  const running = new Map<string, string>();
  for (const { command } of parseProcessTable(table).values()) if (win32.isAbsolute(command) && appExecutable(command)) running.set(command.toLowerCase(), command);
  // Prefer the dedicated Codex App when ChatGPT runs next to it.
  const apps = [...running.values()], codex = apps.filter(command => fileName(command) === 'codex.exe');
  const choice = codex.length ? codex : apps;
  if (choice.length > 1) throw new Error('发现多个 Codex App 安装正在运行，请先关闭多余实例，或设置 CODEX_APP_PATH');
  if (choice.length) return choice[0];
  const local = env.LOCALAPPDATA;
  const candidates = local ? [['Programs', 'Codex', 'Codex.exe'], ['Programs', 'ChatGPT', 'ChatGPT.exe'], ['Codex', 'Codex.exe'], ['ChatGPT', 'ChatGPT.exe']].map(parts => win32.join(local, ...parts)) : [];
  for (const file of candidates) if (await present(file)) return file;
  throw new Error('未找到 Codex App。请先打开 Codex App 后重试，或设置环境变量 CODEX_APP_PATH 指向 Codex.exe');
}
// Keep the IPC contract stable; the button now enables App messaging instead
// of moving the App onto an externally initialized shared daemon.
export function createSharedModeController(overrides: Partial<RestartOptions> = {}) {
  const options: RestartOptions = {
    platform: process.platform, probe: () => inspectAppBridge(), pause, run: runCommand, spawn: spawnProcess, env: process.env,
    locate: table => options.platform === 'win32' ? locateWindowsApp(table, options.env) : locateChatGpt(table),
    ...overrides,
  };
  const windows = options.platform === 'win32';
  const processes = () => processTable(options.run, options.platform);
  const appPids = windows ? windowsAppPids : macPids;
  const label = (application?: string) => windows ? application ? windowsName(application) : 'App' : 'ChatGPT';
  let busy = false;
  const assertPlatform = () => { if (options.platform !== 'darwin' && !windows) throw new Error('App 直连目前仅支持 macOS 与 Windows'); };
  async function inspect(table: string, application: string): Promise<CodexSharedMode> {
    const pids = appPids(table, application);
    if (!pids.length) return { status: 'stopped', detail: `${label(application)} 未运行；可点击启用 App 直连。` };
    try {
      const bridge = await options.probe();
      if (!pids.includes(bridge.pid)) throw new Error('调试入口属于另一个 App 进程');
      return { status: 'enabled', detail: 'App 本机入口已验证；保存并重连后检查消息桥、Codex Home 与后台进程。' };
    } catch (error) {
      if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'APP_DEBUG_OFFLINE') throw error;
      if (windows && storeApp(application)) return { status: 'disabled', detail: `App 直连尚未启用；Microsoft Store 版 App 无法自动带参数重启。${manualSteps(application)}` };
      return { status: 'disabled', detail: 'App 直连尚未启用；首次启用需要重启 App。' };
    }
  }
  async function quit(application: string, pids: number[]) {
    if (!windows) { await options.run('/usr/bin/osascript', ['-e', QUIT_SCRIPT, application], 30_000); return; }
    // Without /F the App is asked to close like a user would; it may refuse or stay in the tray.
    await options.run(windowsTool('taskkill.exe'), pids.flatMap(pid => ['/PID', String(pid)]), 10_000).catch(() => {});
  }
  async function launch(application: string) {
    if (!windows) {
      await options.run('/usr/bin/open', ['-a', application, ...Object.entries(launchValues()).flatMap(([key, value]) => ['--env', `${key}=${value}`]), '--args', ...APP_DEBUG_ARGS], 10_000);
      return;
    }
    await new Promise<void>((done, fail) => {
      const child = options.spawn(application, APP_DEBUG_ARGS, { detached: true, stdio: 'ignore', windowsHide: false, env: appLaunchEnv(options.env) });
      child.once('error', fail);
      child.once('spawn', () => { child.unref(); done(); });
    });
  }
  async function read() { assertPlatform(); const table = await processes(); return inspect(table, await options.locate(table)); }
  async function connect(): Promise<CodexSharedMode> {
    let application: string, previous: number[], previousServers: number[], name = label();
    try {
      assertPlatform();
      const table = await processes(); application = await options.locate(table); name = label(application);
      previous = appPids(table, application); previousServers = desktopServerPids(table, previous);
      const state = await inspect(table, application);
      if (state.status === 'enabled') return state;
      // Checked before quitting: a Store App would be closed and could not be reopened with the flags.
      if (windows && storeApp(application)) throw new Error(`Microsoft Store 版 App 无法由 LinkDeck 带参数启动。${manualSteps(application)}`);
    } catch (error) { throw new Error(`重启前检查失败，${name} 未被关闭：` + errorMessage(error), { cause: error }); }
    try {
      if (previous.length) await quit(application, previous);
      for (let attempt = 0; ; attempt++) {
        const table = await processes(), running = parseProcessTable(table);
        if (!appPids(table, application).length && !previousServers.some(pid => running.has(pid))) break;
        if (attempt >= POLL_ATTEMPTS - 1) {
          throw new Error(windows ? `等待 ${name} 退出超时；关闭窗口可能只是最小化到托盘，请在任务栏托盘图标的菜单中选择退出后重试` : '等待 ChatGPT 退出超时，请处理本机退出提示后重试');
        }
        await options.pause(POLL_INTERVAL_MS);
      }
    } catch (error) { throw new Error(`${name} 未完成退出，未重新启动：` + errorMessage(error), { cause: error }); }
    try {
      await launch(application);
    } catch (error) {
      throw new Error(`${name} 重新启动失败，请手动打开 App：` + errorMessage(error) + (windows ? `。${manualSteps(application)}` : ''), { cause: error });
    }
    try {
      let confirmedPid: number | undefined;
      for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
        const table = await processes(), pids = appPids(table, application);
        if (pids.some(pid => previous.includes(pid))) throw new Error(`${name} 仍为重启前的进程`);
        const state = await inspect(table, application);
        if (state.status === 'enabled' && pids.length === 1) {
          if (confirmedPid === pids[0]) return { ...state, detail: `${name} ${previous.length ? '已重启' : '已启动'}。${state.detail}` };
          confirmedPid = pids[0];
        } else confirmedPid = undefined;
        if (attempt < POLL_ATTEMPTS - 1) await options.pause(POLL_INTERVAL_MS);
      }
      throw new Error('未发现 App 的本机调试入口；此 App 版本可能不支持启动参数');
    } catch (error) { throw new Error(`${name} 重启后的直连未验证：` + errorMessage(error), { cause: error }); }
  }
  return {
    get busy() { return busy; },
    async read() {
      const switching: CodexSharedMode = { status: 'unknown', detail: `${label()} 正在重启并启用 App 直连，请稍后刷新。` };
      if (busy) return switching;
      const state = await read(); return busy ? switching : state;
    },
    async connect() {
      if (busy) throw new Error(`${label()} 正在重启，请等待当前操作完成`);
      busy = true;
      try { return await connect(); } finally { busy = false; }
    },
  };
}
