import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, win32 } from 'node:path';
import type WebSocket from 'ws';
import { localCodexUrl } from '../../shared/codex.ts';
import { AppServerRpc, type RpcEvents } from './rpc.ts';
import { errorCode } from '../../shared/errors.ts';
import { codexSocketPath, openCodexSocket } from './socket.ts';
import { codexHome } from './store.ts';

const execute = promisify(execFile);
export type Run = (file: string, args: string[], timeout?: number) => Promise<{ stdout: string }>;
export const runCommand: Run = (file, args, timeout = 3000) => execute(file, args, { timeout, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8', windowsHide: true });

/** Windows system tools by absolute path, so a PATH entry cannot stand in for them. */
export const windowsTool = (...parts: string[]) => win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...parts);
export async function windowsPowerShell(run: Run, script: string) {
  const command = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; " + script;
  return (await run(windowsTool('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', command], 15_000)).stdout;
}

// The optional timestamp distinguishes a process from another one reusing its PID.
export const WINDOWS_PROCESS_TIME = 'yyyyMMddHHmmssffffff';
const WINDOWS_PROCESSES = `Get-CimInstance Win32_Process | ForEach-Object {
  $path = if ($_.ExecutablePath) { $_.ExecutablePath } else { $_.Name }
  $started = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('${WINDOWS_PROCESS_TIME}', [Globalization.CultureInfo]::InvariantCulture) }
  '{0} {1} {2}{3}{4}' -f $_.ProcessId, $_.ParentProcessId, $path, [char]9, $started
}`;

export async function processTable(run: Run = runCommand, platform: string = process.platform) {
  if (platform === 'win32') return windowsPowerShell(run, WINDOWS_PROCESSES);
  return (await run('/bin/ps', ['-axo', 'pid=,ppid=,comm='])).stdout;
}

const fileName = (command: string) => command.split(/[\\/]/).pop() || '';
export function windowsAppPackage(command: string) {
  return win32.normalize(command).match(/\\WindowsApps\\(OpenAI\.(?:Codex|ChatGPT(?:-Desktop)?))_[^\\]+__2p2nqsd0c76g0\\/i)?.[1].toLowerCase();
}

/** The App's main executable. On Windows its Electron helpers share the path. The App
 * is `Codex.exe` / `ChatGPT.exe`; the bundled CLI (`codex.exe` under `resources`) and an
 * npm-installed CLI (under `node_modules`) are never the App. */
export function appExecutable(command: string) {
  if (/\/(?:ChatGPT|Codex)\.app\/Contents\/MacOS\/(?:ChatGPT|Codex)$/.test(command)) return true;
  return /[\\/](?:ChatGPT|Codex)\.exe$/i.test(command)
    && (/^(?:ChatGPT|Codex)\./.test(fileName(command)) || Boolean(windowsAppPackage(command)))
    && !/[\\/]OpenAI[\\/]Codex[\\/]bin[\\/]/i.test(command)
    && !command.split(/[\\/]/).slice(0, -1).some(part => ['resources', 'node_modules'].includes(part.toLowerCase()));
}
/** The Codex CLI binary (`codex`, or `codex.exe` on Windows in any letter case). */
export function codexCli(command: string) {
  const name = fileName(command);
  return /\.exe$/i.test(name) ? name.toLowerCase() === 'codex.exe' && !appExecutable(command) : name === 'codex';
}

export function parseProcessTable(table: string) {
  const processes = new Map<number, { parent: number; command: string; started?: string }>();
  for (const line of table.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+?)(?:\t(\d{20}))?$/);
    if (match) processes.set(Number(match[1]), { parent: Number(match[2]), command: match[3], started: match[4] });
  }
  return processes;
}

/** The bundled executable is also used by standalone clients. Trace its parent
 * to the desktop, stopping at another CLI so tool subprocesses cannot match. */
export function desktopServerPids(table: string, desktopPids?: number[]): number[] {
  const processes = parseProcessTable(table);
  return [...processes].flatMap(([pid, process]) => {
    if (!codexCli(process.command)) return [];
    let parentId = process.parent, parent = processes.get(parentId);
    const seen = new Set<number>([pid]);
    while (parent) {
      if (appExecutable(parent.command)) {
        // Windows Electron utility processes run the App executable too; the App is the topmost one.
        let top = parentId;
        for (let up = processes.get(top)?.parent; up !== undefined && !seen.has(up) && processes.get(up)?.command === parent.command; up = processes.get(up)?.parent) { seen.add(up); top = up; }
        return !desktopPids || desktopPids.includes(parentId) || desktopPids.includes(top) ? [pid] : [];
      }
      if (codexCli(parent.command) || seen.has(parent.parent)) break;
      seen.add(parent.parent); parentId = parent.parent; parent = processes.get(parentId);
    }
    return [];
  });
}

export function codexServerPid(diagnostics: Record<string, unknown>): number {
  const pid = (diagnostics.process as { id?: unknown } | undefined)?.id;
  if (!Number.isSafeInteger(pid) || Number(pid) <= 0) throw new Error('共享服务未返回有效进程 ID');
  return Number(pid);
}

