import { pluginReports } from '../shared/plugin-reports.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { TerminalSession } from '../shared/terminal.ts';
import type { ConnectionAgents } from './agents/registry.ts';
import type { AgentDefinition } from './agents/manager.ts';
import type { AgentCall } from '../shared/agents.ts';
export interface ConnectionConfig extends ConnectionAgents { serverUrl: string; token: string; name: string }
export interface ConnectionState {
  relay: string; bridge: string; detail: string; sessions: TerminalSession[];
  pluginReports: import('./agy/plugins.ts').PluginReport[]; agents: Record<string, { detail: string; reports: unknown[] }>;
  reconnecting: boolean; agyDetail?: string;
}
import { errorMessage } from '../shared/errors.ts';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { MAX_FRAME_BYTES, parseMessage, relayUrl, requireId, requireString, validateInput, validateScroll, validateScrollbackRequest } from '../shared/protocol.ts';
import path from 'node:path';
import { AgentManager } from './agents/manager.ts';
import { agentDefinitions } from './agents/registry.ts';

export class Connection extends EventEmitter {
  readonly root: string;
  readonly deviceId: string;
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
  constructor({ root, deviceId, agents = agentDefinitions }: { root: string; deviceId: string; agents?: AgentDefinition<ConnectionAgents>[] }) {
    super();
    this.root = root; this.deviceId = deviceId; this.agentDefinitions = agents;
    this.state = { relay: 'offline', bridge: 'offline', detail: '尚未连接', sessions: [], pluginReports: [], agents: {}, reconnecting: false };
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
      if (generation === this.generation) this.send({ type: 'hello', deviceId: this.deviceId, name: this.config.name });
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
        } else if (message.type === 'agent-call') {
          requireId(message.requestId);
          requireId(message.sessionId);
          if (this.agents) void this.agents.handle(message.provider, message as AgentCall);
          else this.send({ type: 'agent-result', provider: message.provider, requestId: message.requestId, error: '本机已停止共享' });
        } else if (message.type === 'watch') {
          if (!Array.isArray(message.sessionIds) || message.sessionIds.length > 32) throw new Error('订阅格式无效');
          message.sessionIds.forEach((id: unknown) => requireId(id));
          if (this.bridgeReady) this.writeBridge(message);
        } else if (message.type === 'input') {
          requireId(message.requestId);
          requireId(message.sessionId);
          validateInput(message.text);
          if (!this.bridgeReady) this.send({ type: 'input-result', requestId: message.requestId, error: 'iTerm2 尚未就绪，输入未发送' });
          else this.writeBridge(message);
        } else if (message.type === 'scrollback') {
          requireId(message.requestId);
          requireId(message.sessionId);
          const before = validateScrollbackRequest(message.before);
          if (!this.bridgeReady) this.send({ type: 'scrollback-result', requestId: message.requestId, error: 'iTerm2 尚未就绪' });
          else {
            try { this.writeBridge({ type: 'scrollback', requestId: message.requestId, sessionId: message.sessionId, before }); }
            catch (error) { this.send({ type: 'scrollback-result', requestId: message.requestId, error: errorMessage(error) }); }
          }
        } else if (message.type === 'scroll') {
          requireId(message.requestId);
          requireId(message.sessionId);
          const scroll = validateScroll(message);
          if (!this.bridgeReady) this.send({ type: 'scroll-result', requestId: message.requestId, error: 'iTerm2 尚未就绪' });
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
      this.update({ relay: 'offline', bridge: 'offline', sessions: [] });
      if (code === 1008 || code === 4000) {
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

  writeBridge(message: unknown) {
    const input = this.child?.stdin;
    if (!input || input.destroyed || input.writableLength > 64 * 1024) throw new Error('本机终端通道繁忙，输入未发送');
    input.write(`${JSON.stringify(message)}\n`);
  }

  startBridge() {
    this.stopBridge();
    this.update({ bridge: 'connecting', sessions: [], detail: '正在连接 iTerm2，请留意本机授权提示' });
    this.send({ type: 'status', status: 'connecting', detail: this.state.detail });
    const python = path.join(this.root, '.venv/bin/python');
    const env = { ...process.env };
    delete env.CLIENT_TOKEN;
    delete env.WEB_TOKEN;
    const child = spawn(python, ['-u', path.join(this.root, 'client/bridge/iterm_bridge.py')], { cwd: this.root, stdio: ['pipe', 'pipe', 'pipe'], env });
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
    child.on('error', error => fail(`无法启动本机桥接：${errorMessage(error)}。请运行 npm run setup`));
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
    this.update({ relay: 'offline', bridge: 'offline', sessions: [], detail: '已断开连接', reconnecting: false });
  }
}
