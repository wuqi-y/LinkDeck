const keys: Record<string, string> = {
  Enter: '\r',
  Backspace: '\x7f',
  Tab: '\t',
  Escape: '\x1b',
  ArrowUp: '\x1b[A',
  ArrowDown: '\x1b[B',
  ArrowRight: '\x1b[C',
  ArrowLeft: '\x1b[D',
  Home: '\x1b[H',
  End: '\x1b[F',
  Delete: '\x1b[3~',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
};

export const QUICK_SEQUENCES: Record<string, string> = {
  'ctrl-enter': '\x1b[13;5u',
  'shift-enter': '\x1b\r',
  'shift-tab': '\x1b[Z',
  'ctrl-j': '\n',
  'ctrl-backslash': '\x1c',
};

export function ctrlSequence(key: unknown) {
  if (typeof key !== 'string') return null;
  if (key === 'Enter') return QUICK_SEQUENCES['ctrl-enter'];
  if (key === '\\') return '\x1c';
  if (key === '[') return '\x1b';
  if (key === ']') return '\x1d';
  if (key === ' ') return '\x00';
  if (/^[a-z]$/i.test(key)) return String.fromCharCode(key.toUpperCase().charCodeAt(0) - 64);
  return null;
}

export function terminalKey(event: { key: string; isComposing?: boolean; keyCode?: number; ctrlKey?: boolean; shiftKey?: boolean; metaKey?: boolean; altKey?: boolean }) {
  // IME commits belong in the composer. Never forward partial composition events.
  if (event.isComposing || event.keyCode === 229 || event.metaKey || event.altKey) return null;
  if (event.ctrlKey) {
    if (event.shiftKey) return null;
    return ctrlSequence(event.key);
  }
  if (event.shiftKey && event.key === 'Enter') return QUICK_SEQUENCES['shift-enter'];
  if (event.shiftKey && keys[event.key]) return null;
  return keys[event.key] || (event.key.length === 1 ? event.key : null);
}

export function normalizeInput(text: string) {
  return text.replace(/\r\n|\n/g, '\r');
}
