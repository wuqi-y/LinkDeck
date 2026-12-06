import { AGENT_LEASE_OPERATIONS } from '../shared/agents.ts';
import { randomUUID } from 'node:crypto';
import { MAX_FRAME_BYTES, parseMessage, requireId, requireString, validateInput, validateScreen, validateScroll, validateScrollbackPage, validateScrollbackRequest, validateSessions } from '../shared/protocol.ts';
import { agentCatalog, checkAgentCall, providerId } from '../shared/agents.ts';
import type { AgentCatalog } from '../shared/agents.ts';
import { legacyCapabilities } from '../shared/legacy-agy.ts';

interface Socket {
  readyState: number;
  bufferedAmount: number;
  send(value: string): void;
  close(code: number, reason: string): void;
}
interface Device {
  id: string; name: string; socket: Socket; status: string; detail: string;
  sessions: ReturnType<typeof validateSessions>;
  agents: Map<string, AgentCatalog>;
  legacyAgy?: boolean;
}
interface Viewer {
  socket: Socket; authId: string; deviceId: string | null; sessionId: string | null; provider: string | null;
}
interface Pending {
  viewer: Viewer; device: Device; requestId: string; sessionId: string;
  timer: ReturnType<typeof setTimeout>; provider: string;
  responseType: 'input-result' | 'scrollback-result' | 'scroll-result' | 'agent-result' | 'agy-result';
  /** What the device answers with; a legacy `agy-call` is forwarded as `agent-call`, so it can differ from `responseType`. */
  deviceResponse: string;
}

// Nothing is persisted here: reconnect supplies fresh state, never pending writes.
export class Relay {
  devices = new Map<string, Device>();
  viewers = new Set<Viewer>();
  owners = new Map<string, Viewer>();
  pending = new Map<string, Pending>();

  send(socket: Socket, message: unknown): boolean {
    if (socket.readyState !== 1) return false;
    const data = JSON.stringify(message);
    if (Buffer.byteLength(data) > MAX_FRAME_BYTES || socket.bufferedAmount > MAX_FRAME_BYTES) {
      socket.close(1013, '接收速度过慢或消息过大，请重新连接');
      return false;
    }
    socket.send(data);
    return true;
  }

  catalog() {
    return { type: 'catalog', devices: [...this.devices.values()].map(({ id, name, status, detail, sessions, agents }) => {
      const agy = agents.get('agy');
      return { id, name, status, detail, sessions, agents: [...agents.values()],
        // Compatibility projection for existing /agy pages; not a second store.
        ...(agy && { agy: agy.items, chatDetail: agy.detail }) };
    }) };
  }

  broadcastCatalog() {
    const catalog = this.catalog();
    for (const viewer of this.viewers) this.send(viewer.socket, catalog);
  }

  addDevice(socket: Socket, hello: { deviceId: unknown; name: unknown }): Device {
    const id = requireId(hello.deviceId, '设备 ID');
    const name = requireString(hello.name, '设备名', 120);
    const previous = this.devices.get(id);
    if (previous) {
      this.removeDevice(previous);
      previous.socket.close(4000, '设备已从新的连接重新接入');
    }
    if (this.devices.size >= 16) throw new Error('设备数已达上限');
    const device: Device = { id, name, socket, status: 'connecting', detail: '', sessions: [], agents: new Map() };
    this.devices.set(id, device);
    this.send(socket, { type: 'registered' });
    this.broadcastCatalog();
    return device;
  }

  removeDevice(device: Device) {
    if (this.devices.get(device.id) !== device) return;
    this.devices.delete(device.id);
    for (const viewer of this.viewers) if (viewer.deviceId === device.id) this.detach(viewer, '宿主已离线，等待重新连接');
    for (const [id, request] of this.pending) if (request.device === device) this.finish(id, '宿主断开，输入结果未知；请查看原会话后再决定是否重试');
    this.broadcastCatalog();
  }

  addViewer(socket: Socket, authId: string): Viewer {
    if (this.viewers.size >= 32) throw new Error('Web 连接数已达上限');
    const viewer: Viewer = { socket, authId, deviceId: null, sessionId: null, provider: null };
    this.viewers.add(viewer);
    this.send(socket, this.catalog());
    return viewer;
  }

  removeViewer(viewer: Viewer) {
    this.detach(viewer);
    this.viewers.delete(viewer);
    for (const [id, request] of this.pending) if (request.viewer === viewer) {
      clearTimeout(request.timer);
      this.pending.delete(id);
    }
  }

  key(viewer: Viewer) { return JSON.stringify([viewer.deviceId, viewer.provider, viewer.sessionId]); }

  syncWatches(deviceId: string) {
    const device = this.devices.get(deviceId);
    if (!device) return;
    const ids = [...new Set([...this.viewers].filter(v => v.deviceId === deviceId && v.provider === 'terminal' && v.sessionId).map(v => v.sessionId))];
    this.send(device.socket, { type: 'watch', sessionIds: ids });
  }

