import { MAX_HOSTED_TERMINALS, type ITerm2Status, type ScrollbackPage, type TerminalKind, type TerminalScreen, type TerminalSession } from './terminal.ts';
export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_HISTORY_LINES = 1000;
export const SCROLLBACK_PAGE_LINES = 500;
/** Wheel events forwarded to a full-screen program per request. */
export const MAX_SCROLL_STEPS = 10;
export const MAX_INPUT_BYTES = 16 * 1024;
export const MAX_SESSIONS = 512 + MAX_HOSTED_TERMINALS;
const encoder = new TextEncoder();

export function requireString(value: unknown, name: string, max = 200, min = 1) {
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    throw new Error(`${name} 格式无效`);
  }
  return value;
}

export function requireId(input: unknown, name = 'id') {
  const value = requireString(input, name, 160);
  if (!/^[\w:.-]+$/.test(value)) throw new Error(`${name} 格式无效`);
  return value;
}

export function parseMessage(raw: unknown) {
  if (typeof raw !== 'string' || encoder.encode(raw).length > MAX_FRAME_BYTES) {
    throw new Error('消息过大或格式无效');
  }
  const message = JSON.parse(raw);
  if (!message || Array.isArray(message) || typeof message !== 'object') {
    throw new Error('消息必须是对象');
  }
  requireString(message.type, '消息类型', 40);
  return message;
}

export function validateInput(input: unknown) {
  const text = requireString(input, '输入', MAX_INPUT_BYTES);
  if (encoder.encode(text).length > MAX_INPUT_BYTES) throw new Error('输入不能超过 16 KiB');
  return text;
}

function activeTime(value: unknown) {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error('会话活动时间无效');
  return value as number;
}

export function validateSessions(sessions: unknown): TerminalSession[] {
  if (!Array.isArray(sessions) || sessions.length > MAX_SESSIONS) throw new Error('会话列表无效');
  const ids = new Set();
  return sessions.map(session => {
    const id = requireId(session.id, '会话 ID');
    if (ids.has(id)) throw new Error('重复的会话 ID');
    ids.add(id);
    if (session.source !== undefined && session.source !== 'iterm2') throw new Error('会话来源无效');
    return {
      id,
      title: requireString(session.title, '会话标题', 512),
      window: requireString(session.window, '窗口', 160),
      tab: requireString(session.tab, '标签页', 160),
      ...(session.tabTitle !== undefined && { tabTitle: requireString(session.tabTitle, '标签名称', 1024, 0) }),
      ...(session.cwd !== undefined && { cwd: requireString(session.cwd, '工作目录', 8192, 0) }),
      ...(session.source !== undefined && { source: session.source }),
      ...(session.activeAt !== undefined && { activeAt: activeTime(session.activeAt) }),
    };
  });
}

export function terminalKind(value: unknown): TerminalKind {
  if (value === undefined || value === 'iterm2') return 'iterm2';
  if (value === 'shell' || value === 'powershell') return value;
  throw new Error('终端类型无效');
}

export function validateITerm2Status(value: unknown): ITerm2Status {
  const { status, detail } = (value ?? {}) as { status?: unknown; detail?: unknown };
  if (status !== 'offline' && status !== 'connecting' && status !== 'ready' && status !== 'error') throw new Error('iTerm2 状态无效');
  return { status, detail: requireString(detail ?? '', 'iTerm2 状态说明', 1000, 0) };
}

