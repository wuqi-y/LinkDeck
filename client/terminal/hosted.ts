import { randomUUID } from 'node:crypto';
import { chmodSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import pkg from '@xterm/headless';
import type { Terminal as XTerm } from '@xterm/headless';
import { errorMessage } from '../../shared/errors.ts';
import { MAX_HISTORY_LINES, MAX_INPUT_BYTES, MAX_SCROLL_STEPS, SCROLLBACK_PAGE_LINES } from '../../shared/protocol.ts';
import { MAX_HOSTED_TERMINALS, type TerminalKind, type TerminalSession } from '../../shared/terminal.ts';
import { cleanText, historySuffix, readRow, screenFrame } from './screen.ts';

const { Terminal } = pkg;
const COLS = 120, ROWS = 30;
const FRAME_INTERVAL = 100, SCROLL_FRAME_INTERVAL = 1000 / 30, SCROLL_FAST_MS = 1000;
const ACTIVITY_STEP_MS = 15_000, CATALOG_INTERVAL = 2000;
const encoder = new TextEncoder();

export interface PtyProcess {
  readonly pid?: number;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  kill(): void;
}
export type SpawnPty = (file: string, args: string[], options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }) => PtyProcess;
export type HostMessage = Record<string, unknown> & { type: string };

const HOST_SETTINGS = /^(?:ELECTRON_|REMOTE_SSH_|ITERM_)|^(?:NODE_OPTIONS|CLIENT_TOKEN|WEB_TOKEN)$/i;
const PARENT_TERMINAL = /^(?:TERM_PROGRAM(?:_VERSION)?|TERM_SESSION_ID|TMUX(?:_PANE)?|STY|WINDOW(?:ID)?|TERMCAP|COLUMNS|LINES)$/i;

/** Keep the login environment while dropping client secrets and parent terminal state. */
export function shellEnv(env: NodeJS.ProcessEnv = process.env) {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || HOST_SETTINGS.test(key) || PARENT_TERMINAL.test(key)) continue;
    result[key] = value;
  }
  return result;
}

/** Load the optional native dependency when the first hosted session is opened. */
declare const __CLIENT_BUILD__: boolean | undefined;
export function loadPty(): SpawnPty {
  const packaged = typeof __CLIENT_BUILD__ !== 'undefined' && __CLIENT_BUILD__;
  const require = createRequire(import.meta.url);
  let pty: { spawn: SpawnPty };
  try {
    if (process.platform === 'darwin' && !packaged) {
      // node-pty 1.1.0's npm prebuild loses its executable bit. Installed apps fix it when staging.
      const helper = join(dirname(require.resolve('node-pty/package.json')), `prebuilds/darwin-${process.arch}/spawn-helper`);
      const { mode } = statSync(helper);
      if (!(mode & constants.S_IXUSR)) chmodSync(helper, mode | constants.S_IXUSR);
    }
    pty = require('node-pty') as { spawn: SpawnPty };
  } catch (error) {
    const help = packaged ? '请重新安装 LinkDeck' : '请在项目目录重新运行 pnpm install --frozen-lockfile';
    throw new Error(`无法加载 node-pty，${help}：${errorMessage(error)}`, { cause: error });
  }
  return (file, args, options) => pty.spawn(file, args, options);
}

/** Absolute row numbers for the normal buffer: rows dropped from the scrollback keep counting. */
class RowBase {
  private lines: { length: number; onTrim?: (listener: (n: number) => void) => { dispose(): void } } | null = null;
  private subscription: { dispose(): void } | undefined;
  private dropped = 0;
  constructor(private term: XTerm) { this.bind(); }
  private bind() {
    // xterm has no public trim event; @xterm/headless is pinned, and without the
    // internal list numbering only restarts after `clear`.
    const lines = (this.term as unknown as { _core?: { _bufferService?: { buffers?: { normal?: { lines?: RowBase['lines'] } } } } })._core?._bufferService?.buffers?.normal?.lines ?? null;
    if (!lines || lines === this.lines) return;
    // A full reset (RIS) creates a new buffer; continue after the old rows.
    if (this.lines) this.dropped += this.lines.length;
    this.subscription?.dispose();
    this.lines = lines;
    this.subscription = lines.onTrim?.(n => { this.dropped += n; });
  }
  get value() { this.bind(); return this.dropped; }
  dispose() { this.subscription?.dispose(); }
}