  broadcastControl(key: string) {
    const owner = this.owners.get(key);
    for (const viewer of this.viewers) if (this.key(viewer) === key) this.send(viewer.socket, {
      type: 'control', deviceId: viewer.deviceId, provider: viewer.provider, sessionId: viewer.sessionId,
      owned: owner === viewer, busy: Boolean(owner && owner !== viewer),
    });
  }

  detach(viewer: Viewer, reason?: string) {
    const key = this.key(viewer), deviceId = viewer.deviceId;
    if (this.owners.get(key) === viewer) this.owners.delete(key);
    if (viewer.provider && viewer.provider !== 'terminal') {
      for (const [id, req] of this.pending) if (req.viewer === viewer && req.provider !== 'terminal') {
        this.finish(id, '共享入口已断开，执行结果未知；请在本机确认');
      }
    }
    viewer.deviceId = viewer.sessionId = viewer.provider = null;
    this.broadcastControl(key);
    if (deviceId) this.syncWatches(deviceId);
    if (reason) this.send(viewer.socket, { type: 'detached', reason });
  }

  handleViewer(viewer: Viewer, raw: string) {
    const message = parseMessage(raw);
    if (message.type === 'list') { this.send(viewer.socket, this.catalog()); return; }
    if (message.type === 'attach') {
      const device = this.devices.get(requireId(message.deviceId, '设备 ID'));
      const sessionId = requireId(message.sessionId, '会话 ID');
      const provider = message.provider == null || message.provider === 'terminal' ? 'terminal' : providerId(message.provider);
      const available = provider === 'terminal'
        ? device?.status === 'ready' && device.sessions.some(s => s.id === sessionId)
        : device?.agents.get(provider)?.items.some(s => s.id === sessionId);
      if (!device || !available) throw new Error('会话不可用');
      this.detach(viewer);
      Object.assign(viewer, { provider, deviceId: device.id, sessionId });
      this.send(viewer.socket, { type: 'attached', deviceId: device.id, provider, sessionId });
      this.broadcastControl(this.key(viewer));
      this.syncWatches(device.id);
      return;
    }
    if (message.type === 'detach') { this.detach(viewer); return; }
    const device = this.devices.get(viewer.deviceId!);
    const provider = viewer.provider;
    const agent = provider !== 'terminal';
    if (!device || !provider || (!agent && device.status !== 'ready') || !viewer.sessionId) throw new Error('请先连接一个可用会话');
    const key = this.key(viewer);
    if (message.type === 'control') {
      if (agent && (message.deviceId !== viewer.deviceId || message.sessionId !== viewer.sessionId || (message.provider !== undefined && message.provider !== provider))) throw new Error('共享入口已改变');
      if (typeof message.acquire !== 'boolean') throw new Error('控制请求无效');
      if (message.acquire) {
        if (this.owners.has(key) && this.owners.get(key) !== viewer) throw new Error('另一个页面正在控制此会话');
        this.owners.set(key, viewer);
      } else if (this.owners.get(key) === viewer) this.owners.delete(key);
      this.broadcastControl(key);
      return;
    }
    let command: Record<string, unknown>, write: boolean;
    const legacy = message.type === 'agy-call' && provider === 'agy';
    if (agent && (message.type === 'agent-call' || legacy)) {
      const item = device.agents.get(provider)?.items.find(s => s.id === viewer.sessionId);
      if (!item || message.sessionId !== item.id || message.deviceId !== device.id || (!legacy && message.provider !== provider)) throw new Error('共享入口已改变');
      write = checkAgentCall(item, message.op, message.args);
      command = { type: device.legacyAgy && provider === 'agy' ? 'agy-call' : 'agent-call', provider, op: message.op, args: message.args || {} };
    } else if (!agent && message.type === 'input') {
      write = true;
      command = { type: 'input', text: validateInput(message.text) };
    } else if (!agent && message.type === 'scrollback') {
      // Reading older rows is a view operation; it needs no input control.
      write = false;
      command = { type: 'scrollback', before: validateScrollbackRequest(message.before) };
    } else if (!agent && message.type === 'scroll') {
      // Scrolling a full-screen program is navigation, like the wheel in iTerm2.
      // It needs no lease, but never interferes with another page's input.
      const owner = this.owners.get(key);
      if (owner && owner !== viewer) throw new Error('另一个页面正在控制此会话');
      write = false;
      command = { type: 'scroll', ...validateScroll(message) };
    } else throw new Error('未知的 Web 消息');
    const requestId = requireId(message.requestId, '请求 ID');
    const requests = [...this.pending.values()].filter(r => r.viewer === viewer);
    if (requests.length >= 32) throw new Error('输入过快，请等待前一条结果');
    if (requests.some(r => r.requestId === requestId)) throw new Error('重复的输入请求');
    if (write && this.owners.get(key) !== viewer) {
      if (!agent || !AGENT_LEASE_OPERATIONS.includes(String(command.op)) || message.acquire !== true || this.owners.has(key)) throw new Error('当前页面没有输入控制权');
      this.owners.set(key, viewer);
      this.broadcastControl(key);
    }
    const id = randomUUID();
    const timer = setTimeout(() => this.finish(id, '确认超时，执行结果未知；请查看原会话'), agent ? 190_000 : 10_000);
    timer.unref?.();
    const deviceResponse = `${String(command.type).replace(/-call$/, '')}-result`;
    const responseType = legacy ? 'agy-result' : deviceResponse as Pending['responseType'];
    this.pending.set(id, { viewer, device, requestId, sessionId: viewer.sessionId, timer, provider, responseType, deviceResponse });
    if (!this.send(device.socket, { ...command, requestId: id, sessionId: viewer.sessionId })) this.finish(id, '宿主连接不可用，输入未发送');
  }

