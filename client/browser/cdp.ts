import WebSocket from 'ws';

export interface CdpEvent { method: string; params: Record<string, unknown>; sessionId?: string }
export interface CdpCallOptions { closeOnTimeout?: boolean; timeoutMs?: number }
export interface CdpConnection {
  connect(): Promise<void>;
  call(method: string, params?: Record<string, unknown>, sessionId?: string, options?: CdpCallOptions): Promise<Record<string, unknown>>;
  close(): void;
}
export interface CdpEvents { event(event: CdpEvent): void; closed(error: Error): void }
interface PendingCall {
  sessionId?: string; blockedByDialog: boolean; arm(): ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>; resolve(value: Record<string, unknown>): void; reject(error: Error): void;
}
export type CdpFactory = (endpoint: string, events: CdpEvents) => CdpConnection;

/** One browser socket owns flattened target sessions. Neither consent nor uncertain writes are retried. */
export class ChromeCdp implements CdpConnection {
  private socket?: WebSocket;
  private failure?: Error;
  private sequence = 0;
  private heartbeat?: ReturnType<typeof setInterval>;
  private pending = new Map<number, PendingCall>();
  private dialogSessions = new Set<string>();
  constructor(private endpoint: string, private events: CdpEvents, private timeout = 10_000,
    private makeSocket = (url: string, options: WebSocket.ClientOptions) => new WebSocket(url, options)) {}
  async connect() {
    if (this.socket || this.failure) throw new Error('Chrome 连接不可重复使用');
    if (!/^ws:\/\/127\.0\.0\.1:\d{1,5}\/devtools\/browser(?:\/[\w-]+)?$/.test(this.endpoint)) throw new Error('Chrome 只允许本地调试入口');
    // Cached display resources are bounded at 32 MiB before relay chunking.
    // CDP returns them as base64 in one response, so its envelope needs headroom.
    const socket = this.socket = this.makeSocket(this.endpoint, { handshakeTimeout: 120_000, maxPayload: 48 * 1024 * 1024, perMessageDeflate: false, followRedirects: false });
    socket.on('message', (raw, binary) => {
      try {
        if (binary) throw new Error('Chrome 返回了二进制调试消息');
        const m = JSON.parse(raw.toString());
        if (!m || typeof m !== 'object') throw new Error('Chrome 调试消息无效');
        if (typeof m.id === 'number') {
          const pending = this.pending.get(m.id);
          if (!pending) return; // Timed-out requests cannot settle a newer call.
          if (pending.sessionId !== m.sessionId) throw new Error('Chrome 会话响应不匹配');
          this.pending.delete(m.id); clearTimeout(pending.timer);
          if (m.error) pending.reject(new Error(`${String(m.error.message).slice(0, 500)} (${String(m.error.code)})`));
          else pending.resolve(m.result ?? {});
        } else if (typeof m.method === 'string') {
          if (m.sessionId && m.method === 'Page.javascriptDialogOpening') this.dialogState(m.sessionId, true);
          if (m.sessionId && m.method === 'Page.javascriptDialogClosed') this.dialogState(m.sessionId, false);
          if (m.method === 'Target.detachedFromTarget') this.dialogState(String(m.params?.sessionId), false);
          this.events.event({ method: m.method, params: m.params ?? {}, sessionId: m.sessionId });
        }
      } catch (error) { this.fail(error as Error); }
    });
    socket.on('error', error => this.fail(error));
    socket.on('close', () => this.fail(new Error('Chrome 调试连接已断开，请在本机重新连接并授权')));
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { socket.off('open', opened); socket.off('error', failed); socket.off('close', closed); };
      const opened = () => { cleanup(); resolve(); };
      const failed = (error: Error) => { cleanup(); reject(error); };
      const closed = () => failed(this.failure ?? new Error('Chrome 拒绝或取消了连接'));
      socket.once('open', opened); socket.once('error', failed); socket.once('close', closed);
    });
    let alive = true;
    socket.on('pong', () => { alive = true; });
    this.heartbeat = setInterval(() => { if (!alive) this.fail(new Error('Chrome 调试连接无响应')); else { alive = false; socket.ping(); } }, 20_000);
    this.heartbeat.unref();
  }
  call(method: string, params: Record<string, unknown> = {}, sessionId?: string, options: CdpCallOptions = {}) {
    if (this.failure || this.socket?.readyState !== WebSocket.OPEN) return Promise.reject(this.failure ?? new Error('Chrome 尚未连接'));
    if (this.pending.size >= 64 || this.socket.bufferedAmount > 256 * 1024) return Promise.reject(new Error('Chrome 请求繁忙，请稍后重试'));
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++this.sequence;
      const arm = () => setTimeout(() => {
        const error = new Error(`${method} 确认超时，结果未知，不会自动重发`);
        // Page setup/cleanup can fail independently. Uncertain user writes still stop the connection.
        if (options.closeOnTimeout === false) { this.pending.delete(id); reject(error); }
        else this.fail(error);
      }, options.timeoutMs ?? this.timeout);
      const blockedByDialog = /^(Input|Runtime|DOM)\./.test(method) || ['Page.navigate','Page.reload','Page.navigateToHistoryEntry','Page.captureScreenshot'].includes(method);
      const pending: PendingCall = { sessionId, blockedByDialog, resolve, reject, arm };
      if (!sessionId || !blockedByDialog || !this.dialogSessions.has(sessionId)) pending.timer = arm();
      this.pending.set(id, pending);
      this.socket!.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }), error => { if (error) this.fail(error); });
    });
  }
  private dialogState(sessionId: string, opened: boolean) {
    if (opened) this.dialogSessions.add(sessionId); else this.dialogSessions.delete(sessionId);
    for (const request of this.pending.values()) {
      if (request.sessionId !== sessionId || !request.blockedByDialog) continue;
      if (opened) { clearTimeout(request.timer); request.timer = undefined; }
      else if (!request.timer) request.timer = request.arm();
    }
  }
  private fail(error: Error) {
    if (this.failure) return;
    this.failure = error; clearInterval(this.heartbeat);
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
    this.pending.clear(); this.socket?.terminate(); this.events.closed(error);
  }
  close() { this.fail(new Error('Chrome 连接已由本机断开')); }
}