export class DesktopRpc extends AppServerRpc {
  private processes: () => Promise<string>;
  private expectedPid?: number;
  private verifyPeer?: () => Promise<boolean>;
  private monitor?: ReturnType<typeof setTimeout>;
  constructor(endpoint: string, home: string, events: RpcEvents, options: {
    processes?: () => Promise<string>; makeSocket?: (url: string) => WebSocket | Promise<WebSocket>; expectedPid?: number;
    verifyPeer?: () => Promise<boolean>;
  } = {}) {
    super(endpoint || 'unix://', events, 30_000, options.makeSocket || (url => openCodexSocket(url, home)));
    this.processes = options.processes || (() => processTable());
    this.expectedPid = options.expectedPid;
    this.verifyPeer = options.verifyPeer;
  }
  override async connect() {
    try {
      const initialized = await super.connect();
      const diagnostics = await this.request('server/diagnostics', {});
      const pid = codexServerPid(diagnostics);
      if (this.expectedPid !== undefined) {
        if (pid !== this.expectedPid) throw new Error('桌面连接的 Codex 后台已更换，请重新连接');
        if (this.verifyPeer && !await this.verifyPeer()) throw new Error('桌面已断开共享后台');
        this.watchPeer();
        return initialized;
      }
      const desktop = desktopServerPids(await this.processes());
      if (desktop.some(id => id !== pid)) {
        throw new Error('桌面 App 仍在使用独立进程，尚未接入共享服务；请按 Codex 接入说明切换桌面后重连。历史仍可查看');
      }
      return initialized;
    } catch (error) { this.close(); throw error; }
  }
  private watchPeer() {
    const verify = this.verifyPeer;
    if (this.failure || !verify) return;
    // A shared daemon can outlive its desktop. Revoke this connection on peer loss.
    this.monitor = setTimeout(async () => {
      try {
        if (!await verify()) throw new Error('桌面已断开共享后台');
        this.watchPeer();
      } catch (error) { this.fail(error as Error); }
    }, 4000);
    this.monitor.unref();
  }
  protected override stopTransport() {
    clearTimeout(this.monitor);
    super.stopTransport();
  }
}

export function unixSocketRecords(output: string) {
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
  return records;
}

/** macOS identifies the peer of a connected Unix socket by kernel address.
 * A listener alone does not establish that the desktop is using this server. */
export async function connectedDesktopService(home: string, endpoint = 'unix://', run = runCommand, mainPids?: number[]) {
  if (process.platform !== 'darwin') return;
  let service;
  try { service = await inspectSharedService(endpoint, home, { run }); }
  catch (error) {
    if (errorCode(error) === 'ENOENT') return;
    throw error;
  }
  const processes = parseProcessTable(await processTable(run));
  const clients = new Map<number, number>();
  for (const [pid, { command }] of processes) {
    if (!appExecutable(command) || (mainPids && !mainPids.includes(pid))) continue;
    clients.set(pid, pid);
    const framework = command.slice(0, command.lastIndexOf('/MacOS/')) + '/Frameworks/';
    // Only accept helpers from this installation descended from its main process.
    const children = [pid];
    for (const parent of children) {
      for (const [child, p] of processes) {
        if (p.parent !== parent || clients.has(child) || !p.command.startsWith(framework)) continue;
        clients.set(child, pid);
        children.push(child);
      }
    }
  }
  if (!clients.size) return;
  const list = await run('/usr/sbin/lsof', ['-nP', '-a', '-U', '-p', [service.pid, ...clients.keys()].join(','), '-F', 'pftdn']);
  const records = unixSocketRecords(list.stdout);
  const peers = new Set(records.filter(r => r.pid === service.pid && r.type === 'unix'
    && r.name === service.socketPath && /^0x[\da-f]+$/i.test(r.device)).map(r => '->' + r.device));
  const apps = new Set(records.filter(r => clients.has(r.pid) && r.type === 'unix' && peers.has(r.name)).map(r => clients.get(r.pid)!));
  if (apps.size > 1) throw new Error('多个桌面实例正在使用同一后台，请先关闭多余实例');
  for (const desktopPid of apps) return { ...service, desktopPid };
}

/** initialize mutates process-wide identity in the current daemon. Status
 * inspection must never establish an RPC client, even with remote access off. */
export async function inspectSharedService(endpoint = 'unix://', home = codexHome, {
  resolveSocket = codexSocketPath,
  run = runCommand, platform = process.platform,
}: { resolveSocket?: typeof codexSocketPath; run?: Run; platform?: string } = {}) {
  if (platform === 'win32') throw new Error('后台状态检查仅支持 macOS / Linux 的 Unix socket；Windows 请使用 App 直连');
  const url = localCodexUrl(endpoint);
  if (!url.startsWith('unix://')) throw new Error('后台状态检查仅支持本机 Unix socket');
  const socketPath = await resolveSocket(url.slice('unix://'.length) || join(home, 'app-server-control/app-server-control.sock'));
  const output = await run('/usr/sbin/lsof', ['-nP', '-a', '-U', '-F', 'pftdn', '--', socketPath]);
  const owners = [...new Set(unixSocketRecords(output.stdout).filter(r => r.type === 'unix' && r.name === socketPath).map(r => r.pid))];
  if (owners.length !== 1 || !Number.isSafeInteger(owners[0]) || owners[0] <= 0) throw new Error('无法确认 Codex 共享 socket 的唯一服务进程');
  const pid = owners[0], table = parseProcessTable((await run('/bin/ps', ['-axo', 'pid=,ppid=,comm='])).stdout);
  if (!codexCli(table.get(pid)?.command || '')) throw new Error('无法确认共享 socket 属于 Codex 后台');
  return { pid, socketPath };
}
