import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, isAbsolute } from 'node:path';
import { realpath } from 'node:fs/promises';
import type WebSocket from 'ws';
import { localCodexUrl, type CodexEndpointDiscovery } from '../../shared/codex.ts';
import { AppServerRpc, type RpcEvents } from './rpc.ts';
import { openCodexSocket } from './socket.ts';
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

export async function verifyCodexHome(metadata: Record<string, unknown>) {
  if (typeof metadata.codexHome !== 'string' || !isAbsolute(metadata.codexHome)
    || await realpath(metadata.codexHome) !== await realpath(codexHome)) throw new Error('app-server 的 Codex Home 与本机不一致');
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

async function probeEndpoint(endpoint: string) {
  const rpc = new DesktopRpc(endpoint, codexHome, {
    notification() {}, disconnected() {}, request() { rpc.close(); },
  });
  try {
    const metadata = await rpc.connect();
    await verifyCodexHome(metadata);
  } finally { rpc.close(); }
}

export async function detectCodexEndpoint({ endpoint = process.env.CODEX_APP_SERVER_WS_URL || '', probe = probeEndpoint }: {
  endpoint?: string; probe?: (endpoint: string) => Promise<void>;
} = {}): Promise<CodexEndpointDiscovery> {
  const url = endpoint.trim() ? localCodexUrl(endpoint.trim()) : 'unix://';
  await probe(url);
  return { endpoint: endpoint.trim() ? url : '', detail: '已连接本机 Codex 共享服务；桌面也连接此服务时可同步查看和继续会话。保存并重连后生效。' };
}
