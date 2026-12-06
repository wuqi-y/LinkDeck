import WebSocket from 'ws';
import { object } from '../../shared/agents.ts';
import { localCodexUrl } from '../../shared/codex.ts';
import { MAX_RPC_BYTES, openCodexSocket } from './socket.ts';

export type RpcId = string | number;
export interface RpcEvents {
  notification(method: string, params: Record<string, unknown>): void;
  request(id: RpcId, method: string, params: Record<string, unknown>): void;
  disconnected(error: Error): void;
}
export interface CodexRpc {
  connect(): Promise<Record<string, unknown>>;
  request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  respond(id: RpcId, result: unknown): void | Promise<void>;
  reject(id: RpcId, message: string): void;
  close(): void;
}
export type RpcFactory = (events: RpcEvents) => CodexRpc;

/** Both transports share correlations and failure handling. Uncertain writes are never replayed. */
export abstract class JsonRpc implements CodexRpc {
  protected failure?: Error;
  private connected = false;
  private sequence = 0;
  private pending = new Map<number, { resolve(value: Record<string, unknown>): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  constructor(protected events: RpcEvents, private timeout = 30_000) {}
  protected abstract openTransport(): Promise<void>;
  protected abstract writeFrame(frame: string, done: (error?: Error | null) => void): void;
  protected abstract stopTransport(): void;
  async connect() {
    if (this.connected || this.failure) throw new Error('app-server 连接不可复用');
    this.connected = true;
    try {
      await this.openTransport();
      if (this.failure) throw this.failure;
      return await this.initialize();
    } catch (error) { this.fail(error as Error); throw error; }
  }
  protected async initialize(): Promise<Record<string, unknown>> {
    const initialized = await this.request('initialize', {
      clientInfo: { name: 'remote_ssh', title: 'Remote SSH Client', version: '0.1.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    await this.send({ method: 'initialized', params: {} });
    return initialized;
  }
  protected receive(frame: string) {
    if (this.failure) return;
    try {
      if (Buffer.byteLength(frame) > MAX_RPC_BYTES) throw new Error('app-server 消息大小无效');
      const message = object(JSON.parse(frame));
      if (typeof message.method === 'string') {
        const params = object(message.params ?? {});
        if (message.id !== undefined) {
          if (typeof message.id !== 'string' && typeof message.id !== 'number') throw new Error('app-server 请求 ID 无效');
          this.events.request(message.id, message.method, params);
        } else this.events.notification(message.method, params);
        return;
      }
      const pending = this.pending.get(Number(message.id));
      if (typeof message.id !== 'number' || !pending) throw new Error('app-server 响应 ID 不匹配');
      const error = 'error' in message ? new Error(`app-server RPC：${String(object(message.error).message)}`) : undefined;
      const result = error ? undefined : object(message.result);
      this.pending.delete(message.id); clearTimeout(pending.timer);
      if (error) pending.reject(error); else pending.resolve(result!);
    } catch (error) { this.fail(error as Error); }
  }
  private send(message: unknown): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const done = (error?: Error | null) => { if (error) { this.fail(error); reject(error); } else resolve(); };
      try {
        const frame = JSON.stringify(message);
        if (Buffer.byteLength(frame) > MAX_RPC_BYTES) throw new Error('app-server 请求过大');
        this.writeFrame(frame, done);
      } catch (error) { done(error as Error); }
    });
  }
  request(method: string, params: Record<string, unknown>) {
    if (this.failure) return Promise.reject(this.failure);
    if (this.pending.size >= 64) return Promise.reject(new Error('app-server 请求过多'));
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => this.fail(new Error(`${method} 确认超时，执行结果未知；不会自动重试`)), this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      void this.send({ id, method, params }).catch(error => this.fail(error));
    });
  }
  // An approval is submitted only after the local transport accepts its frame.
  respond(id: RpcId, result: unknown) { return this.send({ id, result }); }
  reject(id: RpcId, message: string) { void this.send({ id, error: { code: -32601, message } }).catch(error => this.fail(error)); }
  protected fail(error: Error) {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear(); this.stopTransport(); this.events.disconnected(error);
  }
  close() { this.fail(new Error('app-server 连接已关闭；未确认的操作结果未知')); }
}

export class AppServerRpc extends JsonRpc {
  private socket?: WebSocket;
  constructor(private endpoint: string, events: RpcEvents, timeout = 30_000,
    private makeSocket: (url: string) => WebSocket | Promise<WebSocket> = openCodexSocket) { super(events, timeout); }
  protected async openTransport() {
    const socket = this.socket = await this.makeSocket(localCodexUrl(this.endpoint));
    if (this.failure) { socket.once('error', () => {}); socket.terminate(); throw this.failure; }
    socket.on('message', (raw, binary) => {
      if (binary) this.fail(new Error('app-server 消息格式无效'));
      else this.receive(raw.toString());
    });
    socket.on('error', error => this.fail(error));
    socket.on('close', () => this.fail(new Error('app-server 连接已断开；未确认的操作结果未知，请在本机核对')));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error('app-server 握手超时')), 5000);
      const cleanup = () => { clearTimeout(timer); socket.off('open', opened); socket.off('error', failed); socket.off('close', closed); };
      const opened = () => { cleanup(); resolve(); };
      const failed = (error: Error) => { cleanup(); reject(error); };
      const closed = () => failed(this.failure || new Error('app-server 连接已关闭'));
      socket.once('open', opened); socket.once('error', failed); socket.once('close', closed);
      if (this.failure) failed(this.failure);
      else if (socket.readyState === WebSocket.OPEN) opened();
    });
  }
  protected writeFrame(frame: string, done: (error?: Error | null) => void) {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('app-server 尚未连接');
    this.socket.send(frame, done);
  }
  protected stopTransport() { this.socket?.terminate(); }
}
