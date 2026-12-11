import { pluginReports } from '../shared/plugin-reports.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ITerm2Status, TerminalSession } from '../shared/terminal.ts';
import type { ConnectionAgents } from './agents/registry.ts';
import type { AgentDefinition, AgentHealth } from './agents/manager.ts';
import type { AgentCall } from '../shared/agents.ts';
import { existingDirectory, terminalDirectories } from './terminal/directories.ts';
import type { Verifier } from '../shared/device-auth.ts';
import { BrowserHost } from './browser/host.ts';
import { BrowserMediaSender } from './browser/media.ts';
import { SiteChannel } from './browser/site-channel.ts';
import { browserWatches, disconnectedBrowser, type BrowserCatalog } from '../shared/browser.ts';
import { validateBrowserId, validateBrowserInfo, validateFingerprint, type BlockRule, type RemoteWeb } from '../shared/web-access.ts';
/** What the Server needs to register this device; read at every (re)connect. */
export interface HelloIdentity { deviceId: string; secret: string; verifier: Verifier }
export interface ConnectionConfig extends ConnectionAgents { serverUrl: string; token: string; name: string }
export interface BridgeCommand { command: string; args: string[]; cwd: string }
export interface ConnectionState {
  relay: string; bridge: string; detail: string; sessions: TerminalSession[];
  iterm2?: ITerm2Status;
  pluginReports: import('./agy/plugins.ts').PluginReport[]; agents: Record<string, { detail: string; reports: unknown[]; health?: AgentHealth }>;
  reconnecting: boolean; agyDetail?: string;
  /** Browsers using this device right now, as reported by the Server. */
  webs: RemoteWeb[];
  chrome: BrowserCatalog;
}
/** Checks the Server's list of remote Web pages before it reaches the UI. */
export function remoteWebs(input: unknown): RemoteWeb[] {
  if (!Array.isArray(input) || input.length > 64) throw new Error('远程 Web 列表格式无效');
  return input.map(entry => {
    const value = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
    if (!Array.isArray(value.sessions) || value.sessions.length > 32) throw new Error('远程 Web 会话格式无效');
    const ipLocation = typeof value.ipLocation === 'string' ? value.ipLocation.trim().slice(0, 120) : '';
    return {
      browserId: validateBrowserId(value.browserId), fingerprint: validateFingerprint(value.fingerprint), info: validateBrowserInfo(value.info),
      ip: requireString(value.ip, '远程地址', 64), ...(ipLocation ? { ipLocation } : {}), since: Number.isSafeInteger(value.since) ? value.since as number : 0,
      connections: Number.isSafeInteger(value.connections) && (value.connections as number) > 0 ? value.connections as number : 1,
      sessions: value.sessions.map((session: Record<string, unknown>) => ({
        provider: requireString(session?.provider, '会话类型', 40), sessionId: requireString(session?.sessionId, '会话 ID', 256), title: requireString(session?.title ?? '', '会话标题', 200, 0),
      })),
    };
  });
}
import { errorMessage } from '../shared/errors.ts';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { MAX_FRAME_BYTES, parseMessage, relayUrl, requireId, requireString, validateInput, validateITerm2Status, validateSessions, validateScroll, validateScrollbackRequest } from '../shared/protocol.ts';
import path from 'node:path';
import { AgentManager } from './agents/manager.ts';
import type { HostMessage, HostedTerminal } from './terminal/hosted.ts';
import { agentDefinitions } from './agents/registry.ts';

const REGISTRATION_TIMEOUT_MS = 10_000;
const ITERM_CATALOG_TIMEOUT_MS = 60_000;

function retryDelay(attempt: number) {
  return Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
}

