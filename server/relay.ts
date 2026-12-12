import { AGENT_LEASE_OPERATIONS } from '../shared/agents.ts';
import { directoryListing, directoryPath } from '../shared/terminal-directories.ts';
import { randomUUID } from 'node:crypto';
import { MAX_FRAME_BYTES, parseMessage, requireId, requireString, terminalKind, validateInput, validateITerm2Status, validateScreen, validateScroll, validateScrollbackPage, validateScrollbackRequest, validateSessions } from '../shared/protocol.ts';
import { isHostedTerminal, type ITerm2Status, type TerminalKind } from '../shared/terminal.ts';
import { agentCatalog, checkAgentCall, providerId } from '../shared/agents.ts';
import type { AgentCatalog } from '../shared/agents.ts';
import { legacyCapabilities } from '../shared/legacy-agy.ts';
import { MAX_AUTH_DEVICES, validateVerifier, type DeviceAuthStatus, type Verifier } from '../shared/device-auth.ts';
import { verifyPassword } from '../shared/device-crypto.ts';
import { AttemptGuard } from './auth.ts';
import { DeviceConflictError, type DeviceRegistry } from './registry.ts';
import { validateBlockRules, validateBrowser, validateBrowserId, type BrowserIdentity, type RemoteWeb } from '../shared/web-access.ts';
import { browserAction, browserCatalog, MAX_BROWSER_WATCHES, type BrowserCatalog, type BrowserWatch, type BrowserFrame } from '../shared/browser.ts';
import { BrowserMedia } from './browser-media.ts';
import { BrowserSites } from './sites.ts';

interface Socket {
  readyState: number;
  bufferedAmount: number;
  send(value: string): void;
  close(code: number, reason: string): void;
}
export interface Device {
  id: string; name: string; socket: Socket; status: string; detail: string;
  /** Unknown until the host announces its terminal type. */
  terminal?: TerminalKind;
  directoryPicker?: boolean;
  iterm2?: ITerm2Status;
  sessions: ReturnType<typeof validateSessions>;
  agents: Map<string, AgentCatalog>;
  legacyAgy?: boolean;
  /** Salted digest of the device password, published by the Client itself. */
  verifier: Verifier;
  /** Browsers the owner blocked, with Server-clock expiry (null: until unblocked). */
  blocks: { browserId: string; fingerprint: string | null; until: number | null }[];
  /** Last list of remote Web pages sent to the device, to skip unchanged reports. */
  reported: string;
  chrome?: BrowserCatalog;
  browserWatches: Map<string, BrowserWatch>;
  browserFrames: Map<string, BrowserFrame>;
}
export interface Viewer {
  socket: Socket; ip: string; ipLocation: string; deviceId: string | null; sessionId: string | null; provider: string | null;
  /** Passwords this page submitted, kept only for the socket's lifetime so an offline device can be verified when it returns. */
  credentials: Map<string, { password: string; proven: boolean }>;
  /** Devices whose password this page proved; the catalog and every attach are limited to them. */
  authorized: Set<string>;
  /** Messages after an `auth` wait for it, so an attach sent right behind it sees the result. */
  authenticating: Promise<void> | null;
  /** Who the page says it is; shown to device owners and matched against their block lists. */
  browser: BrowserIdentity | null;
  /** The device list only checks passwords: it gets no catalog and is not shown to owners as a remote session. */
  probe: boolean;
  since: number;
  browserLease?: string;
  siteAttempt?: object;
}
interface RelayOptions {
  /** Device ID ownership. Without it (unit tests) IDs are not bound to a secret. */
  registry?: DeviceRegistry | null;
  guard?: AttemptGuard;
  verify?: (password: string, verifier: Verifier) => Promise<boolean>;
  locateIp?: (ip: string) => string;
  siteOrigin?: string;
  publicOrigin?: string;
}
interface Pending {
  viewer: Viewer; device: Device; requestId: string; sessionId: string;
  timer: ReturnType<typeof setTimeout>; provider: string;
  responseType: 'input-result' | 'scrollback-result' | 'scroll-result' | 'terminal-create-result' | 'terminal-close-result' | 'terminal-directories-result' | 'agent-result' | 'agy-result' | 'browser-result';
  /** What the device answers with; a legacy `agy-call` is forwarded as `agent-call`, so it can differ from `responseType`. */
  deviceResponse: string;
}

const TERMINAL_RESULTS = ['input-result', 'scrollback-result', 'scroll-result', 'terminal-create-result', 'terminal-close-result', 'terminal-directories-result'];

function supportsITerm2(device: Device) {
  return device.terminal === undefined ? undefined : device.terminal === 'iterm2' || Boolean(device.iterm2);
}

