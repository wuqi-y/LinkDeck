import { randomUUID } from 'node:crypto';
import { MAX_FRAME_BYTES, parseMessage, requireId, requireString, validateInput, validateScreen, validateSessions } from '../shared/protocol.mjs';

import { agyCatalog, checkAgyCall } from '../shared/agy.mjs';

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
    return { type: 'catalog', devices: [...this.devices.values()].map(({ id, name, status, detail, sessions, agy, chatDetail }) => ({ id, name, status, detail, sessions, ...(agy && { agy, chatDetail }) })) };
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

  key(viewer) { return `${viewer.deviceId}/${viewer.provider || 'terminal'}/${viewer.sessionId}`; }

  syncWatches(deviceId) {
    const device = this.devices.get(deviceId);
    if (!device) return;
    const ids = [...new Set([...this.viewers].filter(v => v.deviceId === deviceId && v.provider !== 'agy' && v.sessionId).map(v => v.sessionId))];
    this.send(device.socket, { type: 'watch', sessionIds: ids });
  }

  broadcastControl(key) {
    const owner = this.owners.get(key);
    for (const viewer of this.viewers) if (this.key(viewer) === key) {
      this.send(viewer.socket, { type: 'control', deviceId: viewer.deviceId, sessionId: viewer.sessionId, owned: owner === viewer, busy: Boolean(owner && owner !== viewer) });
    }
  }

  detach(viewer, reason) {
    const key = this.key(viewer), deviceId = viewer.deviceId;
    if (this.owners.get(key) === viewer) this.owners.delete(key);
    if (viewer.provider === 'agy') {
      // A revoked subscription must not receive a late history page or plugin result.
      for (const [id, req] of this.pending) if (req.viewer === viewer && req.agy) {
        this.finish(id, '共享入口已断开，已执行的操作请在本机确认');
      }
    }
    viewer.deviceId = null;
    viewer.sessionId = null;
    viewer.provider = null;
    this.broadcastControl(key);
    if (deviceId) this.syncWatches(deviceId);
    if (reason) this.send(viewer.socket, { type: 'detached', reason });
  }

  handleViewer(viewer, raw) {
    const message = parseMessage(raw);
    if (message.type === 'list') { this.send(viewer.socket, this.catalog()); return; }
    if (message.type === 'attach') {
      const device = this.devices.get(requireId(message.deviceId, '设备 ID'));
      const sessionId = requireId(message.sessionId, '会话 ID');
      const agy = message.provider === 'agy';
      if (!(agy ? device?.agy?.some(s => s.id === sessionId) : device?.status === 'ready' && device.sessions.some(s => s.id === sessionId))) throw new Error('会话不可用');
      this.detach(viewer);
      viewer.provider = agy ? 'agy' : 'terminal';
      viewer.deviceId = device.id;
      viewer.sessionId = sessionId;
      this.send(viewer.socket, { type: 'attached', deviceId: device.id, sessionId });
      this.broadcastControl(this.key(viewer));
      this.syncWatches(device.id);
      return;
    }
    if (message.type === 'detach') { this.detach(viewer); return; }
    const device = this.devices.get(viewer.deviceId);
    const agy = viewer.provider === 'agy';
    if (!device || (!agy && device.status !== 'ready') || !viewer.sessionId) throw new Error('请先连接一个可用会话');
    const key = this.key(viewer);
    if (message.type === 'control') {
      if (agy && (message.deviceId !== viewer.deviceId || message.sessionId !== viewer.sessionId)) throw new Error('共享入口已改变');
      if (typeof message.acquire !== 'boolean') throw new Error('控制请求无效');
      if (message.acquire) {
        if (this.owners.has(key) && this.owners.get(key) !== viewer) throw new Error('另一个页面正在控制此会话');
        this.owners.set(key, viewer);
      } else if (this.owners.get(key) === viewer) this.owners.delete(key);
      this.broadcastControl(key);
      return;
    }
    let command, write;
    if (agy && message.type === 'agy-call') {
      const item = device.agy?.find(s => s.id === viewer.sessionId);
      if (!item || message.sessionId !== item.id || message.deviceId !== device.id) throw new Error('共享入口已改变');
      write = checkAgyCall(item, message.op, message.args);
      command = { type: 'agy-call', op: message.op, args: message.args || {} };
    } else if (!agy && message.type === 'input') {
      write = true;
      command = { type: 'input', text: validateInput(message.text) };
    } else throw new Error('未知的 Web 消息');
    const requestId = requireId(message.requestId, '请求 ID');
    if ([...this.pending.values()].filter(r => r.viewer === viewer).length >= 32) throw new Error('输入过快，请等待前一条结果');
    if ([...this.pending.values()].some(r => r.viewer === viewer && r.requestId === requestId)) throw new Error('重复的输入请求');
    if (write && this.owners.get(key) !== viewer) {
      // Typing in a chat acquires the same exclusive lease as the explicit control button.
      if (!agy || !['message', 'create', 'stop', 'dequeue'].includes(command.op) || message.acquire !== true || this.owners.has(key)) {
        throw new Error('当前页面没有输入控制权');
      }
      this.owners.set(key, viewer);
      this.broadcastControl(key);
    }
    const id = randomUUID();
    const timer = setTimeout(() => this.finish(id, '确认超时，执行结果未知；请查看原会话'), agy ? 190_000 : 10_000);
    timer.unref?.();
    this.pending.set(id, { viewer, device, requestId, sessionId: viewer.sessionId, timer, agy });
    if (!this.send(device.socket, { ...command, requestId: id, sessionId: viewer.sessionId })) {
      this.finish(id, '宿主连接不可用，输入未发送');
    }
  }

  finish(id, error, value) {
    const request = this.pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(id);
    this.send(request.viewer.socket, { type: request.agy ? 'agy-result' : 'input-result', requestId: request.requestId, error: error || null, value });
  }

  handleDevice(device, raw) {
    if (this.devices.get(device.id) !== device) throw new Error('设备连接已过期');
    const message = parseMessage(raw);
    if (message.type === 'agy-catalog') {
      device.agy = agyCatalog(message.items);
      device.chatDetail = requireString(message.chatDetail ?? '', '会话状态', 800, 0);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'agy' && !device.agy.some(s => s.id === viewer.sessionId)) {
        this.detach(viewer, '共享入口已关闭');
      }
      this.broadcastCatalog();
    } else if (message.type === 'sessions') {
      const sessions = validateSessions(message.sessions);
      device.sessions = sessions;
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider !== 'agy' && !sessions.some(s => s.id === viewer.sessionId)) {
        this.detach(viewer, '此 iTerm2 会话已关闭');
      }
      this.broadcastCatalog();
    } else if (message.type === 'status') {
      if (!['connecting', 'ready', 'error'].includes(message.status)) throw new Error('宿主状态无效');
      device.status = message.status;
      device.detail = requireString(message.detail ?? '', '状态说明', 1000, 0);
      if (device.status !== 'ready') {
        device.sessions = [];
        for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider !== 'agy') this.detach(viewer, device.detail || 'iTerm2 尚未就绪');
      }
      this.broadcastCatalog();
    } else if (message.type === 'screen') {
      const screen = validateScreen(message);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider !== 'agy' && viewer.sessionId === screen.sessionId) {
        this.send(viewer.socket, { ...screen, deviceId: device.id });
      }
    } else if (message.type === 'input-result' || message.type === 'agy-result') {
      const id = requireId(message.requestId, '请求 ID');
      const error = message.error == null ? null : requireString(message.error, '输入错误', 1000);
      const pending = this.pending.get(id);
      if (pending?.device === device && pending.agy === (message.type === 'agy-result')) this.finish(id, error, pending.agy ? message.value : undefined);
    } else if (message.type === 'session-error') {
      const sessionId = requireId(message.sessionId, '会话 ID');
      const error = requireString(message.error, '会话错误', 1000);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider !== 'agy' && viewer.sessionId === sessionId) {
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