interface Session {
  id: string; number: number; pty: PtyProcess; term: XTerm; rows: RowBase;
  title: string; cwd: string; activeAt: number;
  cache: (ReturnType<typeof screenFrame> & { history: { first: number; top: number; lines: string[] } }) | null;
  timer: ReturnType<typeof setTimeout> | undefined; lastSent: number; fastUntil: number;
  disposables: { dispose(): void }[];
}

export interface HostedTerminalOptions {
  spawnPty?: SpawnPty; home?: string; env?: Record<string, string>; load?: () => SpawnPty;
}

interface ShellProfile {
  kind: Exclude<TerminalKind, 'iterm2'>;
  name: string; label: string; prefix: string;
  shell: string; args: string[];
  cwdOsc: number; readCwd(data: string): string | null;
  processDirectories?(pids: number[]): Promise<Map<number, string>>;
}

/** Owns PTYs across Server reconnects and streams their xterm screens on demand. */
export class HostedTerminal {
  private sessions = new Map<string, Session>();
  private watched = new Set<string>();
  private listener: (message: HostMessage) => void = () => {};
  private catalogTimer: ReturnType<typeof setInterval> | undefined;
  private lastCatalog = '';
  private pendingDirectoryChecks = new Set<number>();
  private checkingDirectories = false;
  private counter = 0;
  private spawnPty: SpawnPty | null;
  private readonly home: string;
  private readonly env: Record<string, string>;
  private readonly loadPty: () => SpawnPty;

  constructor(private readonly profile: ShellProfile, { spawnPty, home = homedir(), env = shellEnv(), load = loadPty }: HostedTerminalOptions = {}) {
    this.spawnPty = spawnPty ?? null;
    this.loadPty = load;
    this.home = home;
    this.env = env;
  }

  get kind() { return this.profile.kind; }
  get name() { return this.profile.name; }
  has(id: string) { return this.sessions.has(id); }

  /** One receiver at a time (the Connection); it decides what reaches the Server. */
  listen(listener: (message: HostMessage) => void) {
    this.listener = listener;
    this.catalogTimer ??= setInterval(() => { this.publish(); void this.refreshDirectories(); }, CATALOG_INTERVAL);
    this.catalogTimer.unref?.();
  }

  private emit(message: HostMessage) { this.listener(message); }

  /** Status and catalog for a new Server connection. Screens follow the next `watch`. */
  announce() {
    this.watched.clear();
    this.emit({ type: 'status', status: 'ready', detail: `${this.profile.label} 已就绪`, terminal: this.kind });
    this.publish(true);
  }

  catalog(): TerminalSession[] {
    return [...this.sessions.values()].map(session => ({
      // Each shell is its own tab; the window title it sets is the pane title.
      id: session.id, title: (session.title || this.name).slice(0, 512), window: '1', tab: String(session.number),
      tabTitle: `${this.name} ${session.number}`, cwd: session.cwd.slice(0, 4096),
      ...(session.activeAt && { activeAt: Math.floor(session.activeAt / ACTIVITY_STEP_MS) * ACTIVITY_STEP_MS }),
    }));
  }

  private publish(force = false) {
    const sessions = this.catalog(), body = JSON.stringify(sessions);
    if (!force && body === this.lastCatalog) return;
    this.lastCatalog = body;
    this.emit({ type: 'sessions', sessions });
  }

  private async refreshDirectories() {
    if (!this.profile.processDirectories || this.checkingDirectories || !this.pendingDirectoryChecks.size) return;
    const pids = [...this.pendingDirectoryChecks];
    this.pendingDirectoryChecks.clear();
    this.checkingDirectories = true;
    try {
      const paths = await this.profile.processDirectories(pids);
      for (const session of this.sessions.values()) {
        const path = session.pty.pid && paths.get(session.pty.pid);
        if (path) session.cwd = path;
      }
      this.publish();
    } catch (error) { console.warn('无法读取终端工作目录', errorMessage(error)); }
    finally { this.checkingDirectories = false; }
  }