// Only device ID ownership is persisted (by the registry): reconnect supplies
// fresh state, never pending writes.
export class Relay {
  devices = new Map<string, Device>();
  viewers = new Set<Viewer>();
  owners = new Map<string, Viewer>();
  pending = new Map<string, Pending>();
  readonly browserMedia = new BrowserMedia();
  readonly sites: BrowserSites;
  readonly registry: DeviceRegistry | null;
  readonly guard: AttemptGuard;
  private verify: (password: string, verifier: Verifier) => Promise<boolean>;
  private locateIp: (ip: string) => string;

  constructor({ registry = null, guard = new AttemptGuard(), verify = verifyPassword, locateIp = () => '', siteOrigin = '', publicOrigin = '' }: RelayOptions = {}) {
    this.registry = registry; this.guard = guard; this.verify = verify; this.locateIp = locateIp;
    this.sites = new BrowserSites(siteOrigin, publicOrigin, (viewer, reason, siteId) => this.send(viewer.socket, { type: 'browser-site-closed', reason, siteId }));
  }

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

  /** Every device; only for size checks. Viewers receive catalogFor(). */
  catalog(filter: (device: Device) => boolean = () => true) {
    return { type: 'catalog', devices: [...this.devices.values()].filter(filter).map(({ id, name, status, detail, terminal, directoryPicker, iterm2, sessions, agents, chrome }) => {
      const agy = agents.get('agy');
      return { id, name, status, detail, terminal, ...(directoryPicker && { directoryPicker }), ...(iterm2 && { iterm2 }), ...(chrome && { chrome }), sessions, agents: [...agents.values()],
        // Compatibility projection for existing /agy pages; not a second store.
        ...(agy && { agy: agy.items, chatDetail: agy.detail }) };
    }) };
  }

  catalogFor(viewer: Viewer) { return this.catalog(device => viewer.authorized.has(device.id)); }
  sendCatalog(viewer: Viewer) { if (this.viewers.has(viewer)) this.send(viewer.socket, this.catalogFor(viewer)); }

  /** With a device ID, only pages that may see that device are told about its change. */
  broadcastCatalog(deviceId?: string) {
    for (const viewer of this.viewers) if (!deviceId || viewer.authorized.has(deviceId)) this.send(viewer.socket, this.catalogFor(viewer));
  }

  /** The owner's block that applies to this page, if any. */
  blockFor(device: Device, viewer: Viewer) {
    const browser = viewer.browser, now = Date.now();
    if (!browser) return undefined;
    return device.blocks.find(block => (block.until === null || block.until > now)
      && (block.browserId === browser.id || (block.fingerprint !== null && block.fingerprint === browser.fingerprint)));
  }

  /** Ends a page's access to a device on the owner's request; the password must be proved again afterwards. */
  eject(viewer: Viewer, device: Device, status: 'kicked' | 'blocked', until: number | null = null) {
    const visible = viewer.authorized.has(device.id);
    viewer.credentials.delete(device.id);
    const reason = status === 'kicked' ? '设备所有者已断开此浏览器的连接，可重新进入'
      : until === null ? '设备所有者已禁止此浏览器访问该设备'
      : `设备所有者已断开此浏览器的连接，约 ${Math.max(1, Math.ceil((until - Date.now()) / 60_000))} 分钟后可重新连接`;
    this.revoke(viewer, device.id, reason);
    this.authResult(viewer, device.id, status, reason);
    if (visible) this.sendCatalog(viewer);
  }

  /** Browsers currently using the device, grouped so several tabs of one browser are one entry. */
  remoteWebs(device: Device): RemoteWeb[] {
    const webs = new Map<string, { web: RemoteWeb; latest: number }>();
    for (const viewer of this.viewers) {
      if (viewer.probe || !viewer.browser || !viewer.authorized.has(device.id)) continue;
      const { id, fingerprint, info } = viewer.browser;
      const existing = webs.get(id);
      const web: RemoteWeb = existing?.web ?? {
        browserId: id, fingerprint, info, ip: viewer.ip,
        ...(viewer.ipLocation ? { ipLocation: viewer.ipLocation } : {}),
        connections: 0, since: viewer.since, sessions: [],
      };
      let latest = existing?.latest ?? viewer.since;
      web.connections++;
      if (viewer.since < web.since) web.since = viewer.since;
      if (viewer.since >= latest) {
        latest = viewer.since;
        web.ip = viewer.ip;
        if (viewer.ipLocation) web.ipLocation = viewer.ipLocation;
        else delete web.ipLocation;
      }
      if (viewer.deviceId === device.id && viewer.provider && viewer.sessionId && !web.sessions.some(s => s.provider === viewer.provider && s.sessionId === viewer.sessionId)) {
        const terminal = viewer.provider === 'terminal' ? device.sessions.find(s => s.id === viewer.sessionId) : undefined;
        const item = terminal ? undefined : device.agents.get(viewer.provider)?.items.find(s => s.id === viewer.sessionId);
        const tab = viewer.provider === 'browser' || viewer.provider === 'browser-site' ? device.chrome?.tabs.find(t => t.id === viewer.sessionId) : undefined;
        web.sessions.push({ provider: viewer.provider, sessionId: viewer.sessionId, title: String(tab?.title || terminal?.tabTitle || terminal?.title || item?.title || viewer.sessionId).slice(0, 200) });
      }
      webs.set(id, { web, latest });
    }
    return [...webs.values()].map(entry => entry.web).sort((a, b) => a.since - b.since);
  }

