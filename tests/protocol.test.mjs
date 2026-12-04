import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, relayUrl, validateInput, validateScreen, validateSessions } from '../shared/protocol.ts';
import { terminalKey, normalizeInput, ctrlSequence, QUICK_SEQUENCES } from '../frontend/terminal/keyboard.ts';
import { mergeHistory } from '../frontend/terminal/scrollback.ts';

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
  const named = { ...session, cwd: '/src/项目', tabTitle: 'Work' };
  assert.deepEqual(validateSessions([named]), [named]);
  assert.throws(() => validateSessions([{ ...session, cwd: {} }]));
  assert.throws(() => validateSessions([session, session]));
  const screen = { type: 'screen', sessionId: 's1', cols: 80, rows: 2, lines: ['hello', '世界'], cursor: { x: 2, y: 1 } };
  assert.deepEqual(validateScreen(screen), screen);
  const styled = { ...screen, styles: [[1, 0, 2, '#ff9911', '', 1]] };
  assert.deepEqual(validateScreen(styled), styled);
  assert.throws(() => validateScreen({ ...screen, styles: [[1, 0, 3, '', '', 0]] }));
  assert.throws(() => validateScreen({ ...screen, styles: [[0, 0, 1, 'url(x)', '', 0]] }));
  assert.throws(() => validateScreen({ ...screen, rows: 3 }));
  assert.throws(() => validateScreen({ ...screen, cursor: { x: -1, y: 0 } }));
});

test('history frames retain the contiguous suffix through joins, eviction, redraws and clears', () => {
  const screen = { type: 'screen', sessionId: 's1', cols: 80, rows: 1, lines: ['live'], cursor: { x: 0, y: 0 } };
  const apply = (previous, history) => mergeHistory(previous, validateScreen({ ...screen, history }).history);
  const full = { first: 50, top: 53, lines: ['a', 'b', 'c'] };
  const partial = { first: 51, top: 54, lines: ['d'] };
  assert.deepEqual(apply(null, partial), { first: 53, top: 54, lines: ['d'] });
  let state = apply(null, full);
  state = apply(state, partial);
  assert.deepEqual(state, { first: 51, top: 54, lines: ['b', 'c', 'd'] });
  assert.equal(apply(state, { first: 51, top: 54, lines: [] }), state);
  assert.deepEqual(apply(state, full), full);
  assert.deepEqual(apply(state, { first: 54, top: 54, lines: [] }).lines, []);
  assert.equal(mergeHistory(state, undefined), null);
  for (const bad of [{ ...full, first: -1 }, { ...full, top: 1051 }, { ...full, top: 52 },
    { ...full, lines: ['a\nb'] }, { ...full, lines: ['x'.repeat(16001)] }]) {
    assert.throws(() => apply(null, bad), /历史/);
  }
});

test('keyboard keeps browser shortcuts and IME composition out of terminal input', () => {
  assert.equal(terminalKey({ key: 'c', ctrlKey: true }), '\x03');
  assert.equal(terminalKey({ key: 'Enter', ctrlKey: true }), '\x1b[13;5u');
  assert.equal(terminalKey({ key: 'Enter', shiftKey: true }), '\x1b\r');
  assert.equal(terminalKey({ key: '\\', ctrlKey: true }), '\x1c');
  assert.equal(terminalKey({ key: 'ArrowUp' }), '\x1b[A');
  assert.equal(terminalKey({ key: 'c', metaKey: true }), null);
  assert.equal(terminalKey({ key: 'a', isComposing: true }), null);
  assert.equal(terminalKey({ key: 'Process', keyCode: 229 }), null);
  assert.equal(terminalKey({ key: 'Tab', shiftKey: true }), null);
  assert.equal(ctrlSequence('Enter'), '\x1b[13;5u');
  assert.equal(ctrlSequence('c'), '\x03');
  assert.equal(ctrlSequence('\\'), '\x1c');
  assert.equal(ctrlSequence('ArrowUp'), null);
  assert.equal(QUICK_SEQUENCES['shift-tab'], '\x1b[Z');
  assert.equal(normalizeInput('a\r\nb\nc'), 'a\rb\rc');
});
