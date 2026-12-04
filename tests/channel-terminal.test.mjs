import test from 'node:test';
import assert from 'node:assert/strict';
import { createChannel } from '../frontend/state/channel.ts';
import { createTerminal } from '../frontend/terminal/store.ts';
import { Socket, environment, tick } from './helpers/transport.mjs';

test('channel registers requests before synchronous replies, rejects backpressure and never replays', async t => {
  const socket = new Socket(), channel = createChannel(environment(socket)); t.after(() => channel.stop()); channel.start(); await tick(); socket.onopen();
  socket.send = raw => { const m = JSON.parse(raw); socket.messages.push(m); socket.receive({ type: 'input-result', requestId: m.requestId, value: 'accepted' }); };
  assert.equal(await channel.call('input', { text: 'x' }, 'input-result'), 'accepted');
  socket.bufferedAmount = 65537;
  assert.throws(() => channel.call('input', { text: 'x' }, 'input-result'), /繁忙/);
  socket.bufferedAmount = 0; socket.send = raw => socket.messages.push(JSON.parse(raw));
  const pending = channel.call('input', { text: 'y' }, 'input-result'), rejected = assert.rejects(pending, /结果未知/);
  socket.onclose({ code: 1006 }); await rejected;
  const count = socket.messages.length; channel.stop(); assert.equal(socket.messages.length, count);
  assert.equal(socket.onmessage, null); assert.equal(socket.onclose, null);
});
test('a login completed after unmount cannot start a hidden connection', async () => {
  let complete, sockets = 0;
  const channel = createChannel({ socket() { sockets++; return new Socket(); }, request: path => path === '/api/login' ? new Promise(resolve => { complete = resolve; }) : Promise.resolve({ ok: true, json: async () => ({ authenticated: false }) }) });
  channel.start(); await tick(); const login = channel.login('token'); channel.stop();
  complete({ ok: true, json: async () => ({ ok: true }) }); await login;
  assert.equal(sockets, 0); assert.equal(channel.store.getState().connection, 'offline');
});
test('terminal control, UTF-8 input, history, backpressure and session switching retain their behavior', async t => {
  const socket = new Socket(), terminal = createTerminal(environment(socket)); t.after(() => terminal.channel.stop());
  terminal.channel.start(); await tick(); socket.onopen();
  const selection = { deviceId: 'mac', sessionId: 'pane' };
  const device = { id: 'mac', name: 'Mac', status: 'ready', sessions: [{ id: 'pane', title: 'shell', window: '1', tab: '1' }] };
  socket.receive({ type: 'catalog', devices: [device] }); terminal.select(selection);
  socket.receive({ type: 'attached', ...selection });
  terminal.store.setState({ draft: 'echo 中文\nnext' }); assert.equal(terminal.sendComposer(true), false);
  socket.receive({ type: 'control', ...selection, owned: true, busy: false });
  socket.bufferedAmount = 65537; assert.equal(terminal.sendComposer(true), false); assert.equal(terminal.store.getState().draft, 'echo 中文\nnext');
  socket.bufferedAmount = 0; assert.equal(terminal.sendComposer(true), true);
  const sent = socket.messages.at(-1); assert.equal(sent.text, 'echo 中文\rnext\r'); assert.equal(terminal.store.getState().draft, '');
  socket.receive({ type: 'input-result', requestId: sent.requestId }); await tick(); assert.equal(terminal.store.getState().feedback, '已送达');
  terminal.store.setState({ draft: 'keep draft' }); terminal.navigateHistory(-1); assert.equal(terminal.store.getState().draft, 'echo 中文\nnext'); terminal.navigateHistory(1); assert.equal(terminal.store.getState().draft, 'keep draft');
  socket.receive({ type: 'screen', ...selection, cols: 5, rows: 1, lines: ['hello'], cursor: { x: 0, y: 0 } }); assert.deepEqual(terminal.store.getState().frame.lines, ['hello']);
  terminal.select({ deviceId: 'mac', sessionId: 'unknown' }); assert.equal(socket.messages.at(-1).type, 'detach');
  socket.receive({ type: 'screen', ...selection, cols: 5, rows: 1, lines: ['stale'], cursor: { x: 0, y: 0 } }); assert.equal(terminal.store.getState().frame, null);
});

test('terminal acknowledgements retain pending counts, delivery status and timed feedback', async t => {
  const socket = new Socket(), terminal = createTerminal(environment(socket));
  t.after(() => terminal.channel.stop()); terminal.channel.start(); await tick(); socket.onopen();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  terminal.store.setState({ attached: true, owned: true });
  terminal.input('a'); const first = socket.messages.at(-1);
  terminal.input('b'); const second = socket.messages.at(-1);
  assert.equal(terminal.store.getState().inputStatus, '正在发送…');
  socket.receive({ type: 'input-result', requestId: first.requestId }); await tick();
  assert.equal(terminal.store.getState().feedback, '等待确认 1');
  assert.equal(terminal.store.getState().inputStatus, '等待确认 1');
  socket.receive({ type: 'input-result', requestId: second.requestId }); await tick();
  assert.equal(terminal.store.getState().inputStatus, '输入已交给 iTerm2');
  t.mock.timers.tick(2399); assert.equal(terminal.store.getState().feedback, '已送达');
  t.mock.timers.tick(1); assert.equal(terminal.store.getState().feedback, '');
  assert.equal(terminal.store.getState().inputStatus, '输入已交给 iTerm2');

  terminal.input('c'); t.mock.timers.tick(12000); await tick();
  assert.equal(terminal.store.getState().feedback, '确认超时');
  assert.equal(terminal.store.getState().inputStatus, '输入未确认');
  assert.match(terminal.store.getState().error, /系统不会重复发送/);
  terminal.input('d'); socket.receive({ type: 'input-result', requestId: socket.messages.at(-1).requestId, error: 'bridge failed' }); await tick();
  assert.equal(terminal.store.getState().feedback, '发送失败');
  assert.equal(terminal.store.getState().inputStatus, '输入未确认，请查看终端');
  terminal.input('e'); socket.onclose({ code: 1006 }); await tick();
  assert.match(terminal.store.getState().error, /部分输入结果未知/);
  assert.equal(terminal.store.getState().inputStatus, '输入未确认');
});
