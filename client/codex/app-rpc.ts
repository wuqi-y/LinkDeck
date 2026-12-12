import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute } from 'node:path';
import { object } from '../../shared/agents.ts';
import { JsonRpc, type RpcEvents } from './rpc.ts';
import { rendererBridgeExpression } from './app-renderer.ts';
import { openAppRenderer, verifyAppRuntime } from './app-discovery.ts';
import { appExecutable, connectedDesktopService, DesktopRpc, parseProcessTable, processTable } from './discovery.ts';
import { prefersSharedBackend } from './app-version.ts';
import { windowsStdioPeer } from './windows-stdio.ts';
import { openCliProxy } from './cli-proxy.ts';

/** Select once per connection. A failed write never switches transports. */
export async function desktopTransport(home: string, events: RpcEvents) {
  if (process.platform === 'win32') {
    const table = await processTable();
    const peer = await windowsStdioPeer(home, table);
    if (!peer) return legacyDesktopTransport(table, events);
    return new DesktopRpc('unix://', home, events, {
      expectedPid: peer.pid,
      makeSocket: () => openCliProxy(peer.cli, peer.socketPath, { ...process.env, CODEX_HOME: home }),
      verifyPeer: async () => {
        const current = await windowsStdioPeer(home, await processTable(), [peer.desktopPid]);
        return current?.pid === peer.pid && current.started === peer.started && current.socketPath === peer.socketPath;
      },
    });
  }
  const service = await connectedDesktopService(home);
  if (service) {
    return new DesktopRpc('unix://' + service.socketPath, home, events, {
      expectedPid: service.pid,
      verifyPeer: async () => {
        const peer = await connectedDesktopService(home, 'unix://', undefined, [service.desktopPid]);
        return peer?.pid === service.pid && peer.socketPath === service.socketPath;
      },
    });
  }
  return legacyDesktopTransport(await processTable(), events);
}

async function legacyDesktopTransport(table: string, events: RpcEvents) {
  const apps = new Set([...parseProcessTable(table).values()].map(p => p.command).filter(appExecutable));
  for (const executable of apps) {
    const application = process.platform === 'win32' ? executable : dirname(dirname(dirname(executable)));
    if (await prefersSharedBackend(application, process.platform)) {
      throw Object.assign(new Error('请在 Codex 设置中点击「重启并连接新版 Codex」'), { code: 'CODEX_SHARED_REQUIRED' });
    }
  }
  return new AppBridgeRpc(events);
}

export interface AppRenderer {
  evaluate(expression: string): Promise<unknown>;
  attachManager?(key: string): Promise<boolean>;
  close(): void;
}
interface Options {
  open: (receive: (frame: string) => void, failed: (error: Error) => void, binding: string) => Promise<AppRenderer>;
  verify: (pid: number) => Promise<void>;
  timeout: number;
}

/** Reuses the App's initialized connection. No second initialize, identity
 * overrides, model HTTP requests, or App installation changes are permitted. */
export class AppBridgeRpc extends JsonRpc {
  readonly key = '__remoteSsh_' + randomUUID().replaceAll('-', '');
  private renderer?: AppRenderer;
  private heartbeat?: ReturnType<typeof setInterval>;
  private options: Options;
  constructor(events: RpcEvents, options: Partial<Options> = {}) {
    super(events, options.timeout ?? 30_000);
    this.options = { open: openAppRenderer, verify: verifyAppRuntime, timeout: 30_000, ...options };
  }
  protected async openTransport() {
    const binding = this.key + '_receive';
    this.renderer = await this.options.open(frame => {
      try {
        const value = object(JSON.parse(frame));
        if (typeof value.bridgeError === 'string') this.fail(new Error(value.bridgeError));
        else this.receive(frame);
      } catch (error) { this.fail(error as Error); }
    }, error => this.fail(error), binding);
    if (this.failure) { this.renderer.close(); throw this.failure; }
    await this.renderer.evaluate(rendererBridgeExpression(this.key, binding));
    this.heartbeat = setInterval(() => {
      void this.evaluate('heartbeat()').then(result => {
        if (result !== true) throw new Error('App 消息桥已失效');
      }).catch(error => this.fail(error));
    }, 5000);
    this.heartbeat.unref();
  }
  protected override async initialize() {
    // Read only the user-layer location; never invent CODEX_HOME from our own
    // environment and never forward model/provider secrets out of the renderer.
    const config = await this.request('config/read', { includeLayers: true });
    if (!Array.isArray(config.layers)) throw new Error('App 未返回配置层，无法核对 Codex Home');
    const homes = new Set(config.layers.flatMap(layer => {
      const name = object(object(layer).name);
      return name.type === 'user' && typeof name.file === 'string' && isAbsolute(name.file) ? [dirname(name.file)] : [];
    }));
    if (homes.size !== 1) throw new Error('App 的 Codex Home 不明确，连接已停止');
    const diagnostics = await this.request('server/diagnostics', {});
    const pid = object(diagnostics.process).id;
    if (!Number.isSafeInteger(pid) || Number(pid) <= 0) throw new Error('App 未返回有效后台进程');
    await this.options.verify(Number(pid));
    // Attach the Utility AppServerManager stub after app-server readiness is
    // verified so server requests (requestUserInput/approvals) and live events
    // flow even when Codex Desktop stops broadcasting them to window messages.
    await this.renderer?.attachManager?.(this.key);
    return { codexHome: [...homes][0] };
  }
  private evaluate(call: string) {
    if (!this.renderer) return Promise.reject(new Error('App 消息桥尚未连接'));
    return this.renderer.evaluate(`window[${JSON.stringify(this.key)}].${call}`);
  }
  protected writeFrame(frame: string, done: (error?: Error | null) => void) {
    void this.evaluate(`send(${frame})`).then(() => done(), error => done(error));
  }
  protected stopTransport() {
    clearInterval(this.heartbeat);
    const renderer = this.renderer;
    this.renderer = undefined;
    if (!renderer) return;
    // A dead debugger cannot run cleanup. The renderer's expiring lease also
    // removes the listener; outstanding writes are never replayed or cancelled.
    void renderer.evaluate(`window[${JSON.stringify(this.key)}]?.dispose()`).catch(() => {}).finally(() => renderer.close());
  }
}