  /** Tells the device owner which browsers are using the device; sent only when the list changed. */
  reportWebs(deviceId: string) {
    const device = this.devices.get(deviceId);
    if (!device) return;
    const webs = this.remoteWebs(device), body = JSON.stringify(webs);
    if (body === device.reported) return;
    device.reported = body;
    this.send(device.socket, { type: 'webs', webs });
  }

  authResult(viewer: Viewer, deviceId: string, status: DeviceAuthStatus, reason?: string) {
    const device = status === 'ok' ? this.devices.get(deviceId) : undefined;
    this.send(viewer.socket, { type: 'auth-result', deviceId, status,
      ...(device && { name: device.name, supportsITerm2: supportsITerm2(device) }), ...(reason && { reason }) });
  }

  addDevice(socket: Socket, hello: { deviceId: unknown; name: unknown; secret?: unknown; verifier?: unknown; blocklist?: unknown }): Device {
    const id = requireId(hello.deviceId, '设备 ID');
    const name = requireString(hello.name, '设备名', 120);
    const verifier = validateVerifier(hello.verifier);
    // Part of hello, so a blocked browser is refused from the first check after the device returns.
    const blocks = this.blocks(hello.blocklist ?? []);
    if (this.registry && !this.registry.claim(id, hello.secret)) throw new DeviceConflictError();
    const previous = this.devices.get(id);
    if (previous) {
      this.removeDevice(previous);
      previous.socket.close(4000, '设备已从新的连接重新接入');
    }
    if (this.devices.size >= 64) throw new Error('设备数已达上限');
    const device: Device = { id, name, socket, status: 'connecting', detail: '', sessions: [], agents: new Map(), verifier, blocks, reported: '[]', browserWatches: new Map(), browserFrames: new Map() };
    this.devices.set(id, device);
    this.send(socket, { type: 'registered', macTerminal: true, browser: true, browserSite: Boolean(this.sites.base) });
    // Pages that were waiting for this device prove their passwords again.
    this.recheck(id);
    return device;
  }

  /** Re-verifies every page holding a password for the device; each page gets its own catalog afterwards. */
  blocks(input: unknown): Device['blocks'] {
    const now = Date.now();
    return validateBlockRules(input).map(({ browserId, fingerprint, expiresIn }) => ({ browserId, fingerprint, until: expiresIn === null ? null : now + expiresIn }));
  }

  recheck(deviceId: string) {
    for (const viewer of this.viewers) if (viewer.credentials.has(deviceId)) {
      void this.check(viewer, deviceId).then(() => this.sendCatalog(viewer), () => {});
    }
  }

  /** The home page gets no catalog. Refresh its result if it proved access before the host announced its type. */
  private refreshDeviceProbes(deviceId: string) {
    for (const viewer of this.viewers) {
      if (viewer.probe && viewer.credentials.get(deviceId)?.proven) void this.check(viewer, deviceId);
    }
  }

  async check(viewer: Viewer, deviceId: string) {
    const credential = viewer.credentials.get(deviceId);
    if (!credential) return;
    if (this.guard.blocked(viewer.ip, deviceId)) {
      viewer.credentials.delete(deviceId);
      this.authResult(viewer, deviceId, 'locked', '密码错误次数过多，请 10 分钟后重试');
      return;
    }
    const device = this.devices.get(deviceId);
    if (!device) { this.authResult(viewer, deviceId, 'offline'); return; }
    // The owner's block wins over a right password and is not counted as a guess.
    const block = this.blockFor(device, viewer);
    if (block) { this.eject(viewer, device, 'blocked', block.until); return; }
    const verifier = device.verifier;
    // A failing check counts as a wrong password; it never grants access.
    const ok = await this.verify(credential.password, verifier).catch(() => false);
    // Drop a result that no longer describes the current page, password or device.
    if (!this.viewers.has(viewer) || viewer.credentials.get(deviceId) !== credential || this.devices.get(deviceId) !== device || device.verifier !== verifier) return;
    if (ok) {
      credential.proven = true;
      if (!viewer.probe) viewer.authorized.add(deviceId);
      this.authResult(viewer, deviceId, 'ok');
      this.reportWebs(deviceId);
      return;
    }
    viewer.credentials.delete(deviceId);
    // A password that was right until the owner changed it is not a guess.
    if (!credential.proven) this.guard.fail(viewer.ip, deviceId);
    this.revoke(viewer, deviceId, '设备密码不正确');
    this.authResult(viewer, deviceId, 'denied', '设备密码不正确');
  }

