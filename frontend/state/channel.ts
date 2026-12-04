import { createStore } from 'zustand/vanilla';
import { errorMessage } from '../../shared/errors.ts';

export interface ChannelState {
  authenticated: boolean | null;
  connection: 'offline' | 'connecting' | 'online';
  error: string;
}
export type WireMessage = Record<string, unknown> & { type: string };
export type WireSocket = Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'onopen' | 'onmessage' | 'onclose' | 'send' | 'close'>;
export interface ChannelEnvironment {
  socket(): WireSocket;
  request(path: string, options?: RequestInit): Promise<Response>;
}
export const browserEnvironment: ChannelEnvironment = {
  socket() {
    const url = new URL('/connect/web', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return new WebSocket(url);
  },
  request: (path, options) => fetch(path, options),
};

export class RequestTimeoutError extends Error {
  constructor() { super('确认超时，执行结果未知；请在本机确认，操作不会自动重发'); }
}

/** Own all transport resources here. Unmount, logout and reconnect invalidate old callbacks and writes. */
export function createChannel(env: ChannelEnvironment = browserEnvironment) {
  const store = createStore<ChannelState>(() => ({ authenticated: null, connection: 'offline', error: '' }));
  const listeners = new Set<(message: WireMessage) => void>();
  let socket: WireSocket | null = null, running = false, generation = 0, attempt = 0, sequence = 0;
  let authRevision = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<string, { type: string; provider?: string; resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const failPending = (reason: string) => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error(reason)); }
    pending.clear();
  };
  const close = () => {
    clearTimeout(retry); generation++;
    if (socket) { socket.onclose = socket.onopen = socket.onmessage = null; socket.close(); socket = null; }
    failPending('连接已关闭，执行结果未知；请查看原会话，操作不会自动重发');
  };
  const send = (message: unknown) => {
    if (!socket || socket.readyState !== 1) throw new Error('连接已断开，请等待重连');
    if (socket.bufferedAmount > 64 * 1024) throw new Error('连接繁忙，消息未发送');
    socket.send(JSON.stringify(message));
  };
  const connect = async () => {
    if (!running) return;
    close(); const current = generation;
    store.setState({ connection: 'connecting' });
    try {
      const response = await env.request('/api/session');
      if (!response.ok) throw new Error('无法读取登录状态');
      const session = await response.json();
      if (!running || generation !== current) return;
      store.setState({ authenticated: session.authenticated === true });
      if (!session.authenticated) { store.setState({ connection: 'offline' }); return; }
      const channel = env.socket(); socket = channel;
      channel.onopen = () => { if (generation === current) { attempt = 0; store.setState({ connection: 'online', error: '' }); } };
      channel.onmessage = event => {
        if (generation !== current) return;
        try {
          const message = JSON.parse(String(event.data)) as WireMessage;
          if (!message || typeof message !== 'object' || typeof message.type !== 'string') throw new Error('消息格式无效');
          const request = pending.get(String(message.requestId));
          if (request && request.type === message.type && (!request.provider || message.provider === undefined || message.provider === request.provider)) {
            pending.delete(String(message.requestId)); clearTimeout(request.timer);
            if (message.error) request.reject(new Error(String(message.error))); else request.resolve(message.value);
          }
          for (const listener of listeners) listener(message);
        } catch (error) { store.setState({ error: `接收数据失败：${errorMessage(error)}` }); channel.close(1002, '协议错误'); }
      };
      channel.onclose = event => {
        if (generation !== current) return;
        failPending('连接断开，执行结果未知；请查看原会话，操作不会自动重发');
        store.setState({ connection: 'offline', error: '连接已断开，屏幕可能已过期。正在等待重连。' });
        if (event.code === 4001) { store.setState({ authenticated: false, error: '登录已过期，请重新输入 Web 访问密钥' }); return; }
        if (running) retry = setTimeout(() => void connect(), Math.min(15000, 1000 * 2 ** Math.min(attempt++, 4)));
      };
    } catch (error) {
      if (!running || generation !== current) return;
      store.setState({ connection: 'offline', error: errorMessage(error) });
      retry = setTimeout(() => void connect(), 2500);
    }
  };
  return {
    store, send, failPending,
    subscribe(listener: (message: WireMessage) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start() { if (running) return; running = true; void connect(); },
    stop() { authRevision++; running = false; close(); store.setState({ connection: 'offline' }); },
    reconnect() { if (running && socket?.readyState !== 1) void connect(); },
    async login(token: string) {
      const revision = ++authRevision;
      const response = await env.request('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
      const result = await response.json();
      if (revision !== authRevision) return;
      if (!response.ok) throw new Error(result.error || '登录失败');
      running = true; await connect();
    },
    async logout() {
      const revision = ++authRevision;
      const response = await env.request('/api/logout', { method: 'POST' });
      if (revision !== authRevision) return;
      if (!response.ok) throw new Error('退出失败，请检查网络');
      running = false; close(); store.setState({ connection: 'offline', authenticated: false, error: '' });
    },
    call<T = unknown>(type: string, payload: Record<string, unknown>, responseType: string, timeout = 195000, limit = 24): Promise<T> {
      if (pending.size >= limit) throw new Error('请等待前面的请求确认');
      const requestId = `request-${++sequence}`;
      let resolveRequest!: (value: T) => void, rejectRequest!: (error: Error) => void;
      const result = new Promise<T>((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
      const timer = setTimeout(() => { pending.delete(requestId); rejectRequest(new RequestTimeoutError()); }, timeout);
      pending.set(requestId, { type: responseType, provider: typeof payload.provider === 'string' ? payload.provider : undefined,
        resolve: value => resolveRequest(value as T), reject: rejectRequest, timer });
      // Register before sending, but throw send failures synchronously so a draft
      // is cleared only after the transport has accepted the frame.
      try { send({ ...payload, type, requestId }); }
      catch (error) { clearTimeout(timer); pending.delete(requestId); throw error; }
      return result;
    },
  };
}
export type Channel = ReturnType<typeof createChannel>;
