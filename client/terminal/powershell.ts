import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import pkg from '@xterm/headless';
import type { Terminal as XTerm } from '@xterm/headless';
import { errorMessage } from '../../shared/errors.ts';
import { MAX_HISTORY_LINES, MAX_INPUT_BYTES, MAX_SCROLL_STEPS, SCROLLBACK_PAGE_LINES } from '../../shared/protocol.ts';
import type { TerminalSession } from '../../shared/terminal.ts';
import { cleanText, historySuffix, readRow, screenFrame } from './screen.ts';

const { Terminal } = pkg;
export const COLS = 120, ROWS = 30, MAX_TERMINALS = 16;
const FRAME_INTERVAL = 100, SCROLL_FRAME_INTERVAL = 1000 / 30, SCROLL_FAST_MS = 1000;
const ACTIVITY_STEP_MS = 15_000, CATALOG_INTERVAL = 2000;
const encoder = new TextEncoder();

export interface PtyProcess {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  kill(): void;
}
export type SpawnPty = (file: string, args: string[], options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }) => PtyProcess;
export type HostMessage = Record<string, unknown> & { type: string };

/** Prefers PowerShell 7 (pwsh) and falls back to Windows PowerShell, which every Windows has. */
export function findPowerShell(env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = existsSync) {
  const dirs = (env.PATH ?? env.Path ?? '').split(';').filter(Boolean);
  const pwsh = [...dirs.map(dir => path.win32.join(dir, 'pwsh.exe')), path.win32.join(env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')].find(exists);
  return pwsh ?? path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

// The prompt reports the current folder with OSC 9;9 (as Windows Terminal reads it),
// keeping whatever prompt the user's profile defined.
const PROMPT_HOOK = String.raw`$global:__remoteSshPrompt = $function:prompt
function global:prompt {
  $location = $executionContext.SessionState.Path.CurrentLocation
  $osc = if ($location.Provider.Name -eq 'FileSystem') { "$([char]27)]9;9;$($location.ProviderPath)$([char]7)" } else { '' }
  $osc + (& $global:__remoteSshPrompt)
}`;
export const powershellArgs = () => ['-NoLogo', '-NoExit', '-EncodedCommand', Buffer.from(PROMPT_HOOK, 'utf16le').toString('base64')];

/** The Client's environment without its own secrets and Electron/Node switches. */
export function shellEnv(env: NodeJS.ProcessEnv = process.env) {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || /^(?:ELECTRON_|REMOTE_SSH_)/i.test(key) || /^(?:NODE_OPTIONS|CLIENT_TOKEN|WEB_TOKEN)$/i.test(key)) continue;
    result[key] = value;
  }
  return result;
}

/** node-pty is optional and native; it is loaded only where PowerShell terminals are used. */
declare const __CLIENT_BUILD__: boolean | undefined;
export function loadPty(): SpawnPty {
  let pty: { spawn: SpawnPty };
  try { pty = createRequire(import.meta.url)('node-pty') as { spawn: SpawnPty }; }
  catch (error) {
    const help = typeof __CLIENT_BUILD__ !== 'undefined' && __CLIENT_BUILD__ ? '请重新安装 LinkDeck' : '请在项目目录重新运行 pnpm install --frozen-lockfile';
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

/**
 * PowerShell sessions hosted by the Client (Windows has no iTerm2). Speaks the
 * same messages as the iTerm2 bridge, and lives as long as the Client process, so
 * a Server reconnect keeps every shell running.
 */
export class PowerShellHost {
  private sessions = new Map<string, Session>();
  private watched = new Set<string>();
  private listener: (message: HostMessage) => void = () => {};
  private catalogTimer: ReturnType<typeof setInterval> | undefined;
  private lastCatalog = '';
  private counter = 0;
  private spawnPty: SpawnPty | null;
  private readonly shell: string;
  private readonly home: string;
  private readonly env: Record<string, string>;
  private loadPty: () => SpawnPty;

  constructor({ spawnPty, shell, home = homedir(), env = shellEnv(), load = loadPty }: { spawnPty?: SpawnPty; shell?: string; home?: string; env?: Record<string, string>; load?: () => SpawnPty } = {}) {
    this.spawnPty = spawnPty ?? null; this.loadPty = load;
    this.shell = shell ?? findPowerShell(); this.home = home; this.env = env;
  }

  get label() { return /pwsh(?:\.exe)?$/i.test(this.shell) ? 'PowerShell 7' : 'Windows PowerShell'; }

  /** One receiver at a time (the Connection); it decides what reaches the Server. */
  listen(listener: (message: HostMessage) => void) {
    this.listener = listener;
    this.catalogTimer ??= setInterval(() => this.publish(), CATALOG_INTERVAL);
    this.catalogTimer.unref?.();
  }

  private emit(message: HostMessage) { this.listener(message); }

  /** Status and catalog for a new Server connection. Screens follow the next `watch`. */
  announce() {
    this.watched.clear();
    this.emit({ type: 'status', status: 'ready', detail: `${this.label} 已就绪`, terminal: 'powershell' });
    this.publish(true);
  }

  catalog(): TerminalSession[] {
    return [...this.sessions.values()].map(session => ({
      // Each shell is its own tab; the window title it sets is the pane title.
      id: session.id, title: (session.title || 'PowerShell').slice(0, 512), window: '1', tab: String(session.number),
      tabTitle: `PowerShell ${session.number}`, cwd: session.cwd.slice(0, 4096),
      ...(session.activeAt && { activeAt: Math.floor(session.activeAt / ACTIVITY_STEP_MS) * ACTIVITY_STEP_MS }),
    }));
  }

  private publish(force = false) {
    const sessions = this.catalog(), body = JSON.stringify(sessions);
    if (!force && body === this.lastCatalog) return;
    this.lastCatalog = body;
    this.emit({ type: 'sessions', sessions });
  }

  create(cwd = this.home): string {
    if (this.sessions.size >= MAX_TERMINALS) throw new Error(`最多同时打开 ${MAX_TERMINALS} 个 PowerShell 会话`);
    this.spawnPty ??= this.loadPty();
    const pty = this.spawnPty(this.shell, powershellArgs(), { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd, env: this.env });
    const term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 5000, allowProposedApi: true });
    const id = `ps-${randomUUID()}`;
    const session: Session = { id, number: ++this.counter, pty, term, rows: new RowBase(term), title: '', cwd, activeAt: Date.now(), cache: null, timer: undefined, lastSent: 0, fastUntil: 0, disposables: [] };
    this.sessions.set(id, session);
    session.disposables.push(
      // Answers to terminal queries (cursor position, device attributes) go back to the shell.
      term.onData(data => pty.write(data)), term.onBinary(data => pty.write(data)),
      term.onTitleChange(title => { session.title = cleanText(title); }),
      term.parser.registerOscHandler(9, data => {
        if (!data.startsWith('9;')) return false;
        session.cwd = cleanText(data.slice(2).replace(/^"(.*)"$/, '$1'));
        return true;
      }),
      pty.onData(data => term.write(data, () => { session.activeAt = Date.now(); this.dirty(session); })),
      pty.onExit(({ exitCode }) => this.ended(session, `PowerShell 已退出（代码 ${exitCode}）`)),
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
    if (!session) throw new Error('此 PowerShell 会话已关闭');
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
        this.require(message.sessionId).pty.write(text);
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
      if (!session) { this.emit({ type: 'session-error', sessionId: id, error: '此 PowerShell 会话已关闭' }); continue; }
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
      session.term.dispose();
      try { session.pty.kill(); } catch { /* already exited */ }
    }
    this.watched.clear();
  }
}