  /** Replaces the page's whole credential set; devices left out lose access at once. */
  async authenticate(viewer: Viewer, input: unknown, browser: unknown, probe = false) {
    if (!Array.isArray(input) || input.length > MAX_AUTH_DEVICES) throw new Error(`一次最多验证 ${MAX_AUTH_DEVICES} 台设备`);
    // Required, so leaving it out is no way around an owner's block.
    const identity = validateBrowser(browser);
    const credentials: Viewer['credentials'] = new Map();
    for (const entry of input) {
      const value = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
      const id = requireId(value.deviceId, '设备 ID'), password = requireString(value.password, '设备密码', 128);
      credentials.set(id, { password, proven: viewer.credentials.get(id)?.password === password && viewer.credentials.get(id)!.proven });
    }
    if (credentials.size && !this.guard.request(viewer.ip, credentials.size)) throw new Error('验证请求过多，请稍后重试');
    viewer.credentials = credentials;
    const changed = viewer.browser?.id !== identity.id || viewer.probe !== probe;
    viewer.browser = identity; viewer.probe = probe;
    for (const id of [...viewer.authorized]) if (!credentials.has(id) || probe) this.revoke(viewer, id, '已从此页面移除该设备');
    if (changed) for (const id of credentials.keys()) this.reportWebs(id);
    await Promise.all([...credentials.keys()].map(id => this.check(viewer, id)));
    this.sendCatalog(viewer);
  }

  /** Removes one device from a page: its session, pending requests and catalog entry. */
  revoke(viewer: Viewer, deviceId: string, reason: string) {
    viewer.authorized.delete(deviceId);
    for (const [id, request] of this.pending) if (request.viewer === viewer && request.device.id === deviceId) this.finish(id, `${reason}，执行结果未知；请查看原会话`);
    if (viewer.deviceId === deviceId) this.detach(viewer, reason);
    this.reportWebs(deviceId);
  }

  removeDevice(device: Device) {
    if (this.devices.get(device.id) !== device) return;
    this.sites.revokeDevice(device, '本机设备已断开'); this.sites.tunnel.revoke(device);
    this.browserMedia.revoke(device);
    device.browserFrames.clear();
    this.devices.delete(device.id);
    for (const viewer of this.viewers) if (viewer.deviceId === device.id) this.detach(viewer, '宿主已离线，等待重新连接');
    for (const [id, request] of this.pending) if (request.device === device) this.finish(id, '宿主断开，输入结果未知；请查看原会话后再决定是否重试');
    for (const viewer of this.viewers) {
      const visible = viewer.authorized.delete(device.id);
      // The password stays with the page so the device is verified again when it reconnects.
      if (viewer.credentials.has(device.id)) this.authResult(viewer, device.id, 'offline');
      if (visible) this.sendCatalog(viewer);
    }
  }

  /** A page starts with no device access; it sends `auth` with the IDs and passwords it holds. */
  addViewer(socket: Socket, ip = 'unknown'): Viewer {
    if (this.viewers.size >= 32) throw new Error('Web 连接数已达上限');
    const ipLocation = this.locateIp(ip).trim().slice(0, 120);
    const viewer: Viewer = { socket, ip, ipLocation, deviceId: null, sessionId: null, provider: null, credentials: new Map(), authorized: new Set(), authenticating: null, browser: null, probe: false, since: Date.now() };
    this.viewers.add(viewer);
    this.send(socket, this.catalogFor(viewer));
    return viewer;
  }

  removeViewer(viewer: Viewer) {
    this.detach(viewer);
    this.viewers.delete(viewer);
    for (const id of viewer.authorized) this.reportWebs(id);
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
    if (device.chrome) this.syncBrowserWatches(device);
  }

  private syncBrowserWatches(device: Device) {
    const watching = [...this.viewers].filter(v => v.deviceId === device.id && v.provider === 'browser' && v.sessionId);
    const ids = new Set(watching.map(v => v.sessionId!));
    for (const id of device.browserWatches.keys()) if (!ids.has(id)) { device.browserWatches.delete(id); device.browserFrames.delete(id); }
    for (const id of ids) {
      const previous = device.browserWatches.get(id);
      const owner = this.owners.get(JSON.stringify([device.id, 'browser', id]));
      device.browserWatches.set(id, { tabId: id, streamId: previous?.streamId ?? randomUUID(), leaseId: owner?.browserLease ?? null });
    }
    this.send(device.socket, { type: 'browser-watch', epoch: device.chrome?.epoch, watches: [...device.browserWatches.values()] });
  }

  private browserTicket(viewer: Viewer, device: Device) {
    const tabId = viewer.sessionId!, stream = device.browserWatches.get(tabId);
    if (!stream) throw new Error('标签页订阅已失效');
    const token = this.browserMedia.issue(viewer, 'browser-web', undefined, () => {
      const frame = device.browserFrames.get(tabId);
      if (frame?.streamId === stream.streamId) this.browserMedia.send(viewer, frame);
    });
    this.send(viewer.socket, { type: 'browser-media-ticket', token, deviceId: device.id, sessionId: tabId, streamId: stream.streamId });
  }

