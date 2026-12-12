import { spawn as spawnProcess, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, posix, resolve, win32 } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { errorCode, errorMessage } from '../../shared/errors.ts';
import type { CodexSharedMode } from '../../shared/desktop.ts';
import { appExecutable, connectedDesktopService, desktopServerPids, inspectSharedService, parseProcessTable, processTable, runCommand, WINDOWS_PROCESS_TIME, windowsAppPackage, windowsPowerShell, windowsTool, type Run } from './discovery.ts';
import { inspectAppBridge } from './app-discovery.ts';
import { codexHome } from './store.ts';
import { prepareWindowsStdio, windowsStdioPeer } from './windows-stdio.ts';
import { prefersSharedBackend } from './app-version.ts';

const POLL_ATTEMPTS = 30, POLL_INTERVAL_MS = 1000, POLL_TIMEOUT_MS = 30_000;
const WINDOWS_CLOSE_GRACE_POLLS = 3;
const WINDOWS_LAUNCH_TIMEOUT_MS = 15_000;
const pollExpired = (attempt: number, since: number) => attempt >= POLL_ATTEMPTS - 1 || performance.now() - since >= POLL_TIMEOUT_MS;
const QUIT_SCRIPT = 'on run argv\n  tell application (item 1 of argv) to quit\nend run';
// Port 0 chooses an unused loopback port; discovery validates its owner.
export const APP_DEBUG_ARGS = ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'];
type Spawn = (file: string, args: string[], options: SpawnOptions) => ChildProcess;
interface RestartOptions {
  platform: string;
  locate: (table: string) => Promise<string>;
  prefersShared: (application: string) => Promise<boolean>;
  probe: () => Promise<{ pid: number; port: number }>;
  run: Run;
  pause: (ms: number) => Promise<unknown>;
  /** Starts the one-shot Windows launcher. */
  spawn: Spawn;
  exists: (file: string) => Promise<void>;
  env: NodeJS.ProcessEnv;
  home: string;
  peer: (pids: number[]) => ReturnType<typeof connectedDesktopService>;
  prepare: (application: string) => ReturnType<typeof inspectSharedService>;
  windowsPrepare: typeof prepareWindowsStdio;
  windowsPeer: typeof windowsStdioPeer;
}

function desktopSocketUrl(path: string) {
  const url = new URL('ws+unix://localhost' + path + ':/rpc');
  if (!posix.isAbsolute(path) || /[:%\0\r\n]/.test(path) || url.pathname !== path + ':/rpc' || url.host !== 'localhost' || url.search || url.hash) {
    throw new Error('桌面不支持此共享 socket 路径');
  }
  return url.href;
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

const macPids = (table: string, application: string) => [...parseProcessTable(table)]
  .filter(([, p]) => p.command === posix.join(application, 'Contents/MacOS/ChatGPT')).map(([pid]) => pid);
const storeApp = (application: string) => /[\\/]WindowsApps[\\/]/i.test(application);
const windowsAppPath = (application: string) => win32.normalize(application).toLowerCase();
// A Squirrel launcher and its versioned executable belong to the same install.
const windowsInstallKey = (application: string) => windowsAppPath(application).replace(/\\app-\d[^\\]*\\(?=[^\\]+$)/, '\\');
const sameWindowsInstall = (command: string, key: string) => appExecutable(command) && windowsInstallKey(command) === key;
const dedicatedWindowsApp = (application: string) => windowsAppPackage(application) === 'openai.codex' || /^codex\.exe$/i.test(win32.basename(application));

/** Only the selected install's top-level processes are eligible for restart. */
export function windowsAppPids(table: string, application: string) {
  const processes = parseProcessTable(table), key = windowsInstallKey(application);
  const same = (command = '') => sameWindowsInstall(command, key);
  return [...processes].filter(([, p]) => same(p.command) && !same(processes.get(p.parent)?.command)).map(([pid]) => pid);
}
const windowsName = (application: string) => dedicatedWindowsApp(application) ? 'Codex' : win32.basename(application).replace(/\.exe$/i, '');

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

const WINDOWS_PACKAGE_APPS = String.raw`
$apps = Get-AppxPackage -Name 'OpenAI.*' -PackageTypeFilter Main |
  Where-Object { $_.PublisherId -eq '2p2nqsd0c76g0' -and $_.Name -in @('OpenAI.Codex', 'OpenAI.ChatGPT', 'OpenAI.ChatGPT-Desktop') } |
  ForEach-Object {
    $package = $_
    $manifest = Get-AppxPackageManifest -Package $package.PackageFullName
    foreach ($app in $manifest.Package.Applications.Application) {
      if ($app.Executable -notmatch '(^|[\\/])(Codex|ChatGPT)\.exe$') { continue }
      $alias = $app.SelectSingleNode('.//*[local-name()="ExecutionAlias"]')
      [pscustomobject]@{
        executable = (Join-Path $package.InstallLocation $app.Executable)
        family = $package.PackageFamilyName
        alias = [string]$alias.Alias
      }
    }
  }
ConvertTo-Json -InputObject @($apps | Where-Object { $_ }) -Compress`;

type WindowsPackageApp = { executable: string; family: string; alias: string };
const registeredWindowsApps = async (run: Run): Promise<WindowsPackageApp[]> =>
  JSON.parse(await windowsPowerShell(run, WINDOWS_PACKAGE_APPS));

const fileAccess = (file: string) => access(file, constants.F_OK);
async function present(file: string, exists = fileAccess) {
  try { await exists(file); return true; } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(errorCode(error) || '')) return false; throw error; }
}