export class Connection extends EventEmitter {
  readonly root: string;
  private identity: () => HelloIdentity;
  private blocklist: () => BlockRule[];
  private agentDefinitions: AgentDefinition<ConnectionAgents>[];
  state: ConnectionState;
  private running = false;
  private generation = 0;
  private retry = 0;
  private config!: ConnectionConfig & { url: string };
  private socket: WebSocket | null = null;
  private child: ChildProcessWithoutNullStreams | null = null;
  private itermRetry = 0;
  private itermTimer?: ReturnType<typeof setTimeout>;
  private itermWatchdog?: ReturnType<typeof setTimeout>;
  private itermSessions: TerminalSession[] = [];
  private agents: AgentManager<ConnectionAgents> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  readonly terminals: HostedTerminal | null;
  private readonly enableITerm2: boolean;
  /** Hosted shells stay alive between relay connections. */
  private terminalsOnline = false;
  private bridgeCommand: BridgeCommand;
  private packagedBridge: boolean;
  readonly browser: BrowserHost;
  private browserSupported = false;
  private browserMediaRequested = false;
  private browserMedia: BrowserMediaSender;
  private siteChannel: SiteChannel;
  private siteRequested = false;
  private siteSupported = false;
  constructor({ root, identity, blocklist = () => [], agents = agentDefinitions, terminals = null, enableITerm2 = !terminals, bridge }: { root: string; identity: () => HelloIdentity; blocklist?: () => BlockRule[]; agents?: AgentDefinition<ConnectionAgents>[]; terminals?: HostedTerminal | null; enableITerm2?: boolean; bridge?: BridgeCommand }) {
    super();
    this.root = root; this.identity = identity; this.blocklist = blocklist; this.agentDefinitions = agents;
    this.terminals = terminals;
    this.enableITerm2 = enableITerm2;
    this.packagedBridge = Boolean(bridge);
    this.bridgeCommand = bridge ?? { command: path.join(root, '.venv/bin/python'), args: ['-u', path.join(root, 'client/bridge/iterm_bridge.py')], cwd: root };
    this.state = { relay: 'offline', bridge: terminals ? 'ready' : 'offline', detail: '尚未连接', sessions: [], pluginReports: [], agents: {}, reconnecting: false, webs: [], chrome: disconnectedBrowser(), ...(enableITerm2 && { iterm2: { status: 'offline', detail: '' } }) };
    this.browserMedia = new BrowserMediaSender(() => this.requestBrowserMedia(), detail => this.update({ detail }));
    this.browser = new BrowserHost({
      catalog: chrome => {
        this.update({ chrome });
        if (this.browserSupported) this.send({ type: 'browser-catalog', chrome });
        if (chrome.status === 'ready' && !this.siteRequested) this.requestSiteChannel();
        if (chrome.status !== 'ready') { this.browserMedia.stop(); this.browserMediaRequested = false; }
        if (chrome.status !== 'ready') { this.siteChannel?.stop(); this.siteRequested = false; }
      },
      frame: frame => this.browserMedia.send(frame),
      streamError: (tabId, streamId, error) => { if (this.browserSupported) this.send({ type: 'browser-stream-error', tabId, streamId, error }); },
      siteInvalidated: id => this.siteChannel?.invalidated(id),
    });
    this.siteChannel = new SiteChannel(this.browser.sites, detail => this.update({ detail }), () => { this.siteRequested = false; this.requestSiteChannel(); });
    terminals?.listen(message => this.fromTerminals(message));
    this.running = false;
    this.generation = 0;
    this.retry = 0;
  }

  update(patch: Partial<ConnectionState>) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  async configureCodex(enabled: boolean) {
    if (typeof enabled !== 'boolean') throw new Error('Codex 远程访问开关格式无效');
    // Keep relay, terminals and other providers alive. The daemon and its
    // running turns belong to the App, not to this remote subscription.
    if (!this.config) return;
    this.config = { ...this.config, codexRemoteEnabled: enabled };
    await this.agents?.configure('codex', this.config);
  }

  start(config: ConnectionConfig) {
    const url = relayUrl(config.serverUrl);
    requireString(config.token, 'Client 密钥', 512, 32);
    requireString(config.name, '设备名', 120);
    this.stop();
    this.config = { ...config, url };
    this.running = true;
    this.retry = 0;
    this.connect();
  }

  get deviceId() { return this.identity().deviceId; }

  private requestBrowserMedia() {
    if (!this.browserSupported || this.state.relay !== 'online' || this.browser.state.status !== 'ready') return false;
    this.browserMediaRequested = this.send({ type: 'browser-media' });
    return this.browserMediaRequested;
  }

  private stopBrowserRelay() {
    this.siteSupported = false; this.siteRequested = false; this.siteChannel.stop();
    this.browserSupported = false; this.browserMediaRequested = false; this.browserMedia.stop();
    void this.browser.watch([]).catch(error => this.update({ detail: `停止浏览器订阅失败：${errorMessage(error)}` }));
  }
  private requestSiteChannel() {
    if (this.siteSupported && this.state.relay === 'online' && this.browser.state.status === 'ready') this.siteRequested = this.send({ type: 'browser-site-tunnel' });
  }