  create(cwd = this.home): string {
    if (this.sessions.size >= MAX_HOSTED_TERMINALS) throw new Error(`最多同时打开 ${MAX_HOSTED_TERMINALS} 个 ${this.name} 会话`);
    this.spawnPty ??= this.loadPty();
    const pty = this.spawnPty(this.profile.shell, this.profile.args, { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd, env: this.env });
    const term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 5000, allowProposedApi: true });
    const id = `${this.profile.prefix}-${randomUUID()}`;
    const session: Session = { id, number: ++this.counter, pty, term, rows: new RowBase(term), title: '', cwd, activeAt: Date.now(), cache: null, timer: undefined, lastSent: 0, fastUntil: 0, disposables: [] };
    this.sessions.set(id, session);
    session.disposables.push(
      // Answers to terminal queries (cursor position, device attributes) go back to the shell.
      term.onData(data => pty.write(data)), term.onBinary(data => pty.write(data)),
      term.onTitleChange(title => { session.title = cleanText(title); }),
      term.parser.registerOscHandler(this.profile.cwdOsc, data => {
        const cwd = this.profile.readCwd(data);
        if (cwd === null) return false;
        session.cwd = cleanText(cwd);
        this.publish();
        return true;
      }),
      pty.onData(data => term.write(data, () => { session.activeAt = Date.now(); this.dirty(session); })),
      pty.onExit(({ exitCode }) => this.ended(session, `${this.name} 已退出（代码 ${exitCode}）`)),
    );
    this.publish();
    return id;
  }

  close(id: string) {
    const session = this.require(id);
    this.ended(session, '会话已关闭');
    try { session.pty.kill(); } catch { /* already exited */ }
  }

  private ended(session: Session, reason: string) {
    if (this.sessions.get(session.id) !== session) return;
    this.sessions.delete(session.id);
    clearTimeout(session.timer);
    for (const item of session.disposables) item.dispose();
    session.rows.dispose();
    session.term.dispose();
    if (this.watched.delete(session.id)) this.emit({ type: 'session-error', sessionId: session.id, error: reason });
    this.publish();
  }

  private require(id: unknown) {
    const session = typeof id === 'string' ? this.sessions.get(id) : undefined;
    if (!session) throw new Error(`此 ${this.name} 会话已关闭`);
    return session;
  }

  /** Commands from the Server: the iTerm2 bridge set plus create and close. */
  handle(message: HostMessage) {
    const requestId = message.requestId;
    const reply = (type: string, error: unknown, value?: unknown) => this.emit({ type, requestId, error: error == null ? null : (errorMessage(error).slice(0, 1000) || '未知错误'), ...(value !== undefined && { value }) });
    if (message.type === 'watch') return this.watch(message.sessionIds as string[]);
    const result = `${message.type}-result`;
    try {
      if (message.type === 'input') {
        const text = message.text;
        if (typeof text !== 'string' || !text || encoder.encode(text).length > MAX_INPUT_BYTES) throw new Error('输入格式无效或超过 16 KiB');
        const session = this.require(message.sessionId);
        session.pty.write(text);
        // Login shells without OSC 7 still expose their cwd to the local OS after a command.
        if (this.profile.processDirectories && session.pty.pid && /[\r\n]/.test(text)) this.pendingDirectoryChecks.add(session.pty.pid);
        reply(result, null);
      } else if (message.type === 'scrollback') reply(result, null, this.scrollback(this.require(message.sessionId), message.before as number));
      else if (message.type === 'scroll') { this.scroll(this.require(message.sessionId), message); reply(result, null); }
      else if (message.type === 'terminal-create') reply(result, null, { sessionId: this.create() });
      else if (message.type === 'terminal-close') { this.close(message.sessionId as string); reply(result, null); }
      else throw new Error('未知的终端命令');
    } catch (error) { reply(result, error); }
  }

  watch(ids: string[]) {
    const wanted = new Set(ids);
    for (const id of this.watched) if (!wanted.has(id)) {
      this.watched.delete(id);
      const session = this.sessions.get(id);
      if (session) { clearTimeout(session.timer); session.timer = undefined; session.cache = null; }
    }
    for (const id of wanted) {
      const session = this.sessions.get(id);
      if (!session) { this.emit({ type: 'session-error', sessionId: id, error: `此 ${this.name} 会话已关闭` }); continue; }
      if (session.cache) this.emit(session.cache);
      if (!this.watched.has(id)) { this.watched.add(id); this.dirty(session); }
    }
  }

  private dirty(session: Session) {
    if (!this.watched.has(session.id) || session.timer) return;
    const interval = Date.now() < session.fastUntil ? SCROLL_FRAME_INTERVAL : FRAME_INTERVAL;
    session.timer = setTimeout(() => {
      session.timer = undefined;
      if (this.sessions.get(session.id) !== session || !this.watched.has(session.id)) return;
      try { this.flush(session); }
      catch (error) { this.watched.delete(session.id); this.emit({ type: 'session-error', sessionId: session.id, error: errorMessage(error).slice(0, 1000) }); }
      session.lastSent = Date.now();
    }, Math.max(0, interval - (Date.now() - session.lastSent)));
  }

  /** Sends the screen when it changed; viewers that have the older rows get only new ones. */
  flush(session: Session) {
    const { term } = session, normal = term.buffer.normal, base = session.rows.value;
    const top = base + normal.baseY;
    let first = Math.max(base, top - MAX_HISTORY_LINES);
    const previous = session.cache?.history;
    let kept: string[] = [], from = first;
    if (previous && previous.first <= top && first <= previous.top && previous.top <= top) {
      first = Math.max(first, previous.first);
      kept = previous.lines.slice(first - previous.first);
      from = previous.top;
    }
    const added: string[] = [];
    for (let row = from; row < top; row++) added.push(readRow(normal, row - base, term.cols, 0, null));
    const screen = screenFrame(term, session.id);
    const lines = historySuffix([...kept, ...added], screen);
    first = top - lines.length;
    const frame = { ...screen, history: { first, top, lines } };
    if (session.cache && JSON.stringify(session.cache) === JSON.stringify(frame)) return;
    session.cache = frame;
    this.emit({ ...frame, history: { first, top, lines: lines.slice(Math.max(0, from - first)) } });
  }

  scrollback(session: Session, before: number) {
    if (!Number.isSafeInteger(before) || before < 0) throw new Error('终端历史位置无效');
    const { term } = session, normal = term.buffer.normal, floor = session.rows.value;
    const end = Math.min(before, floor + normal.baseY), start = Math.min(end, Math.max(floor, end - SCROLLBACK_PAGE_LINES));
    const rows: string[] = [];
    for (let row = start; row < end; row++) rows.push(readRow(normal, row - floor, term.cols, 0, null));
    const lines = historySuffix(rows, { type: 'scrollback-result', requestId: 'x'.repeat(160), error: null });
    return { first: end - lines.length, top: end, floor: Math.min(floor, end - lines.length), cols: term.cols, lines };
  }

  /** The wheel reaches a program that enabled mouse reporting as SGR wheel events, as in iTerm2. */
  scroll(session: Session, message: Record<string, unknown>) {
    const steps = message.lines as number;
    if (!Number.isInteger(steps) || !steps || Math.abs(steps) > MAX_SCROLL_STEPS) throw new Error('滚动请求无效');
    if (session.term.modes.mouseTrackingMode === 'none') throw new Error('当前程序没有开启鼠标滚动');
    const cell = (value: unknown, limit: number) => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= limit ? value as number : Math.ceil(limit / 2);
    const x = cell(message.x, session.term.cols), y = cell(message.y, session.term.rows);
    session.pty.write(`\x1b[<${steps < 0 ? 64 : 65};${x};${y}M`.repeat(Math.abs(steps)));
    session.fastUntil = Date.now() + SCROLL_FAST_MS;
  }

  /** Ends every shell; called when the Client quits. */
  dispose() {
    clearInterval(this.catalogTimer);
    this.catalogTimer = undefined;
    for (const session of [...this.sessions.values()]) {
      this.sessions.delete(session.id);
      clearTimeout(session.timer);
      for (const item of session.disposables) item.dispose();
      session.rows.dispose();
      session.term.dispose();
      try { session.pty.kill(); } catch { /* already exited */ }
    }
    this.watched.clear();
  }
}
