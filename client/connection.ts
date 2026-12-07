import { pluginReports } from '../shared/plugin-reports.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { TerminalSession } from '../shared/terminal.ts';
import type { ConnectionAgents } from './agents/registry.ts';
import type { AgentDefinition } from './agents/manager.ts';
import type { AgentCall } from '../shared/agents.ts';
import type { Verifier } from '../shared/device-auth.ts';
import { validateBrowserId, validateBrowserInfo, validateFingerprint, type BlockRule, type RemoteWeb } from '../shared/web-access.ts';
/** What the Server needs to register this device; read at every (re)connect. */
export interface HelloIdentity { deviceId: string; secret: string; verifier: Verifier }
export interface ConnectionConfig extends ConnectionAgents { serverUrl: string; token: string; name: string }
export interface BridgeCommand { command: string; args: string[]; cwd: string }
export interface ConnectionState {
  relay: string; bridge: string; detail: string; sessions: TerminalSession[];
  pluginReports: import('./agy/plugins.ts').PluginReport[]; agents: Record<string, { detail: string; reports: unknown[] }>;
  reconnecting: boolean; agyDetail?: string;
  /** Browsers using this device right now, as reported by the Server. */
  webs: RemoteWeb[];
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
import { MAX_FRAME_BYTES, parseMessage, relayUrl, requireId, requireString, validateInput, validateScroll, validateScrollbackRequest } from '../shared/protocol.ts';
import path from 'node:path';
import { AgentManager } from './agents/manager.ts';
import type { HostMessage, PowerShellHost } from './terminal/powershell.ts';
import { agentDefinitions } from './agents/registry.ts';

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
  private bridgeReady = false;
  private agents: AgentManager<ConnectionAgents> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Windows: PowerShell sessions owned by the Client; they outlive Server reconnects. */
  readonly terminals: PowerShellHost | null;
  /** The PowerShell host forwards to the Server only between `registered` and close. */
  private terminalsOnline = false;
  private bridgeCommand: BridgeCommand;
  private packagedBridge: boolean;
  constructor({ root, identity, blocklist = () => [], agents = agentDefinitions, terminals = null, bridge }: { root: string; identity: () => HelloIdentity; blocklist?: () => BlockRule[]; agents?: AgentDefinition<ConnectionAgents>[]; terminals?: PowerShellHost | null; bridge?: BridgeCommand }) {
    super();
    this.root = root; this.identity = identity; this.blocklist = blocklist; this.agentDefinitions = agents;
    this.terminals = terminals;
    this.packagedBridge = Boolean(bridge);
    this.bridgeCommand = bridge ?? { command: path.join(root, '.venv/bin/python'), args: ['-u', path.join(root, 'client/bridge/iterm_bridge.py')], cwd: root };
    this.state = { relay: 'offline', bridge: terminals ? 'ready' : 'offline', detail: '尚未连接', sessions: [], pluginReports: [], agents: {}, reconnecting: false, webs: [] };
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

  get terminalName() { return this.terminals ? 'PowerShell' : 'iTerm2'; }

  /** A new PowerShell session from the desktop window; iTerm2 sessions are opened in iTerm2. */
  createTerminal() {
    if (!this.terminals) throw new Error('iTerm2 会话请在 iTerm2 中新建');
    return this.terminals.create();
  }

  closeTerminal(sessionId: string) {
    if (!this.terminals) throw new Error('iTerm2 会话请在 iTerm2 中关闭');
    this.terminals.close(requireId(sessionId, '会话 ID'));
  }

  private fromTerminals(message: HostMessage) {
    if (message.type === 'status') this.update({ bridge: String(message.status), ...(this.terminalsOnline && { detail: String(message.detail) }) });
    else if (message.type === 'sessions') this.update({ sessions: message.sessions as TerminalSession[] });
    if (this.terminalsOnline) this.send(message);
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
    let alive = true;
    const heartbeat = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (!alive) { socket.terminate(); return; }
      alive = false;
      socket.ping();
    }, 20_000);
    socket.on('pong', () => { alive = true; });
    socket.on('open', () => {
      if (generation !== this.generation) return;
      const { deviceId, secret, verifier } = this.identity();
      // The block list travels with hello so blocked browsers never get in while it is on its way.
      this.send({ type: 'hello', deviceId, name: this.config.name, secret, verifier, blocklist: this.blocklist() });
    });
    socket.on('message', raw => {
      if (generation !== this.generation) return;
      try {
        const message = parseMessage(raw.toString());
        if (message.type === 'registered') {
          this.retry = 0;
          this.update({ relay: 'online', reconnecting: false, detail: 'Server 已连接' });
          this.startBridge();
          const manager = new AgentManager(this.agentDefinitions, msg => this.send(msg), (id, detail, reports) => {
            if (this.agents !== manager || generation !== this.generation) return;
            this.update({ agents: { ...this.state.agents, [id]: { detail, reports } },
              ...(id === 'agy' && { agyDetail: detail, pluginReports: pluginReports(reports) }) });
          });
          this.agents = manager;
          void manager.start(this.config);
        } else if (message.type === 'webs') {
          this.update({ webs: remoteWebs(message.webs) });
        } else if (message.type === 'agent-call') {
          requireId(message.requestId);
          requireId(message.sessionId);
          if (this.agents) void this.agents.handle(message.provider, message as AgentCall);
          else this.send({ type: 'agent-result', provider: message.provider, requestId: message.requestId, error: '本机已停止共享' });
        } else if (message.type === 'watch') {
          if (!Array.isArray(message.sessionIds) || message.sessionIds.length > 32) throw new Error('订阅格式无效');
          message.sessionIds.forEach((id: unknown) => requireId(id));
          if (this.bridgeReady) this.writeBridge(message);
        } else if (message.type === 'terminal-create' || message.type === 'terminal-close') {
          requireId(message.requestId);
          if (message.type === 'terminal-close') requireId(message.sessionId);
          if (!this.terminals || !this.bridgeReady) this.send({ type: `${message.type}-result`, requestId: message.requestId, error: this.terminals ? 'PowerShell 尚未就绪' : 'iTerm2 会话请在本机 iTerm2 中新建或关闭' });
          else this.writeBridge(message);
        } else if (message.type === 'input') {
          requireId(message.requestId);
          requireId(message.sessionId);
          validateInput(message.text);
          if (!this.bridgeReady) this.send({ type: 'input-result', requestId: message.requestId, error: `${this.terminalName} 尚未就绪，输入未发送` });
          else this.writeBridge(message);
        } else if (message.type === 'scrollback') {
          requireId(message.requestId);
          requireId(message.sessionId);
          const before = validateScrollbackRequest(message.before);
          if (!this.bridgeReady) this.send({ type: 'scrollback-result', requestId: message.requestId, error: `${this.terminalName} 尚未就绪` });
          else {
            try { this.writeBridge({ type: 'scrollback', requestId: message.requestId, sessionId: message.sessionId, before }); }
            catch (error) { this.send({ type: 'scrollback-result', requestId: message.requestId, error: errorMessage(error) }); }
          }
        } else if (message.type === 'scroll') {
          requireId(message.requestId);
          requireId(message.sessionId);
          const scroll = validateScroll(message);
          if (!this.bridgeReady) this.send({ type: 'scroll-result', requestId: message.requestId, error: `${this.terminalName} 尚未就绪` });
          else {
            try { this.writeBridge({ type: 'scroll', requestId: message.requestId, sessionId: message.sessionId, ...scroll }); }
            catch (error) { this.send({ type: 'scroll-result', requestId: message.requestId, error: errorMessage(error) }); }
          }
        } else throw new Error('Server 返回未知消息');
      } catch (error) {
        this.update({ detail: errorMessage(error) });
        socket.close(1008, '协议错误');
      }
    });
    socket.on('error', error => { if (generation === this.generation) this.update({ detail: `连接失败：${errorMessage(error)}` }); });
    socket.on('close', (code, reason) => {
      clearInterval(heartbeat);
      if (generation !== this.generation) return;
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
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.retry++, 5));
        this.update({ reconnecting: true, detail: `${this.state.detail}；${delay / 1000} 秒后重连` });
        this.timer = setTimeout(() => this.connect(), delay);
      }
    });
  }

  writeBridge(message: Record<string, unknown> & { type: string }) {
    if (this.terminals) {
      if (this.terminalsOnline) this.terminals.handle(message);
      return;
    }
    const input = this.child?.stdin;
    if (!input || input.destroyed || input.writableLength > 64 * 1024) throw new Error('本机终端通道繁忙，输入未发送');
    input.write(`${JSON.stringify(message)}\n`);
  }

  startBridge() {
    this.stopBridge();
    if (this.terminals) {
      this.terminalsOnline = this.bridgeReady = true;
      this.terminals.announce();
      return;
    }
    this.update({ bridge: 'connecting', sessions: [], detail: '正在连接 iTerm2，请留意本机授权提示' });
    this.send({ type: 'status', status: 'connecting', detail: this.state.detail });
    const env = { ...process.env };
    delete env.CLIENT_TOKEN;
    delete env.WEB_TOKEN;
    const { command, args, cwd } = this.bridgeCommand;
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], env });
    this.child = child;
    let buffer = '', diagnostic = '';
    const fail = (message: string) => {
      if (this.child !== child) return;
      this.bridgeReady = false;
      this.update({ bridge: 'error', detail: message, sessions: [] });
      this.send({ type: 'status', status: 'error', detail: message.slice(0, 1000) });
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-3000); });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (this.child !== child) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES * 2) { fail('iTerm2 数据超过缓冲上限'); child.kill(); return; }
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try {
          const message = parseMessage(line);
          if (message.type === 'status') {
            this.bridgeReady = message.status === 'ready';
            this.update({ bridge: message.status, detail: message.detail });
          } else if (message.type === 'sessions') this.update({ sessions: message.sessions });
          this.send(message);
        } catch (error) { fail(`iTerm2 数据错误：${errorMessage(error)}`); child.kill(); return; }
      }
    });
    child.stdin.on('error', error => { fail(`iTerm2 输入通道断开：${errorMessage(error)}`); child.kill(); });
    child.on('error', error => fail(`无法启动本机桥接：${errorMessage(error)}。${this.packagedBridge ? '请重新安装 LinkDeck' : '请运行 pnpm run setup'}`));
    child.on('exit', code => {
      if (this.child !== child) return;
      fail(`iTerm2 连接结束（${code ?? 'signal'}）。请确认 iTerm2 已运行、Python API 已开启并允许授权。${diagnostic.slice(-350)}`);
      this.child = null;
    });
  }

  retryBridge() {
    if (this.state.relay !== 'online') throw new Error('请先连接 Server');
    this.startBridge();
  }

  stopBridge() {
    this.bridgeReady = false;
    if (this.terminals && this.terminalsOnline) {
      // Shells keep running; only the frames for Server viewers stop.
      this.terminalsOnline = false;
      this.terminals.watch([]);
    }
    const child = this.child;
    this.child = null;
    if (child) {
      child.kill('SIGTERM');
      const kill = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 1000);
      kill.unref();
    }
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