  get terminalName() { return this.terminals?.name ?? 'iTerm2'; }

  /** Opens a hosted shell directly from the desktop, even before sharing starts. */
  createTerminal() {
    if (!this.terminals) throw new Error('iTerm2 会话请在 iTerm2 中新建');
    return this.terminals.create();
  }

  closeTerminal(sessionId: string) {
    if (!this.terminals) throw new Error('iTerm2 会话请在 iTerm2 中关闭');
    this.terminals.close(requireId(sessionId, '会话 ID'));
  }

  private updateSessions() {
    const native = this.terminals?.catalog() ?? [];
    const sessions = this.terminals
      ? [...native, ...this.itermSessions.map(session => ({ ...session, source: 'iterm2' as const }))]
      : this.itermSessions;
    this.update({ sessions });
    return sessions;
  }

  private publishSessions() {
    const sessions = this.updateSessions();
    this.send({ type: 'sessions', sessions: this.terminalsOnline ? sessions : this.itermSessions });
  }

  private fromTerminals(message: HostMessage) {
    if (message.type === 'sessions') {
      if (this.terminalsOnline) this.publishSessions();
      else this.updateSessions();
    } else if (this.terminalsOnline && message.type === 'status') {
      this.update({ bridge: 'ready', detail: String(message.detail) });
      this.send({ ...message, directoryPicker: true, iterm2: this.state.iterm2 });
    } else if (this.terminalsOnline) this.send(message);
  }

  /** A changed password takes effect on the live connection; terminals and agents keep running. */
  updateVerifier(verifier: Verifier) {
    if (this.state.relay === 'online') this.send({ type: 'verifier', ...verifier });
  }

  /** Pushes the owner's block list; the Server disconnects matching pages at once. */
  sendBlocklist() { return this.state.relay === 'online' && this.send({ type: 'blocklist', entries: this.blocklist() }); }

  /** Disconnects every page of one browser from this device; it may enter again. */
  kick(browserId: string) {
    if (this.state.relay !== 'online') throw new Error('未连接中转服务');
    if (!this.send({ type: 'kick', browserId: validateBrowserId(browserId) })) throw new Error('中转连接不可用，请稍后重试');
  }

  /** Starts again with the last configuration, e.g. after the device ID changed. */
  resume() { if (this.config) this.start(this.config); }

