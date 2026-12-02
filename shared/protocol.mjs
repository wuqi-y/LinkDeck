export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_INPUT_BYTES = 16 * 1024;
export const MAX_SESSIONS = 512;
const encoder = new TextEncoder();

export function requireString(value, name, max = 200, min = 1) {
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    throw new Error(`${name} 格式无效`);
  }
  return value;
}

export function requireId(value, name = 'id') {
  requireString(value, name, 160);
  if (!/^[\w:.-]+$/.test(value)) throw new Error(`${name} 格式无效`);
  return value;
}

export function parseMessage(raw) {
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

export function validateInput(text) {
  requireString(text, '输入', MAX_INPUT_BYTES);
  if (encoder.encode(text).length > MAX_INPUT_BYTES) throw new Error('输入不能超过 16 KiB');
  return text;
}

export function validateSessions(sessions) {
  if (!Array.isArray(sessions) || sessions.length > MAX_SESSIONS) throw new Error('会话列表无效');
  const ids = new Set();
  return sessions.map(session => {
    const id = requireId(session.id, '会话 ID');
    if (ids.has(id)) throw new Error('重复的会话 ID');
    ids.add(id);
    return {
      id,
      title: requireString(session.title, '会话标题', 512),
      window: requireString(session.window, '窗口', 160),
      tab: requireString(session.tab, '标签页', 160),
    };
  });
}

export function validateScreen(message) {
  const sessionId = requireId(message.sessionId, '会话 ID');
  const { cols, rows, lines, cursor } = message;
  if (!Number.isInteger(cols) || cols < 1 || cols > 2000 ||
      !Number.isInteger(rows) || rows < 1 || rows > 1000 ||
      !Array.isArray(lines) || lines.length !== rows ||
      lines.some(line => typeof line !== 'string' || line.length > 16000) ||
      !cursor || !Number.isInteger(cursor.x) || !Number.isInteger(cursor.y) ||
      cursor.x < 0 || cursor.x > cols || cursor.y < 0 || cursor.y >= rows) {
    throw new Error('终端屏幕格式无效');
  }
  if (encoder.encode(lines.join('\n')).length > 512 * 1024) throw new Error('终端屏幕过大');
  return { type: 'screen', sessionId, cols, rows, lines, cursor };
}

export function relayUrl(value) {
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
