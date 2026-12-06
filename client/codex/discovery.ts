import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, join } from 'node:path';
import type WebSocket from 'ws';
import { localCodexUrl } from '../../shared/codex.ts';
import { AppServerRpc, type RpcEvents } from './rpc.ts';
import { codexSocketPath, openCodexSocket } from './socket.ts';
import { codexHome } from './store.ts';

const execute = promisify(execFile);
async function processTable() {
  return (await execute('ps', ['-axo', 'pid=,ppid=,comm='], { timeout: 3000, maxBuffer: 2 * 1024 * 1024 })).stdout;
}

export function parseProcessTable(table: string) {
  const processes = new Map<number, { parent: number; command: string }>();
  for (const line of table.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (match) processes.set(Number(match[1]), { parent: Number(match[2]), command: match[3] });
  }
  return processes;
}

/** The bundled executable is also used by standalone clients. Trace its parent
 * to the desktop, stopping at another CLI so tool subprocesses cannot match. */
export function desktopServerPids(table: string, desktopPids?: number[]): number[] {
  const processes = parseProcessTable(table);
  return [...processes].flatMap(([pid, process]) => {
    if (basename(process.command) !== 'codex') return [];
    let parentId = process.parent, parent = processes.get(parentId);
    const seen = new Set<number>([pid]);
    while (parent) {
      if (/\/(?:ChatGPT|Codex)\.app\/Contents\/MacOS\/(?:ChatGPT|Codex)$/.test(parent.command)) return !desktopPids || desktopPids.includes(parentId) ? [pid] : [];
      if (basename(parent.command) === 'codex' || seen.has(parent.parent)) break;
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
  constructor(endpoint: string, home: string, events: RpcEvents, options: {
    processes?: () => Promise<string>; makeSocket?: (url: string) => WebSocket | Promise<WebSocket>;
  } = {}) {
    super(endpoint || 'unix://', events, 30_000, options.makeSocket || (url => openCodexSocket(url, home)));
    this.processes = options.processes || processTable;
  }
  override async connect() {
    try {
      const initialized = await super.connect();
      const diagnostics = await this.request('server/diagnostics', {});
      const pid = codexServerPid(diagnostics);
      const desktop = desktopServerPids(await this.processes());
      if (desktop.some(id => id !== pid)) {
        throw new Error('桌面 App 仍在使用独立进程，尚未接入共享服务；请按 Codex 接入说明切换桌面后重连。历史仍可查看');
      }
      return initialized;
    } catch (error) { this.close(); throw error; }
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

/** initialize mutates process-wide identity in the current daemon. Status
 * inspection must never establish an RPC client, even with remote access off. */
export async function inspectSharedService(endpoint = 'unix://', home = codexHome, {
  resolveSocket = codexSocketPath,
  run = (file: string, args: string[]) => execute(file, args, { timeout: 3000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }),
}: { resolveSocket?: typeof codexSocketPath; run?: (file: string, args: string[]) => Promise<{ stdout: string }> } = {}) {
  const url = localCodexUrl(endpoint);
  if (!url.startsWith('unix://')) throw new Error('后台状态检查仅支持本机 Unix socket');
  const socketPath = await resolveSocket(url.slice('unix://'.length) || join(home, 'app-server-control/app-server-control.sock'));
  const output = await run('/usr/sbin/lsof', ['-nP', '-a', '-U', '-F', 'pftdn', '--', socketPath]);
  const owners = [...new Set(unixSocketRecords(output.stdout).filter(r => r.type === 'unix' && r.name === socketPath).map(r => r.pid))];
  if (owners.length !== 1 || !Number.isSafeInteger(owners[0]) || owners[0] <= 0) throw new Error('无法确认 Codex 共享 socket 的唯一服务进程');
  const pid = owners[0], table = parseProcessTable((await run('/bin/ps', ['-axo', 'pid=,ppid=,comm='])).stdout);
  if (basename(table.get(pid)?.command || '') !== 'codex') throw new Error('无法确认共享 socket 属于 Codex 后台');
  return { pid, socketPath };
}
