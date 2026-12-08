import { createStore } from 'zustand/vanilla';
import { errorMessage } from '../../shared/errors.ts';
import type { DeviceAuthStatus, DeviceCredential } from '../../shared/device-auth.ts';
import { vault, type Vault } from './devices.ts';
import { browserIdentity } from './browser.ts';
import type { BrowserIdentity } from '../../shared/web-access.ts';

export interface DeviceAuth { status: DeviceAuthStatus; name?: string; reason?: string; supportsITerm2?: boolean }
export interface ChannelState {
  /**
   * false when this channel holds no device password, or every one it holds
   * was refused; true otherwise (including while a device is offline).
   */
  authenticated: boolean | null;
  connection: 'offline' | 'connecting' | 'online';
  error: string;
  /** Latest Server answer for each device this channel asked about. */
  auth: Record<string, DeviceAuth>;
}
export type WireMessage = Record<string, unknown> & { type: string };
export type WireSocket = Pick<WebSocket, 'readyState' | 'bufferedAmount' | 'onopen' | 'onmessage' | 'onclose' | 'send' | 'close'>;
export interface ChannelEnvironment {
  socket(): WireSocket;
  /** Device IDs and passwords to prove right after the socket opens. */
  credentials(): DeviceCredential[];
  /**
   * Only checks passwords: the Server sends no catalog and device owners do not
   * see this page as a remote session. Used by the device list.
   */
  probe?: boolean;
  /** Sent with every password check; device owners see it and can block it. */
  browser?: () => BrowserIdentity;
}
function relaySocket() {
  const url = new URL('/connect/web', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(url);
}
/** Workspace pages see only the device chosen on the home page. */
export const browserEnvironment: ChannelEnvironment = { socket: relaySocket, credentials: () => vault.credentials('active') };
/** The home page checks every saved device to show which are reachable. */
export const homeEnvironment: ChannelEnvironment = { socket: relaySocket, credentials: () => vault.credentials('all'), probe: true };
/** Answers that need the user to act; the device will not be shown until then. */
export const refused = (status?: DeviceAuthStatus) => status === 'denied' || status === 'locked' || status === 'kicked' || status === 'blocked';

export class RequestTimeoutError extends Error {
  constructor() { super('确认超时，执行结果未知；请在本机确认，操作不会自动重发'); }
}

/** Own all transport resources here. Unmount, device switches and reconnects invalidate old callbacks and writes. */
export function createChannel(env: ChannelEnvironment = browserEnvironment, devices: Pick<Vault, 'updateInfo'> = vault) {
  const store = createStore<ChannelState>(() => ({ authenticated: null, connection: 'offline', error: '', auth: {} }));
  const listeners = new Set<(message: WireMessage) => void>();
  let socket: WireSocket | null = null, running = false, generation = 0, attempt = 0, sequence = 0;
  let credentials: DeviceCredential[] = [];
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
  const summarize = (auth: Record<string, DeviceAuth>) =>
    credentials.length > 0 && !credentials.every(({ deviceId }) => refused(auth[deviceId]?.status));
  const authenticate = () => {
    const auth = Object.fromEntries(credentials.map(({ deviceId }) => [deviceId, { ...store.getState().auth[deviceId], status: 'checking' as const }]));
    store.setState({ auth, authenticated: summarize(auth) });
    send({ type: 'auth', devices: credentials, browser: (env.browser ?? browserIdentity)(), ...(env.probe && { probe: true }) });
  };
  const connect = async () => {
    if (!running) return;
    close(); const current = generation;
    credentials = env.credentials();
    if (!credentials.length) { store.setState({ authenticated: false, connection: 'offline', auth: {} }); return; }
    store.setState({ connection: 'connecting', authenticated: summarize(store.getState().auth) });
    try {
      const channel = env.socket(); socket = channel;
      channel.onopen = () => {
        if (generation !== current) return;
        attempt = 0; store.setState({ connection: 'online', error: '' });
        // Passwords travel only inside the socket (WSS in production), never in a URL or cookie.
        try { authenticate(); } catch (error) { store.setState({ error: errorMessage(error) }); }
      };
      channel.onmessage = event => {
        if (generation !== current) return;
        try {
          const message = JSON.parse(String(event.data)) as WireMessage;
          if (!message || typeof message !== 'object' || typeof message.type !== 'string') throw new Error('消息格式无效');
          if (message.type === 'auth-result') {
            const deviceId = String(message.deviceId);
            if (!credentials.some(item => item.deviceId === deviceId)) return;
            const entry: DeviceAuth = { status: message.status as DeviceAuthStatus,
              ...(typeof message.name === 'string' && { name: message.name }), ...(typeof message.reason === 'string' && { reason: message.reason }),
              ...(message.status === 'ok' && typeof message.supportsITerm2 === 'boolean' && { supportsITerm2: message.supportsITerm2 }) };
            const auth = { ...store.getState().auth, [deviceId]: { ...store.getState().auth[deviceId], ...entry } };
            store.setState({ auth, authenticated: summarize(auth) });
            if (entry.status === 'ok') devices.updateInfo(deviceId, entry);
            return;
          }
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
        store.setState({ connection: 'offline', error: event.code === 1000 ? '' : '连接已断开，屏幕可能已过期。正在等待重连。' });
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
    stop() { running = false; close(); store.setState({ connection: 'offline' }); },
    reconnect() { if (running && socket?.readyState !== 1) void connect(); },
    /** A fresh socket for a different device, so nothing from the previous one leaks into the page. */
    restart() { if (running) void connect(); },
    /**
     * Proves the current credentials again, e.g. after a device was added,
     * removed or switched. An open socket keeps running; the Server replaces the
     * page's device set and drops access to devices left out.
     */
    refresh() {
      if (!running) return;
      const next = env.credentials();
      if (!next.length || socket?.readyState !== 1) { void connect(); return; }
      credentials = next;
      try { authenticate(); } catch { void connect(); }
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