  private browserCommand(viewer: Viewer, message: Record<string, unknown>) {
    const deviceId = requireId(message.deviceId), device = viewer.authorized.has(deviceId) ? this.devices.get(deviceId) : undefined;
    if (!device || device.chrome?.status !== 'ready' || message.epoch !== device.chrome.epoch) throw new Error('Chrome 未连接或接入已改变');
    const action = browserAction(message.action);
    if (action.op === 'create') {
      this.request(viewer, device, message.requestId, '', 'browser', { type: 'browser-call', epoch: device.chrome.epoch, action }, false);
      return;
    }
    if (viewer.deviceId !== device.id || viewer.provider !== 'browser' || viewer.sessionId !== message.sessionId) throw new Error('标签页选择已改变');
    if (this.owners.get(this.key(viewer)) !== viewer || !viewer.browserLease) throw new Error('请先获取标签页控制权');
    const watch = device.browserWatches.get(viewer.sessionId!);
    if (!watch || !device.chrome.tabs.some(t => t.id === viewer.sessionId && t.supported)) throw new Error('标签页不支持远程操作');
    this.request(viewer, device, message.requestId, viewer.sessionId!, 'browser', { type: 'browser-call', epoch: device.chrome.epoch, streamId: watch.streamId, leaseId: viewer.browserLease, action }, false);
  }

  broadcastControl(key: string) {
    const owner = this.owners.get(key);
    for (const viewer of this.viewers) if (this.key(viewer) === key) this.send(viewer.socket, {
      type: 'control', deviceId: viewer.deviceId, provider: viewer.provider, sessionId: viewer.sessionId,
      owned: owner === viewer, busy: Boolean(owner && owner !== viewer),
    });
  }

  detach(viewer: Viewer, reason?: string) {
    viewer.siteAttempt = undefined;
    this.sites.revokeViewer(viewer, reason || '已停止网站访问');
    const key = this.key(viewer), deviceId = viewer.deviceId;
    if (this.owners.get(key) === viewer) this.owners.delete(key);
    viewer.browserLease = undefined;
    this.browserMedia.revoke(viewer);
    if (viewer.provider && viewer.provider !== 'terminal') {
      for (const [id, req] of this.pending) if (req.viewer === viewer && req.provider !== 'terminal') {
        this.finish(id, '共享入口已断开，执行结果未知；请在本机确认');
      }
    }
    viewer.deviceId = viewer.sessionId = viewer.provider = null;
    this.broadcastControl(key);
    if (deviceId) { this.syncWatches(deviceId); this.reportWebs(deviceId); }
    if (reason) this.send(viewer.socket, { type: 'detached', reason });
  }