function selectWindowsApp(apps: string[], duplicate: string) {
  const codex = apps.filter(dedicatedWindowsApp);
  const choice = codex.length ? codex : apps;
  if (choice.length > 1) throw new Error(duplicate);
  return choice[0];
}

export async function locateWindowsApp(table: string, { env = process.env, exists = fileAccess, run = runCommand } = {}) {
  const running = new Map<string, string>();
  for (const { command } of parseProcessTable(table).values()) {
    if (win32.isAbsolute(command) && appExecutable(command)) {
      const key = windowsInstallKey(command);
      if (!running.has(key)) running.set(key, command);
    }
  }
  const active = selectWindowsApp([...running.values()], '发现多个 Codex App 安装正在运行，请先关闭多余实例');
  if (active) return active;
  const local = env.LOCALAPPDATA;
  const candidates = local ? [['Programs', 'Codex', 'Codex.exe'], ['Programs', 'ChatGPT', 'ChatGPT.exe'], ['Codex', 'Codex.exe'], ['ChatGPT', 'ChatGPT.exe']].map(parts => win32.join(local, ...parts)) : [];
  for (const file of candidates) if (await present(file, exists)) return file;
  const registered = selectWindowsApp((await registeredWindowsApps(run)).map(app => app.executable), '发现多个 Codex App 安装，请打开要连接的 App 后重试');
  if (registered) return registered;
  throw new Error('未找到 Codex App。请安装 Codex App，或从开始菜单打开后重试');
}

async function windowsLaunchPath(application: string, { run, env, exists }: RestartOptions) {
  if (!storeApp(application)) return application;
  const app = (await registeredWindowsApps(run)).find(app => windowsAppPath(app.executable) === windowsAppPath(application));
  if (!app?.alias || !env.LOCALAPPDATA) throw new Error('未找到 Microsoft Store 版 Codex 的应用执行别名，请检查应用是否已为当前用户安装');
  // The package-scoped alias retains the MSIX identity when passing launch arguments.
  const alias = win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', app.family, app.alias);
  if (await present(alias, exists)) return alias;
  throw new Error('找不到 Microsoft Store 版 Codex 的启动入口，请在 Windows 的「应用执行别名」中检查 Codex 后重试');
}

