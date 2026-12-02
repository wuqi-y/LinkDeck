import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, relayUrl, validateInput, validateScreen, validateSessions } from '../shared/protocol.mjs';
import { terminalKey, normalizeInput } from '../web/keyboard.mjs';

test('remote transport requires TLS and never embeds credentials in URLs', () => {
  assert.equal(relayUrl('http://127.0.0.1:8787'), 'ws://127.0.0.1:8787/connect/client');
  assert.equal(relayUrl('https://terminal.example.com'), 'wss://terminal.example.com/connect/client');
  for (const url of ['http://example.com', 'https://u:p@example.com', 'https://example.com/path', 'https://example.com/?token=x', 'file:///tmp/secret']) {
    assert.throws(() => relayUrl(url));
  }
});

test('input limit counts UTF-8 bytes and preserves legitimate control keys', () => {
  assert.equal(validateInput('你好\r\x03'), '你好\r\x03');
  assert.throws(() => validateInput('中'.repeat(6000)));
  assert.throws(() => validateInput(''));
  assert.throws(() => validateInput({ command: 'ls' }));
});

test('protocol rejects malformed and unbounded session/screen messages', () => {
  for (const text of ['null', '[]', 'true', '{"type":4}', 'not-json']) assert.throws(() => parseMessage(text));
  const session = { id: 'w0t0p0:abc', title: '<script>alert(1)</script>', window: '1', tab: '1' };
  assert.equal(validateSessions([session])[0].title, session.title);
  assert.throws(() => validateSessions([session, session]));
  const screen = { type: 'screen', sessionId: 's1', cols: 80, rows: 2, lines: ['hello', '世界'], cursor: { x: 2, y: 1 } };
  assert.deepEqual(validateScreen(screen), screen);
  assert.throws(() => validateScreen({ ...screen, rows: 3 }));
  assert.throws(() => validateScreen({ ...screen, cursor: { x: -1, y: 0 } }));
});

test('keyboard keeps browser shortcuts and IME composition out of terminal input', () => {
  assert.equal(terminalKey({ key: 'c', ctrlKey: true }), '\x03');
  assert.equal(terminalKey({ key: 'ArrowUp' }), '\x1b[A');
  assert.equal(terminalKey({ key: 'c', metaKey: true }), null);
  assert.equal(terminalKey({ key: 'a', isComposing: true }), null);
  assert.equal(terminalKey({ key: 'Process', keyCode: 229 }), null);
  assert.equal(terminalKey({ key: 'Tab', shiftKey: true }), null);
  assert.equal(normalizeInput('a\r\nb\nc'), 'a\rb\rc');
});