  handleViewer(viewer: Viewer, raw: string): void | Promise<void> {
    const message = parseMessage(raw);
    if (message.type === 'auth') {
      const run: Promise<void> = this.authenticate(viewer, message.devices, message.browser, message.probe === true).finally(() => { if (viewer.authenticating === run) viewer.authenticating = null; });
      viewer.authenticating = run;
      return run;
    }
    // Queued behind a pending password check; handlers run in arrival order.
    if (viewer.authenticating) return viewer.authenticating.catch(() => {}).then(() => this.handleViewer(viewer, raw));
    if (message.type === 'list') { this.send(viewer.socket, this.catalogFor(viewer)); return; }
    if (message.type === 'browser-site-open') return this.openSite(viewer, message);
    if (message.type === 'browser-site-close') { this.detach(viewer); return; }
    if (message.type === 'browser-call') { this.browserCommand(viewer, message); return; }
    if (message.type === 'attach') {
      const requested = requireId(message.deviceId, '设备 ID');
      const device = viewer.authorized.has(requested) ? this.devices.get(requested) : undefined;
      const sessionId = requireId(message.sessionId, '会话 ID');
      const provider = message.provider == null || message.provider === 'terminal' ? 'terminal' : providerId(message.provider);
      if (provider === 'browser-site') throw new Error('原生网站请通过网站入口打开');
      const available = provider === 'browser' ? device?.chrome?.status === 'ready' && device.chrome.tabs.some(t => t.id === sessionId && t.supported)
        : provider === 'terminal'
        ? device?.status === 'ready' && device.sessions.some(s => s.id === sessionId)
        : device?.agents.get(provider)?.items.some(s => s.id === sessionId);
      if (!device || !available) throw new Error('会话不可用');
      if (provider === 'browser' && !device.browserWatches.has(sessionId) && device.browserWatches.size >= MAX_BROWSER_WATCHES) throw new Error('同时查看的浏览器标签页过多，请先关闭一个远程页面');
      this.detach(viewer);
      Object.assign(viewer, { provider, deviceId: device.id, sessionId });
      this.send(viewer.socket, { type: 'attached', deviceId: device.id, provider, sessionId });
      this.broadcastControl(this.key(viewer));
      this.syncWatches(device.id);
      if (provider === 'browser') this.browserTicket(viewer, device);
      this.reportWebs(device.id);
      return;
    }
    if (message.type === 'detach') { this.detach(viewer); return; }
    if (message.type === 'terminal-create' || message.type === 'terminal-directories') {
      // Not tied to an attached session: any page that proved the password may open a shell.
      const requested = requireId(message.deviceId, '设备 ID');
      const device = viewer.authorized.has(requested) ? this.devices.get(requested) : undefined;
      if (!device || device.status !== 'ready') throw new Error('设备不可用');
      const cwd = message.cwd === undefined ? undefined : directoryPath(message.cwd);
      if ((cwd || message.source !== undefined || message.type === 'terminal-directories') && !device.directoryPicker) throw new Error('请更新设备客户端以选择目录');
      if (message.type === 'terminal-directories') {
        this.request(viewer, device, message.requestId, '', 'terminal', { type: message.type, browse: message.browse === true, cwd }, false);
        return;
      }
      const source = message.source === undefined ? device.terminal : terminalKind(message.source);
      if (source === 'iterm2' && device.directoryPicker) {
        if (device.terminal !== 'iterm2' && device.iterm2?.status !== 'ready') throw new Error('iTerm2 尚未就绪');
      } else if (!isHostedTerminal(source) || source !== device.terminal) throw new Error('此设备的终端需在本机新建');
      this.request(viewer, device, message.requestId, '', 'terminal', { type: message.type, cwd, ...(message.source && { source }) }, false);
      return;
    }
    const device = viewer.deviceId && viewer.authorized.has(viewer.deviceId) ? this.devices.get(viewer.deviceId) : undefined;
    const provider = viewer.provider;
    const agent = provider !== 'terminal';
    if (!device || !provider || (!agent && device.status !== 'ready') || !viewer.sessionId) throw new Error('请先连接一个可用会话');
    if (message.type === 'browser-media' && provider === 'browser') { this.browserTicket(viewer, device); return; }
    const key = this.key(viewer);
    if (message.type === 'control') {
      if (agent && (message.deviceId !== viewer.deviceId || message.sessionId !== viewer.sessionId || (message.provider !== undefined && message.provider !== provider))) throw new Error('共享入口已改变');
      if (typeof message.acquire !== 'boolean') throw new Error('控制请求无效');
      if (message.acquire) {
        if (provider === 'browser' && this.sites.controls(device, viewer.sessionId)) throw new Error('网页镜像正在控制此标签页，请先停止原会话');
        if (this.owners.has(key) && this.owners.get(key) !== viewer) throw new Error('另一个页面正在控制此会话');
        this.owners.set(key, viewer);
        if (provider === 'browser') viewer.browserLease ??= randomUUID();
      } else if (this.owners.get(key) === viewer) { this.owners.delete(key); viewer.browserLease = undefined; }
      if (provider === 'browser') this.syncBrowserWatches(device);
      this.broadcastControl(key);
      return;
    }
    let command: Record<string, unknown>, write: boolean;
    const legacy = message.type === 'agy-call' && provider === 'agy';
    if (agent && (message.type === 'agent-call' || legacy)) {
      const item = device.agents.get(provider)?.items.find(s => s.id === viewer.sessionId);
      if (!item || message.sessionId !== item.id || message.deviceId !== device.id || (!legacy && message.provider !== provider)) throw new Error('共享入口已改变');
      write = checkAgentCall(item, message.op, message.args);
      // Windows hosts announce PowerShell. Their path resolver would prepend
      // another drive to a Markdown URL pathname such as /C:/Users/...
      if (message.op === 'file' && device.terminal === 'powershell' && /^\/[a-z]:[\\/]/i.test(message.args.path)) {
        message.args.path = message.args.path.slice(1);
      }
      command = { type: device.legacyAgy && provider === 'agy' ? 'agy-call' : 'agent-call', provider, op: message.op, args: message.args || {} };
    } else if (!agent && message.type === 'input') {
      write = true;
      command = { type: 'input', text: validateInput(message.text) };
    } else if (!agent && message.type === 'scrollback') {
      // Reading older rows is a view operation; it needs no input control.
      write = false;
      command = { type: 'scrollback', before: validateScrollbackRequest(message.before) };
    } else if (!agent && message.type === 'terminal-close') {
      const session = device.sessions.find(s => s.id === viewer.sessionId);
      if (!session || !isHostedTerminal(session.source ?? device.terminal)) throw new Error('此会话需在本机关闭');
      write = true;
      command = { type: 'terminal-close' };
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
    this.request(viewer, device, requestId, viewer.sessionId, provider, command, legacy);
  }

  /** Forwards a command under a Server-side request ID; the page's own ID only names the answer. */
  request(viewer: Viewer, device: Device, input: unknown, sessionId: string, provider: string, command: Record<string, unknown>, legacy: boolean) {
    const requestId = requireId(input, '请求 ID');
    const requests = [...this.pending.values()].filter(r => r.viewer === viewer);
    if (requests.length >= 32) throw new Error('输入过快，请等待前一条结果');
    if (requests.some(r => r.requestId === requestId)) throw new Error('重复的输入请求');
    const id = randomUUID();
    const timer = setTimeout(() => this.finish(id, '确认超时，执行结果未知；请查看原会话'), provider === 'browser' ? 15_000 : provider !== 'terminal' ? 190_000 : 10_000);
    timer.unref?.();
    const deviceResponse = `${String(command.type).replace(/-call$/, '')}-result`;
    const responseType = legacy ? 'agy-result' : deviceResponse as Pending['responseType'];
    this.pending.set(id, { viewer, device, requestId, sessionId, timer, provider, responseType, deviceResponse });
    if (!this.send(device.socket, { ...command, requestId: id, ...(sessionId && { sessionId }) })) this.finish(id, '宿主连接不可用，输入未发送');
  }

  finish(id: string, error?: string | null, value?: unknown) {
    const request = this.pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(id);
    this.send(request.viewer.socket, { type: request.responseType, provider: request.provider, requestId: request.requestId, error: error || null, value });
  }

  private async openSite(viewer: Viewer, message: Record<string, unknown>) {
    const requestId = requireId(message.requestId), deviceId = requireId(message.deviceId), tabId = requireId(message.tabId);
    const device = viewer.authorized.has(deviceId) ? this.devices.get(deviceId) : undefined;
    if (!device || viewer.probe || device.chrome?.status !== 'ready' || device.chrome.epoch !== message.epoch || !device.chrome.tabs.some(t => t.id === tabId && t.supported)) throw new Error('网站不可用或设备授权已失效');
    const controller = this.owners.get(JSON.stringify([deviceId, 'browser', tabId]));
    if (controller && controller !== viewer) throw new Error('另一个页面正在控制此标签页，请先停止原会话');
    this.detach(viewer);
    const attempt = {};
    Object.assign(viewer, { siteAttempt: attempt, deviceId, sessionId: tabId, provider: 'browser-site' });
    const valid = () => this.viewers.has(viewer) && viewer.siteAttempt === attempt && viewer.authorized.has(deviceId) && this.devices.get(deviceId) === device && device.chrome?.epoch === message.epoch;
    try {
      const value = await this.sites.open(viewer, device, tabId, valid);
      if (!valid()) throw new Error('网站选择已改变');
      this.send(viewer.socket, { type: 'browser-site-result', requestId, value }); this.reportWebs(deviceId);
    } catch (error) {
      if (viewer.siteAttempt === attempt) this.detach(viewer);
      throw error;
    }
  }

  handleDevice(device: Device, raw: string) {
    if (this.devices.get(device.id) !== device) throw new Error('设备连接已过期');
    const message = parseMessage(raw);
    if (message.type === 'browser-catalog') {
      const chrome = browserCatalog(message.chrome), previous = device.chrome;
      device.chrome = chrome;
      if (Buffer.byteLength(JSON.stringify(this.catalog())) > MAX_FRAME_BYTES - 4096) { device.chrome = previous; throw new Error('浏览器目录过大，请减少标签页'); }
      this.sites.catalog(device);
      if (previous?.epoch !== chrome.epoch || chrome.status !== 'ready') {
        // Revocation also applies to a ticket that has not finished its media handshake yet.
        this.browserMedia.revoke(device);
        if (chrome.status !== 'ready') this.sites.tunnel.revoke(device);
        device.browserFrames.clear();
      }
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'browser' && (previous?.epoch !== chrome.epoch || !chrome.tabs.some(t => t.id === viewer.sessionId && t.supported))) this.detach(viewer, 'Chrome 已断开或标签页已关闭／不可操作');
      this.broadcastCatalog(device.id);
    } else if (message.type === 'browser-site-tunnel') {
      if (device.chrome?.status !== 'ready' || !this.sites.base) throw new Error('原生网站尚未启用');
      this.send(device.socket, { type: 'browser-site-ticket', token: this.sites.tunnel.issue(device) });
    } else if (message.type === 'browser-media') {
      if (device.chrome?.status !== 'ready') throw new Error('Chrome 尚未连接');
      const token = this.browserMedia.issue(device, 'browser-client', frame => {
        if (this.devices.get(device.id) !== device || device.chrome?.status !== 'ready' || device.browserWatches.get(frame.tabId)?.streamId !== frame.streamId) return;
        device.browserFrames.set(frame.tabId, frame);
        for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'browser' && viewer.sessionId === frame.tabId && viewer.authorized.has(device.id)) this.browserMedia.send(viewer, frame);
      });
      this.send(device.socket, { type: 'browser-media-ticket', token });
    } else if (message.type === 'browser-stream-error') {
      const tabId = requireId(message.tabId), streamId = requireId(message.streamId), error = requireString(message.error, '浏览器错误', 800);
      if (device.browserWatches.get(tabId)?.streamId !== streamId) return;
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'browser' && viewer.sessionId === tabId) this.send(viewer.socket, { type: 'browser-stream-error', sessionId: tabId, streamId, error });
    } else if (message.type === 'verifier') {
      // The password changed on the device: every page must prove the new one.
      device.verifier = validateVerifier(message);
      for (const viewer of this.viewers) if (viewer.authorized.has(device.id)) {
        this.revoke(viewer, device.id, '设备密码已更改，请重新验证');
        this.sendCatalog(viewer);
      }
      this.recheck(device.id);
    } else if (message.type === 'blocklist') {
      device.blocks = this.blocks(message.entries);
      for (const viewer of this.viewers) {
        if (!viewer.credentials.has(device.id) && !viewer.authorized.has(device.id)) continue;
        const block = this.blockFor(device, viewer);
        if (block) this.eject(viewer, device, 'blocked', block.until);
      }
    } else if (message.type === 'kick') {
      // Every open page of that browser; probing device lists are left alone.
      const browserId = validateBrowserId(message.browserId);
      for (const viewer of this.viewers) if (!viewer.probe && viewer.browser?.id === browserId && (viewer.authorized.has(device.id) || viewer.credentials.has(device.id))) this.eject(viewer, device, 'kicked');
    } else if (message.type === 'agent-catalog' || message.type === 'agy-catalog') {
      const legacy = message.type === 'agy-catalog';
      const provider = legacy ? 'agy' : providerId(message.provider);
      if (provider === 'browser') throw new Error('browser 是保留的会话类型');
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
      this.broadcastCatalog(device.id);
    } else if (message.type === 'sessions') {
      device.sessions = validateSessions(message.sessions);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'terminal' && !device.sessions.some(s => s.id === viewer.sessionId)) this.detach(viewer, '此终端会话已关闭');
      this.broadcastCatalog(device.id);
    } else if (message.type === 'status') {
      if (!['connecting', 'ready', 'error'].includes(message.status)) throw new Error('宿主状态无效');
      const previousITerm2 = supportsITerm2(device);
      const terminal = terminalKind(message.terminal);
      const detail = requireString(message.detail ?? '', '状态说明', 1000, 0);
      if (message.iterm2 !== undefined && terminal !== 'shell') throw new Error('设备不支持单独的 iTerm2 桥接');
      device.iterm2 = message.iterm2 === undefined ? undefined : validateITerm2Status(message.iterm2);
      device.status = message.status;
      device.directoryPicker = message.directoryPicker === true;
      device.detail = detail;
      device.terminal = terminal;
      if (supportsITerm2(device) !== previousITerm2) this.refreshDeviceProbes(device.id);
      if (device.status !== 'ready') {
        device.sessions = [];
        for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'terminal') this.detach(viewer, device.detail || '本机终端尚未就绪');
      }
      this.broadcastCatalog(device.id);
    } else if (message.type === 'screen') {
      const screen = validateScreen(message);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'terminal' && viewer.sessionId === screen.sessionId) this.send(viewer.socket, { ...screen, deviceId: device.id });
    } else if ([...TERMINAL_RESULTS, 'agy-result', 'agent-result', 'browser-result'].includes(message.type)) {
      const id = requireId(message.requestId, '请求 ID');
      const error = message.error == null ? null : requireString(message.error, '输入错误', 1000);
      const terminal = TERMINAL_RESULTS.includes(message.type);
      const provider = terminal ? 'terminal' : message.type === 'browser-result' ? 'browser' : message.type === 'agy-result' ? 'agy' : providerId(message.provider);
      const pending = this.pending.get(id);
      if (pending?.device !== device || pending.provider !== provider || pending.deviceResponse !== message.type) return;
      const value = error ? (terminal ? undefined : message.value)
        : message.type === 'scrollback-result' ? validateScrollbackPage(message.value)
        : message.type === 'terminal-create-result' ? { sessionId: requireId(message.value?.sessionId, '会话 ID') }
        : message.type === 'terminal-directories-result' ? directoryListing(message.value)
        : terminal ? undefined : message.value;
      this.finish(id, error, value);
    } else if (message.type === 'session-error') {
      const sessionId = requireId(message.sessionId, '会话 ID');
      const error = requireString(message.error, '会话错误', 1000);
      for (const viewer of this.viewers) if (viewer.deviceId === device.id && viewer.provider === 'terminal' && viewer.sessionId === sessionId) this.detach(viewer, error);
      device.sessions = device.sessions.filter(session => session.id !== sessionId);
      this.broadcastCatalog(device.id);
    } else throw new Error('未知的宿主消息');
  }

  close() {
    this.sites.close();
    this.browserMedia.close();
    for (const request of this.pending.values()) clearTimeout(request.timer);
    this.pending.clear();
    for (const viewer of this.viewers) viewer.socket.close(1001, 'Server 正在关闭');
    for (const device of this.devices.values()) device.socket.close(1001, 'Server 正在关闭');
  }
}