export function launchWindowsApp(file: string, args: string, env: NodeJS.ProcessEnv, spawn: Spawn = spawnProcess) {
  const request = Buffer.from(JSON.stringify({ file, args }), 'utf8').toString('base64');
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${request}')) | ConvertFrom-Json
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $request.file
$start.Arguments = $request.args
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$app = [Diagnostics.Process]::Start($start)
$app.Dispose()
`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise<void>((resolve, reject) => {
    // Windows `detached` leaves the parent PID intact. Once this short-lived
    // launcher exits, dev-watch's taskkill /T can no longer reach the App.
    const child = spawn(windowsTool('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env });
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-4096); });
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('等待 Windows App 启动器退出超时'));
    }, WINDOWS_LAUNCH_TIMEOUT_MS);
    function finish(error?: Error) {
      clearTimeout(timer);
      child.stderr?.destroy();
      if (error) reject(error); else resolve();
    }
    // Wait for process exit. The App may inherit the launcher's output pipe.
    child.once('error', finish);
    child.once('exit', (code, signal) => finish(code === 0 ? undefined
      : new Error(stderr.trim() || `Windows App 启动器退出（${code ?? signal}）`)));
  });
}

type WindowsStopTarget = { pid: number; command: string; started: string };

async function stopWindowsProcesses(run: Run, targets: WindowsStopTarget[], force: boolean) {
  const request = Buffer.from(JSON.stringify({ targets, force }), 'utf8').toString('base64');
  // Hold the process handle through the identity check and close/kill so a PID
  // reused between these operations cannot target a different process.
  await windowsPowerShell(run, `
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${request}')) | ConvertFrom-Json
foreach ($target in $request.targets) {
  try { $process = [Diagnostics.Process]::GetProcessById([int]$target.pid) }
  catch [ArgumentException] { continue }
  try {
    $null = $process.Handle
    if ($process.HasExited) { continue }
    $started = $process.StartTime.ToUniversalTime().ToString('${WINDOWS_PROCESS_TIME}', [Globalization.CultureInfo]::InvariantCulture)
    if ($started -ne $target.started -or $process.MainModule.FileName -ne $target.command) { continue }
    if ($request.force) { $process.Kill() } else { $null = $process.CloseMainWindow() }
  } catch {
    if (!$process.HasExited) { throw }
  } finally {
    $process.Dispose()
  }
}
# PowerShell 5.1 can leave $? false after a handled missing PID.
exit 0`);
}

export function createSharedModeController(overrides: Partial<RestartOptions> = {}) {
  const options: RestartOptions = {
    platform: process.platform, probe: () => inspectAppBridge(), pause, run: runCommand, spawn: spawnProcess, exists: fileAccess, env: process.env,
    locate: table => options.platform === 'win32' ? locateWindowsApp(table, options) : locateChatGpt(table),
    prefersShared: application => prefersSharedBackend(application, options.platform),
    home: resolve(codexHome), windowsPrepare: prepareWindowsStdio, windowsPeer: windowsStdioPeer,
    peer: pids => connectedDesktopService(options.home, 'unix://', options.run, pids),
    prepare: async application => {
      const inspect = () => inspectSharedService('unix://', options.home, { run: options.run });
      try { return await inspect(); } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
      const cli = join(application, 'Contents/Resources/codex-cli/bin/codex');
      await access(cli, constants.X_OK);
      // The official CLI manages the socket and handles concurrent daemon starts.
      await options.run('/usr/bin/env', ['-u', 'CLIENT_TOKEN', '-u', 'WEB_TOKEN', 'CODEX_HOME=' + options.home, cli, 'app-server', 'daemon', 'start'], 60_000);
      return inspect();
    },
    ...overrides,
  };
  const windows = options.platform === 'win32';
  const processes = () => processTable(options.run, options.platform);
  const appPids = windows ? windowsAppPids : macPids;
  const label = (application?: string) => windows ? application ? windowsName(application) : 'App' : 'ChatGPT';
  let progress = '';
  const assertPlatform = () => { if (options.platform !== 'darwin' && !windows) throw new Error('App 直连目前仅支持 macOS 与 Windows'); };
  async function inspect(table: string, application: string, expected?: { pid: number; socketPath: string }, requireShared = false): Promise<CodexSharedMode> {
    const pids = appPids(table, application);
    if (!pids.length) return { status: 'stopped', detail: `${label(application)} 未运行；可点击启用 App 直连。` };
    if (windows) {
      if (await options.windowsPeer(options.home, table, pids)) return { status: 'enabled', detail: '已验证桌面与本机 Codex 共享同一后台。' };
    } else {
      const peer = await options.peer(pids);
      if (expected && peer && (expected.pid !== peer.pid || expected.socketPath !== peer.socketPath)) throw new Error('桌面连接的后台已更换，请重新检查');
      if (peer) return { status: 'enabled', detail: '已验证桌面与本机 Codex 共享同一后台。' };
    }
    if (requireShared) return { status: 'disabled', detail: 'Codex App 尚未连接共享后台。' };
    try {
      const bridge = await options.probe();
      if (!pids.includes(bridge.pid)) throw new Error('调试入口属于另一个 App 进程');
      return { status: 'enabled', detail: 'App 本机入口已验证；保存并重连后检查消息桥、Codex Home 与后台进程。' };
    } catch (error) {
      if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'APP_DEBUG_OFFLINE') throw error;
      return { status: 'disabled', detail: 'App 直连尚未启用；首次启用需要重启 App。' };
    }
  }
  async function launch(application: string, url?: string, adapter?: string) {
    if (!windows) {
      const values = launchValues(options.home);
      if (url) { values.CODEX_APP_SERVER_WS_URL = url; values.CODEX_APP_SERVER_FORCE_CLI = '0'; }
      await options.run('/usr/bin/open', ['-a', application, ...Object.entries(values).flatMap(([key, value]) => ['--env', `${key}=${value}`]), ...(url ? [] : ['--args', ...APP_DEBUG_ARGS])], 10_000);
      return;
    }
    const env = appLaunchEnv(options.env, options.home);
    if (adapter) env.CODEX_CLI_PATH = adapter;
    await launchWindowsApp(application, adapter ? '' : APP_DEBUG_ARGS.join(' '), env, options.spawn);
  }
  async function read() {
    assertPlatform();
    const table = await processes(), application = await options.locate(table);
    const shared = await options.prefersShared(application);
    return { ...await inspect(table, application, undefined, shared), ...(shared && { sharedBackend: true }) };
  }
  async function connect(updateProgress: (detail: string) => void, shared: boolean): Promise<CodexSharedMode> {
    let application: string, launchPath: string, previous: number[], previousServers: number[], name = label();
    const stopTargets: WindowsStopTarget[] = [];
    let service: Awaited<ReturnType<typeof inspectSharedService>> | undefined, url: string | undefined, adapter: string | undefined;
    try {
      assertPlatform();
      const table = await processes(); application = await options.locate(table); name = label(application);
      shared ||= await options.prefersShared(application);
      previous = appPids(table, application); previousServers = desktopServerPids(table, previous);
      if (shared) {
        if (previous.length > 1) throw new Error('发现多个桌面实例，请先关闭多余实例');
        if (windows) adapter = await options.windowsPrepare(application, options.home, options.env, options.run);
        else {
          service = await options.prepare(application);
          url = desktopSocketUrl(service.socketPath);
          if (previousServers.includes(service.pid)) throw new Error('共享服务属于即将退出的 App 进程');
        }
      }
      const state = await inspect(table, application, service, shared);
      if (state.status === 'enabled') return { ...state, ...(shared && { sharedBackend: true }) };
      launchPath = windows ? await windowsLaunchPath(application, options) : application;
      if (windows && previous.length) {
        const key = windowsInstallKey(application);
        for (const [pid, { command, started }] of parseProcessTable(table)) {
          if (!sameWindowsInstall(command, key) && !previousServers.includes(pid)) continue;
          if (!started) throw new Error(`无法核对 ${name} 进程 ${pid} 的启动时间`);
          stopTargets.push({ pid, command, started });
        }
      }
    } catch (error) { throw new Error(`重启前检查失败，${name} 未被关闭：` + errorMessage(error), { cause: error }); }
    try {
      let quitError: unknown;
      if (previous.length) {
        if (windows) {
          updateProgress(`正在关闭 ${name}，退出后会自动启动…`);
          try { await stopWindowsProcesses(options.run, stopTargets.filter(target => previous.includes(target.pid)), false); }
          catch (error) { quitError = error; }
        } else {
          updateProgress('正在等待 ChatGPT 退出。如有退出提示，请在 App 中确认。');
          await options.run('/usr/bin/osascript', ['-e', QUIT_SCRIPT, application], 30_000);
        }
      }
      const since = performance.now();
      for (let attempt = 0; ; attempt++) {
        const table = await processes(), running = parseProcessTable(table);
        const remaining = stopTargets.filter(({ pid, started }) => running.get(pid)?.started === started);
        const serversRemain = windows ? remaining.some(({ pid }) => previousServers.includes(pid)) : previousServers.some(pid => running.has(pid));
        if (!appPids(table, application).length && !serversRemain) break;
        if (windows && attempt === WINDOWS_CLOSE_GRACE_POLLS && remaining.length) {
          updateProgress(`正在强制退出 ${name}，随后会自动重启…`);
          try { await stopWindowsProcesses(options.run, remaining, true); }
          catch (error) { throw new Error(`Windows 无法结束 ${name} 进程`, { cause: error }); }
        }
        if (pollExpired(attempt, since)) {
          throw new Error(windows ? `等待 ${name} 退出超时` : '等待 ChatGPT 退出超时，请处理本机退出提示后重试', { cause: quitError });
        }
        await options.pause(POLL_INTERVAL_MS);
      }
    } catch (error) { throw new Error(`${name} 未完成退出，未重新启动：` + errorMessage(error), { cause: error }); }
    try {
      updateProgress(`正在启动 ${name}…`);
      await launch(launchPath, url, adapter);
    } catch (error) {
      throw new Error(`${name} 重新启动失败，请手动打开 App：` + errorMessage(error), { cause: error });
    }
    try {
      updateProgress(shared ? '正在验证桌面与共享后台的实际连接…' : `正在验证 ${name} 的本机调试入口…`);
      const since = performance.now();
      let confirmedPid: number | undefined;
      let detectedApp = false;
      for (let attempt = 0; ; attempt++) {
        const table = await processes(), pids = appPids(table, application);
        detectedApp ||= pids.length > 0;
        if (pids.some(pid => previous.includes(pid))) throw new Error(`${name} 仍为重启前的进程`);
        const state = await inspect(table, application, service, shared);
        if (state.status === 'enabled' && pids.length === 1) {
          if (confirmedPid === pids[0]) return { ...state, ...(shared && { sharedBackend: true }), detail: `${name} ${previous.length ? '已重启' : '已启动'}。${state.detail}` };
          confirmedPid = pids[0];
        } else confirmedPid = undefined;
        if (pollExpired(attempt, since)) break;
        await options.pause(POLL_INTERVAL_MS);
      }
      if (!detectedApp) throw new Error(`未检测到新启动的 ${name} 进程`);
      if (shared) throw new Error('桌面尚未连接指定的共享后台');
      throw new Error('未发现 App 的本机调试入口；此 App 版本可能不支持启动参数');
    } catch (error) { throw new Error(`${name} 重启后的直连未验证：` + errorMessage(error), { cause: error }); }
  }
  return {
    get busy() { return Boolean(progress); },
    async read() {
      const switching = (): CodexSharedMode => ({ status: 'unknown', detail: progress });
      if (progress) return switching();
      const state = await read();
      return progress ? switching() : state;
    },
    async connect(onProgress?: (detail: string) => void, shared = false) {
      if (progress) throw new Error(`${label()} 正在重启，请等待当前操作完成`);
      const updateProgress = (detail: string) => {
        progress = detail;
        onProgress?.(detail);
      };
      try {
        updateProgress('正在检查 Codex App 和本机启动入口…');
        return await connect(updateProgress, shared);
      } finally { progress = ''; }
    },
  };
}