  finish(id: string, error?: string | null, value?: unknown) {
    const request = this.pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(id);
    this.send(request.viewer.socket, { type: request.responseType, provider: request.provider, requestId: request.requestId, error: error || null, value });
  }

  handleDevice(device: Device, raw: string) {
    if (this.devices.get(device.id) !== device) throw new Error('设备连接已过期');
    const message = parseMessage(raw);
    if (message.type === 'agent-catalog' || message.type === 'agy-catalog') {
      const legacy = message.type === 'agy-catalog';
      const provider = legacy ? 'agy' : providerId(message.provider);
      if (!device.agents.has(provider) && device.agents.size >= 8) throw new Error('Agent 数已达上限');
      if (legacy && !Array.isArray(message.items)) throw new Error('Agent 目录格式无效');
      const items = agentCatalog(legacy ? message.items.map((item: Record<string, unknown>) => ({ ...item, operations: legacyCapabilities(item as never) })) : message.items);
      const detail = requireString(legacy ? message.chatDetail ?? '' : message.detail ?? '', '会话状态', 800, 0);
      const name = legacy ? 'Antigravity' : requireString(message.name, 'Agent 名称', 80);
      const previous = device.agents.get(provider);
      device.agents.set(provider, { id: provider, name, items, detail });
      // Reject the sender's catalog transaction before broadcasting. A large
      // provider must not disconnect every viewer or silently hide other agents.
      if (Buffer.byteLength(JSON.stringify(this.catalog())) > MAX_FRAME_BYTES - 4096) {
        if (previous) device.agents.set(provider, previous); else device.agents.delete(provider);
        throw new Error('共享目录超过传输上限，请减少共享项目');
      }
      if (provider === 'agy') device.legacyAgy = legacy;
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === provider && !items.some(s => s.id === viewer.sessionId)) this.detach(viewer, '共享入口已关闭');
      this.broadcastCatalog();
    } else if (message.type === 'sessions') {
      device.sessions = validateSessions(message.sessions);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'terminal' && !device.sessions.some(s => s.id === viewer.sessionId)) this.detach(viewer, '此 iTerm2 会话已关闭');
      this.broadcastCatalog();
    } else if (message.type === 'status') {
      if (!['connecting', 'ready', 'error'].includes(message.status)) throw new Error('宿主状态无效');
      device.status = message.status;
      device.detail = requireString(message.detail ?? '', '状态说明', 1000, 0);
      if (device.status !== 'ready') {
        device.sessions = [];
        for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'terminal') this.detach(viewer, device.detail || 'iTerm2 尚未就绪');
      }
      this.broadcastCatalog();
    } else if (message.type === 'screen') {
      const screen = validateScreen(message);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'terminal' && viewer.sessionId === screen.sessionId) this.send(viewer.socket, { ...screen, deviceId: device.id });
    } else if (['input-result', 'scrollback-result', 'scroll-result', 'agy-result', 'agent-result'].includes(message.type)) {
      const id = requireId(message.requestId, '请求 ID');
      const error = message.error == null ? null : requireString(message.error, '输入错误', 1000);
      const terminal = ['input-result', 'scrollback-result', 'scroll-result'].includes(message.type);
      const provider = terminal ? 'terminal' : message.type === 'agy-result' ? 'agy' : providerId(message.provider);
      const pending = this.pending.get(id);
      if (pending?.device !== device || pending.provider !== provider || pending.deviceResponse !== message.type) return;
      const value = message.type === 'scrollback-result' ? (error ? undefined : validateScrollbackPage(message.value))
        : terminal ? undefined : message.value;
      this.finish(id, error, value);
    } else if (message.type === 'session-error') {
      const sessionId = requireId(message.sessionId, '会话 ID');
      const error = requireString(message.error, '会话错误', 1000);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'terminal' && viewer.sessionId === sessionId) this.detach(viewer, error);
      device.sessions = device.sessions.filter(session => session.id !== sessionId);
      this.broadcastCatalog();
    } else throw new Error('未知的宿主消息');
  }

  close() {
    for (const request of this.pending.values()) clearTimeout(request.timer);
    this.pending.clear();
    for (const viewer of this.viewers) viewer.socket.close(1001, 'Server 正在关闭');
    for (const device of this.devices.values()) device.socket.close(1001, 'Server 正在关闭');
  }
}
