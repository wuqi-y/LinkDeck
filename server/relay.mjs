import { randomUUID } from 'node:crypto';
import { MAX_FRAME_BYTES, parseMessage, requireId, requireString, validateInput, validateScreen, validateSessions } from '../shared/protocol.mjs';

// Nothing is persisted here: the host owns the sessions and reconnect supplies fresh state.
export class Relay {
  constructor() {
    this.devices = new Map();
    this.viewers = new Set();
    this.owners = new Map();
    this.pending = new Map();
  }

  send(socket, message) {
    if (socket.readyState !== 1) return false;
    if (socket.bufferedAmount > MAX_FRAME_BYTES) {
      socket.close(1013, '接收速度过慢，请重新连接');
      return false;
    }
    socket.send(JSON.stringify(message));
    return true;
  }

  catalog() {
    return { type: 'catalog', devices: [...this.devices.values()].map(({ id, name, status, detail, sessions }) => ({ id, name, status, detail, sessions })) };
  }

  broadcastCatalog() {
    const catalog = this.catalog();
    for (const viewer of this.viewers) this.send(viewer.socket, catalog);
  }

  addDevice(socket, hello) {
    const id = requireId(hello.deviceId, '设备 ID');
    const name = requireString(hello.name, '设备名', 120);
    const previous = this.devices.get(id);
    if (previous) {
      // A sleeping Mac can reconnect before the old TCP connection times out.
      // The authenticated replacement owns this ID; stale callbacks cannot remove it.
      this.removeDevice(previous);
      previous.socket.close(4000, '设备已从新的连接重新接入');
    }
    if (this.devices.size >= 16) throw new Error('设备数已达上限');
    const device = { id, name, socket, status: 'connecting', detail: '', sessions: [] };
    this.devices.set(id, device);
    this.send(socket, { type: 'registered' });
    this.broadcastCatalog();
    return device;
  }

  removeDevice(device) {
    if (this.devices.get(device.id) !== device) return;
    this.devices.delete(device.id);
    for (const viewer of this.viewers) {
      if (viewer.deviceId === device.id) this.detach(viewer, '宿主已离线，等待重新连接');
    }
    for (const [id, request] of this.pending) {
      if (request.device === device) this.finish(id, '宿主断开，输入结果未知；请查看终端后再决定是否重试');
    }
    this.broadcastCatalog();
  }

  addViewer(socket, authId) {
    if (this.viewers.size >= 32) throw new Error('Web 连接数已达上限');
    const viewer = { socket, authId, deviceId: null, sessionId: null };
    this.viewers.add(viewer);
    this.send(socket, this.catalog());
    return viewer;
  }

  removeViewer(viewer) {
    this.detach(viewer);
    this.viewers.delete(viewer);
    // An already dispatched input is never repeated or reassigned to another browser.
    for (const [id, request] of this.pending) if (request.viewer === viewer) {
      clearTimeout(request.timer);
      this.pending.delete(id);
    }
  }

  key(viewer) { return `${viewer.deviceId}/${viewer.sessionId}`; }

  syncWatches(deviceId) {
    const device = this.devices.get(deviceId);
    if (!device) return;
    const ids = [...new Set([...this.viewers].filter(v => v.deviceId === deviceId && v.sessionId).map(v => v.sessionId))];
    this.send(device.socket, { type: 'watch', sessionIds: ids });
  }

  broadcastControl(key) {
    const owner = this.owners.get(key);
    for (const viewer of this.viewers) if (this.key(viewer) === key) {
      this.send(viewer.socket, { type: 'control', owned: owner === viewer, busy: Boolean(owner && owner !== viewer) });
    }
  }

  detach(viewer, reason) {
    const key = this.key(viewer), deviceId = viewer.deviceId;
    if (this.owners.get(key) === viewer) this.owners.delete(key);
    viewer.deviceId = null;
    viewer.sessionId = null;
    this.broadcastControl(key);
    if (deviceId) this.syncWatches(deviceId);
    if (reason) this.send(viewer.socket, { type: 'detached', reason });
  }