  send(message: unknown) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    if (this.socket.bufferedAmount > MAX_FRAME_BYTES) { this.socket.close(1013, '中转连接拥塞'); return false; }
    this.socket.send(JSON.stringify(message));
    return true;
  }

  connect() {
    if (!this.running) return;
    const generation = ++this.generation;
    this.update({ relay: 'connecting', detail: '正在连接 Server', reconnecting: this.retry > 0 });
    const socket = new WebSocket(this.config.url, {
      headers: { Authorization: `Bearer ${this.config.token}` },
      handshakeTimeout: 10_000, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false,
    });
    this.socket = socket;
    let alive = true, registered = false, failure = '';
    let registration: ReturnType<typeof setTimeout> | undefined;
    const heartbeat = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (!alive) { failure = '中转心跳超时'; socket.terminate(); return; }
      alive = false;
      socket.ping();
    }, 20_000);
    socket.on('pong', () => { alive = true; });
    socket.on('open', () => {
      if (generation !== this.generation) return;
      // A responding WebSocket can still be stuck waiting for application registration.
      registration = setTimeout(() => { failure = '中转注册超时'; socket.terminate(); }, REGISTRATION_TIMEOUT_MS);
      const { deviceId, secret, verifier } = this.identity();
      // The block list travels with hello so blocked browsers never get in while it is on its way.
      this.send({ type: 'hello', deviceId, name: this.config.name, secret, verifier, blocklist: this.blocklist() });
    });
    socket.on('message', raw => {
      if (generation !== this.generation) return;
      try {
        const message = parseMessage(raw.toString());
        if (message.type === 'registered') {
          if (registered) throw new Error('Server 重复确认注册');
          clearTimeout(registration);
          registered = true;
          this.retry = 0;
          this.update({ relay: 'online', reconnecting: false, detail: 'Server 已连接' });
          this.browserSupported = message.browser === true;
          this.siteSupported = message.browserSite === true;
          if (this.browserSupported) this.send({ type: 'browser-catalog', chrome: this.browser.state });
          this.requestSiteChannel();
          this.startBridge(message.macTerminal === true);
          const manager = new AgentManager(this.agentDefinitions, msg => this.send(msg), (id, detail, reports, health) => {
            if (this.agents !== manager || generation !== this.generation) return;
            const previous = this.state.agents[id]?.health;
            if (health === 'recovering' && (previous === 'readable' || previous === 'writable')) {
              this.emit('interrupted', this.agentDefinitions.find(def => def.id === id)?.name ?? id);
            }
            this.update({ agents: { ...this.state.agents, [id]: { detail, reports, health } },
              ...(id === 'agy' && { agyDetail: detail, pluginReports: pluginReports(reports) }) });
          });
          this.agents = manager;
          void manager.start(this.config);
        } else if (message.type === 'browser-site-ticket') {
          if (!this.siteSupported || this.browser.state.status !== 'ready') return;
          void this.siteChannel.connect(this.config.url, this.config.token, requireString(message.token, '网站授权', 64, 64), this.deviceId).catch(error => this.update({ detail: errorMessage(error) }));
        } else if (message.type === 'browser-media-ticket') {
          if (!this.browserSupported || this.browser.state.status !== 'ready') return;
          this.browserMedia.connect(this.config.url, this.config.token, requireString(message.token, '画面授权', 64, 64));
        } else if (message.type === 'browser-watch') {
          if (message.epoch !== this.browser.state.epoch) return;
          const watches = browserWatches(message.watches);
          if (watches.length && !this.browserMediaRequested) this.requestBrowserMedia();
          this.browserMedia.retain(new Set(watches.map(w => w.tabId)));
          void this.browser.watch(watches).catch(error => this.update({ detail: errorMessage(error) }));
        } else if (message.type === 'browser-call') {
          const requestId = requireId(message.requestId);
          void this.browser.command(message).then(value => {
            if (generation === this.generation) this.send({ type: 'browser-result', requestId, value });
          }, error => { if (generation === this.generation) this.send({ type: 'browser-result', requestId, error: errorMessage(error).slice(0, 800) }); });
        } else if (message.type === 'webs') {
          this.update({ webs: remoteWebs(message.webs) });
        } else if (message.type === 'agent-call') {
          requireId(message.requestId);
          requireId(message.sessionId);
          if (this.agents) void this.agents.handle(message.provider, message as AgentCall);
          else this.send({ type: 'agent-result', provider: message.provider, requestId: message.requestId, error: '本机已停止共享' });
        } else if (message.type === 'watch') {
          if (!Array.isArray(message.sessionIds) || message.sessionIds.length > 32) throw new Error('订阅格式无效');
          this.watch(message.sessionIds.map((id: unknown) => requireId(id)));
        } else if (message.type === 'terminal-directories' || message.type === 'terminal-create') {
          const requestId = requireId(message.requestId);
          const reply = (value?: unknown, error?: unknown) => {
            if (generation === this.generation) this.send({ type: message.type + '-result', requestId, value, error: error && errorMessage(error).slice(0, 1000) });
          };
          void (async () => {
            if (message.type === 'terminal-directories') return reply(await terminalDirectories(message.browse === true, message.cwd));
            const cwd = message.cwd === undefined ? undefined : await existingDirectory(message.cwd);
            if (generation !== this.generation) return;
            if (message.source === 'iterm2' || !this.terminalsOnline) {
              if (this.state.iterm2?.status !== 'ready') throw new Error('iTerm2 尚未就绪');
              this.writeBridge({ type: message.type, requestId, cwd });
            } else {
              if (!this.terminals) throw new Error('托管终端未就绪');
              reply({ sessionId: this.terminals.create(cwd) });
            }
          })().catch(error => reply(undefined, error));
        } else if (message.type === 'terminal-close') {
          requireId(message.requestId);
          requireId(message.sessionId);
          if (!this.terminals || !this.terminalsOnline) this.send({ type: `${message.type}-result`, requestId: message.requestId, error: '托管终端未就绪' });
          else this.terminals.handle(message);
        } else if (message.type === 'input' || message.type === 'scrollback' || message.type === 'scroll') {
          const requestId = requireId(message.requestId), sessionId = requireId(message.sessionId);
          const type = message.type;
          const data = type === 'input' ? { text: validateInput(message.text) }
            : type === 'scrollback' ? { before: validateScrollbackRequest(message.before) } : validateScroll(message);
          try {
            const request = { type, requestId, sessionId, ...data };
            if (this.terminalsOnline && this.terminals?.has(sessionId)) this.terminals.handle(request);
            else if (this.itermSessions.some(session => session.id === sessionId)) this.writeBridge(request);
            else throw new Error('终端会话已关闭或尚未就绪');
          } catch (error) {
            this.send({ type: `${type}-result`, requestId, error: errorMessage(error) });
          }
        } else throw new Error('Server 返回未知消息');
      } catch (error) {
        this.update({ detail: errorMessage(error) });
        socket.close(1008, '协议错误');
      }
    });
    socket.on('error', error => { failure = `连接失败：${errorMessage(error)}`; });
    socket.on('close', (code, reason) => {
      clearInterval(heartbeat);
      clearTimeout(registration);
      if (generation !== this.generation) return;
      if (registered) this.emit('interrupted', '中转服务');
      this.stopBrowserRelay();
      this.stopAgents();
      this.stopBridge();
      this.update({ relay: 'offline', webs: [], ...(!this.terminals && { bridge: 'offline', sessions: [] }) });
      if (code === 4009) {
        // Another installation owns this ID on the Server. The owner of the
        // Connection draws a new ID and starts again.
        this.running = false;
        this.update({ detail: '设备 ID 已被其他设备占用，正在生成新的设备 ID', reconnecting: false });
        this.emit('conflict');
        return;
      }
      if (code === 4000) {
        this.running = false;
        this.update({ detail: '同一设备 ID 已从另一个连接接入。若这台机器是从其他机器复制或克隆的，请在「总览」中重新生成设备 ID。', reconnecting: false });
        return;
      }
      if (code === 1008) {
        this.running = false;
        this.update({ detail: `Server 拒绝连接：${reason.toString() || '协议或设备冲突'}`, reconnecting: false });
        return;
      }
      if (this.running) {
        const delay = retryDelay(this.retry++);
        this.update({ reconnecting: true, detail: `${failure || reason.toString() || '中转连接已断开'}；${delay / 1000} 秒后自动重连` });
        this.timer = setTimeout(() => this.connect(), delay);
      }
    });
  }

  private writeBridge(message: HostMessage) {
    const input = this.child?.stdin;
    if (!input || input.destroyed || input.writableLength > 64 * 1024) throw new Error('iTerm2 通道未就绪或繁忙');
    input.write(`${JSON.stringify(message)}\n`);
  }

  private watch(ids: string[]) {
    const host = this.terminalsOnline ? this.terminals : null;
    host?.watch(ids.filter(id => host.has(id)));
    if (this.state.iterm2?.status !== 'ready') return;
    const idsInITerm2 = new Set(this.itermSessions.map(session => session.id));
    try { this.writeBridge({ type: 'watch', sessionIds: ids.filter(id => idsInITerm2.has(id)) }); }
    catch (error) { this.failITerm2(errorMessage(error)); }
  }

  private startBridge(macTerminal: boolean) {
    this.stopBridge();
    // Older relays still share iTerm2 normally. The Mac shell stays available locally.
    if (this.terminals && (this.terminals.kind !== 'shell' || macTerminal)) {
      this.terminalsOnline = true;
      this.terminals.announce();
    }
    if (this.enableITerm2) this.startITerm2();
  }

  private setITerm2(iterm2: ITerm2Status) {
    this.update(this.terminals ? { iterm2 } : { iterm2, bridge: iterm2.status, detail: iterm2.detail });
    // A missing or disconnected iTerm2 bridge must not take down hosted shells.
    if (this.terminals && this.terminalsOnline) {
      this.send({ type: 'status', status: 'ready', terminal: this.terminals.kind, detail: this.state.detail, directoryPicker: true, iterm2 });
    } else {
      this.send({ type: 'status', directoryPicker: true, ...iterm2 });
    }
  }

  private failITerm2(detail: string, retry = true) {
    if (this.state.iterm2?.status === 'ready') this.emit('interrupted', 'iTerm2');
    this.stopITerm2();
    this.publishSessions();
    if (retry && this.running && this.state.relay === 'online') {
      const delay = retryDelay(this.itermRetry++);
      detail = `${detail.slice(0, 900)}；${delay / 1000} 秒后自动重连`;
      this.itermTimer = setTimeout(() => this.startITerm2(), delay);
    }
    this.setITerm2({ status: 'error', detail: detail.slice(0, 1000) });
  }

  private startITerm2() {
    this.setITerm2({ status: 'connecting', detail: '正在连接 iTerm2，请留意本机授权提示' });
    const env = { ...process.env };
    delete env.CLIENT_TOKEN;
    delete env.WEB_TOKEN;
    const { command, args, cwd } = this.bridgeCommand;
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env });
    this.child = child;
    let buffer = '', diagnostic = '';
    let ready = false;
    const fail = (detail: string, retry = ready) => {
      if (this.child === child) this.failITerm2(detail, retry);
    };
    // Only a completed iTerm2 catalog poll proves that the SDK is responsive.
    const armWatchdog = () => {
      clearTimeout(this.itermWatchdog);
      this.itermWatchdog = setTimeout(() => fail('iTerm2 会话巡检超时'), ITERM_CATALOG_TIMEOUT_MS);
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-3000); });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (this.child !== child) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES * 2) return fail('iTerm2 数据超过缓冲上限');
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try {
          const message = parseMessage(line);
          if (message.type === 'status') {
            const iterm2 = validateITerm2Status(message);
            if (iterm2.status !== 'ready' && this.itermSessions.length) {
              this.itermSessions = [];
              this.publishSessions();
            }
            ready = iterm2.status === 'ready';
            if (ready) armWatchdog();
            this.setITerm2(iterm2);
          } else if (message.type === 'catalog-heartbeat') {
            if (ready) armWatchdog();
          } else if (message.type === 'sessions') {
            this.itermRetry = 0;
            if (ready) armWatchdog();
            this.itermSessions = validateSessions(message.sessions);
            this.publishSessions();
          } else this.send(message);
        } catch (error) { return fail(`iTerm2 数据错误：${errorMessage(error)}`); }
      }
    });
    child.stdin.on('error', error => fail(`iTerm2 输入通道断开：${errorMessage(error)}`));
    child.on('error', error => fail(`无法启动本机桥接：${errorMessage(error)}。${this.packagedBridge ? '请重新安装 LinkDeck' : '请运行 pnpm run setup'}`));
    child.on('exit', code => fail(`iTerm2 连接结束（${code ?? 'signal'}）。请确认 iTerm2 已运行、Python API 已开启并允许授权。${diagnostic.slice(-350)}`, ready || code === 75));
  }

  retryBridge() {
    if (this.state.relay !== 'online') throw new Error('请先连接 Server');
    if (!this.enableITerm2) {
      if (!this.terminalsOnline) throw new Error('托管终端未就绪');
      this.publishSessions();
      return;
    }
    this.itermRetry = 0;
    this.stopITerm2();
    this.publishSessions();
    this.startITerm2();
  }

  private stopITerm2() {
    clearTimeout(this.itermTimer);
    clearTimeout(this.itermWatchdog);
    this.itermSessions = [];
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const kill = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1000);
      kill.unref();
    }
  }

  stopBridge() {
    this.itermRetry = 0;
    if (this.terminalsOnline) {
      this.terminalsOnline = false;
      this.terminals?.watch([]);
    }
    this.stopITerm2();
    if (this.enableITerm2) this.update({ iterm2: { status: 'offline', detail: '' }, sessions: this.terminals?.catalog() ?? [] });
  }

  stopAgents() {
    this.agents?.close();
    this.agents = null;
    this.update({ agents: {}, agyDetail: '', pluginReports: [] });
  }

  stop() {
    this.running = false;
    ++this.generation;
    clearTimeout(this.timer);
    this.stopBrowserRelay();
    this.stopAgents();
    this.stopBridge();
    if (this.socket) {
      const socket = this.socket;
      socket.close();
      const terminate = setTimeout(() => socket.terminate(), 1000);
      terminate.unref();
      this.socket = null;
    }
    this.update({ relay: 'offline', webs: [], detail: '已断开连接', reconnecting: false, ...(!this.terminals && { bridge: 'offline', sessions: [] }) });
  }
}