export function validateScreen(message: Record<string, unknown>): TerminalScreen {
  const sessionId = requireId(message.sessionId, '会话 ID');
  const { cols, rows, lines } = message;
  const cursor = message.cursor as { x: number; y: number } | undefined;
  if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < 1 || cols > 2000 ||
      typeof rows !== 'number' || !Number.isInteger(rows) || rows < 1 || rows > 1000 ||
      !Array.isArray(lines) || lines.length !== rows ||
      lines.some(line => typeof line !== 'string' || line.length > 16000) ||
      !cursor || !Number.isInteger(cursor.x) || !Number.isInteger(cursor.y) ||
      cursor.x < 0 || cursor.x > cols || cursor.y < 0 || cursor.y >= rows) {
    throw new Error('终端屏幕格式无效');
  }
  if (encoder.encode(lines.join('\n')).length > 512 * 1024) throw new Error('终端屏幕过大');
  const { styles } = message;
  if (styles !== undefined) {
    if (!Array.isArray(styles) || styles.length > 4096) throw new Error('屏幕样式数量无效');
    let lastRow = -1, lastEnd = 0;
    for (const run of styles) {
      if (!Array.isArray(run) || run.length !== 6) throw new Error('屏幕样式格式无效');
      const [row, start, end, fg, bg, flags] = run;
      if (!Number.isInteger(row) || row < 0 || row >= rows || row < lastRow ||
          !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end ||
          end > lines[row].length || (row === lastRow && start < lastEnd) ||
          ![fg, bg].every(color => typeof color === 'string' && /^(?:#[0-9a-f]{6})?$/.test(color)) ||
          !Number.isInteger(flags) || flags < 0 || flags > 7) throw new Error('屏幕样式范围无效');
      lastRow = row;
      lastEnd = end;
    }
  }
  const { alternate, mouse } = message;
  if ((alternate !== undefined && typeof alternate !== 'boolean') || (mouse !== undefined && typeof mouse !== 'boolean')) throw new Error('终端屏幕模式无效');
  const history = message.history as TerminalScreen['history'];
  if (history !== undefined) {
    if (!history || !Number.isSafeInteger(history.first) || !Number.isSafeInteger(history.top) ||
        history.first < 0 || history.top < history.first || history.top - history.first > MAX_HISTORY_LINES ||
        !Array.isArray(history.lines) || history.lines.length > history.top - history.first ||
        history.lines.some(line => typeof line !== 'string' || line.length > 16000 || /[\r\n]/.test(line))) {
      throw new Error('终端历史范围无效');
    }
  }
  return { type: 'screen', sessionId, cols, rows, lines, cursor, ...(styles && { styles: styles as NonNullable<TerminalScreen['styles']> }),
    ...(history && { history: { first: history.first, top: history.top, lines: history.lines } }),
    ...(alternate && { alternate: true }), ...(mouse && { mouse: true }) };
}

/** Older iTerm2 rows fetched on demand: `lines` are the rows [first, top) at width `cols`; `floor` is the oldest row iTerm2 still keeps. */
export function validateScrollbackPage(value: unknown): ScrollbackPage {
  const page = value as ScrollbackPage | null;
  if (!page || typeof page !== 'object' || ![page.first, page.top, page.floor].every(Number.isSafeInteger) ||
      page.floor < 0 || page.first < page.floor || page.top < page.first || page.top - page.first > SCROLLBACK_PAGE_LINES ||
      !Number.isInteger(page.cols) || page.cols < 1 || page.cols > 2000 ||
      !Array.isArray(page.lines) || page.lines.length !== page.top - page.first ||
      page.lines.some(line => typeof line !== 'string' || line.length > 16000 || /[\r\n]/.test(line))) {
    throw new Error('终端历史分页格式无效');
  }
  return { first: page.first, top: page.top, floor: page.floor, cols: page.cols, lines: page.lines };
}

export function validateScrollbackRequest(before: unknown) {
  if (!Number.isSafeInteger(before) || Number(before) < 0) throw new Error('终端历史位置无效');
  return before as number;
}

/** Wheel steps for a full-screen program (negative scrolls up), at an optional 1-based cell. */
export function validateScroll(message: { lines?: unknown; x?: unknown; y?: unknown }) {
  const { lines, x, y } = message;
  if (!Number.isInteger(lines) || lines === 0 || Math.abs(Number(lines)) > MAX_SCROLL_STEPS) throw new Error('滚动请求无效');
  const cell = (value: unknown, max: number) => value === undefined || (Number.isInteger(value) && Number(value) >= 1 && Number(value) <= max);
  if (!cell(x, 2000) || !cell(y, 1000)) throw new Error('滚动位置无效');
  return { lines: lines as number, ...(x !== undefined && { x: x as number }), ...(y !== undefined && { y: y as number }) };
}

export function relayUrl(value: unknown) {
  const url = new URL(requireString(value, 'Server 地址', 2048));
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('请填写 Server 根地址，例如 https://terminal.example.com');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!local && !['https:', 'wss:'].includes(url.protocol)) {
    throw new Error('远程连接必须使用 HTTPS / WSS');
  }
  url.protocol = ['https:', 'wss:'].includes(url.protocol) ? 'wss:' : 'ws:';
  url.pathname = '/connect/client';
  return url.toString();
}