  handleViewer(viewer, raw) {
    const message = parseMessage(raw);
    if (message.type === 'attach') {
      const device = this.devices.get(requireId(message.deviceId, '设备 ID'));
      const sessionId = requireId(message.sessionId, '会话 ID');
      if (!device || device.status !== 'ready' || !device.sessions.some(s => s.id === sessionId)) throw new Error('会话不可用');
      this.detach(viewer);
      viewer.deviceId = device.id;
      viewer.sessionId = sessionId;
      this.send(viewer.socket, { type: 'attached', deviceId: device.id, sessionId });
      this.broadcastControl(this.key(viewer));
      this.syncWatches(device.id);
      return;
    }
    if (message.type === 'detach') { this.detach(viewer); return; }
    const device = this.devices.get(viewer.deviceId);
    if (!device || device.status !== 'ready' || !viewer.sessionId) throw new Error('请先连接一个可用会话');
    const key = this.key(viewer);
    if (message.type === 'control') {
      if (typeof message.acquire !== 'boolean') throw new Error('控制请求无效');
      if (message.acquire) {
        if (this.owners.has(key) && this.owners.get(key) !== viewer) throw new Error('另一个页面正在控制此会话');
        this.owners.set(key, viewer);
      } else if (this.owners.get(key) === viewer) this.owners.delete(key);
      this.broadcastControl(key);
      return;
    }
    if (message.type !== 'input') throw new Error('未知的 Web 消息');
    if (this.owners.get(key) !== viewer) throw new Error('当前页面没有输入控制权');
    const text = validateInput(message.text), requestId = requireId(message.requestId, '请求 ID');
    if ([...this.pending.values()].filter(r => r.viewer === viewer).length >= 32) throw new Error('输入过快，请等待前一条结果');
    if ([...this.pending.values()].some(r => r.viewer === viewer && r.requestId === requestId)) throw new Error('重复的输入请求');
    const id = randomUUID();
    const timer = setTimeout(() => this.finish(id, '输入确认超时，执行结果未知；请先查看终端'), 10_000);
    timer.unref?.();
    this.pending.set(id, { viewer, device, requestId, sessionId: viewer.sessionId, timer });
    if (!this.send(device.socket, { type: 'input', requestId: id, sessionId: viewer.sessionId, text })) {
      this.finish(id, '宿主连接不可用，输入未发送');
    }
  }

  finish(id, error) {
    const request = this.pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(id);
    this.send(request.viewer.socket, { type: 'input-result', requestId: request.requestId, error: error || null });
  }

  handleDevice(device, raw) {
    if (this.devices.get(device.id) !== device) throw new Error('设备连接已过期');
    const message = parseMessage(raw);
    if (message.type === 'sessions') {
      const sessions = validateSessions(message.sessions);
      device.sessions = sessions;
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && !sessions.some(s => s.id === viewer.sessionId)) {
        this.detach(viewer, '此 iTerm2 会话已关闭');
      }
      this.broadcastCatalog();
    } else if (message.type === 'status') {
      if (!['connecting', 'ready', 'error'].includes(message.status)) throw new Error('宿主状态无效');
      device.status = message.status;
      device.detail = requireString(message.detail ?? '', '状态说明', 1000, 0);
      if (device.status !== 'ready') {
        device.sessions = [];
        for (const viewer of this.viewers) if (viewer.deviceId === device.id) this.detach(viewer, device.detail || 'iTerm2 尚未就绪');
      }
      this.broadcastCatalog();
    } else if (message.type === 'screen') {
      const screen = validateScreen(message);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.sessionId === screen.sessionId) {
        this.send(viewer.socket, { ...screen, deviceId: device.id });
      }
    } else if (message.type === 'input-result') {
      const id = requireId(message.requestId, '请求 ID');
      const error = message.error == null ? null : requireString(message.error, '输入错误', 1000);
      if (this.pending.get(id)?.device === device) this.finish(id, error);
    } else if (message.type === 'session-error') {
      const sessionId = requireId(message.sessionId, '会话 ID');
      const error = requireString(message.error, '会话错误', 1000);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.sessionId === sessionId) {
        this.detach(viewer, error);
      }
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
