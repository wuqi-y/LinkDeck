const keys = {
  Enter: '\r', Backspace: '\x7f', Tab: '\t', Escape: '\x1b',
  ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D',
  Home: '\x1b[H', End: '\x1b[F', Delete: '\x1b[3~', PageUp: '\x1b[5~', PageDown: '\x1b[6~',
};

export function terminalKey(event) {
  // IME commits belong in the composer. Never forward partial composition events.
  if (event.isComposing || event.keyCode === 229 || event.metaKey || event.altKey) return null;
  if (event.ctrlKey && /^[a-z]$/i.test(event.key)) return String.fromCharCode(event.key.toUpperCase().charCodeAt(0) - 64);
  if (event.ctrlKey) return null;
  if (event.shiftKey && keys[event.key]) return null;
  return keys[event.key] || (event.key.length === 1 ? event.key : null);
}

export function normalizeInput(text) {
  return text.replace(/\r\n|\n/g, '\r');
}
