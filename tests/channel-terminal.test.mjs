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
test('device switches re-prove passwords; stale sockets and late opens stay inert', async () => {
  const sockets = [];
  let credentials = [{ deviceId: 'mac', password: 'correct-horse-battery' }];
  const channel = createChannel({ socket() { const socket = new Socket(); sockets.push(socket); return socket; }, credentials: () => credentials });
  channel.start(); sockets[0].onopen();
  sockets[0].receive({ type: 'auth-result', deviceId: 'mac', status: 'ok', name: 'Mac' });
  assert.equal(channel.store.getState().auth.mac.status, 'ok');
  // Refresh keeps the open socket and replaces the proven set in place.
  credentials = [...credentials, { deviceId: 'win', password: 'staple-battery-horse' }];
  channel.refresh();
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].messages.at(-1).type, 'auth');
  assert.deepEqual(sockets[0].messages.at(-1).devices, credentials);
  assert.match(sockets[0].messages.at(-1).browser.id, /^[0-9a-f]{32}$/);
  assert.equal(sockets[0].messages.at(-1).probe, undefined, 'a workspace is a real remote session');
  assert.equal(channel.store.getState().auth.win.status, 'checking');
  // Restart drops the old socket so nothing from the previous device can arrive.
  const old = sockets[0];
  credentials = [{ deviceId: 'win', password: 'staple-battery-horse' }];
  channel.restart();
  assert.equal(sockets.length, 2);
  assert.equal(old.onmessage, null); assert.equal(old.readyState, 3);
  const late = sockets[1].onopen; channel.stop(); late();
  assert.equal(sockets[1].messages.length, 0, 'an unmounted page never sends passwords');
  assert.equal(channel.store.getState().connection, 'offline');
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

test('scrolling to the top loads older terminal rows, keeps them through live frames and stops at the buffer floor', async t => {
  const socket = new Socket(), terminal = createTerminal(environment(socket)); t.after(() => terminal.channel.stop());
  terminal.channel.start(); await tick(); socket.onopen();
  const selection = { deviceId: 'mac', sessionId: 'pane' };
  socket.receive({ type: 'catalog', devices: [{ id: 'mac', name: 'Mac', status: 'ready', sessions: [{ id: 'pane', title: 'shell', window: '1', tab: '1' }] }] });
  terminal.select(selection); socket.receive({ type: 'attached', ...selection });
  const rows = (from, to) => Array.from({ length: to - from }, (_, i) => `line ${from + i}`);
  const screen = (history, cols = 80) => socket.receive({ type: 'screen', ...selection, cols, rows: 1, lines: ['$'], cursor: { x: 1, y: 0 }, history });
  screen({ first: 1200, top: 2200, lines: rows(1200, 2200) });
  assert.equal(terminal.loadOlder(), true);
  const request = socket.messages.at(-1);
  assert.deepEqual({ type: request.type, before: request.before }, { type: 'scrollback', before: 1200 });
  assert.equal(terminal.loadOlder(), false, 'one page at a time');
  assert.equal(terminal.store.getState().loadingOlder, true);
  socket.receive({ type: 'scrollback-result', requestId: request.requestId, value: { first: 700, top: 1200, floor: 400, cols: 80, lines: rows(700, 1200) } });
  await tick();
  let { history, loadingOlder, historyFloor } = terminal.store.getState();
  assert.deepEqual([history.first, history.top, history.lines[0], loadingOlder, historyFloor], [700, 2200, 'line 700', false, 400]);
  // A live frame slides the 1000-row window forward; the loaded rows stay.
  screen({ first: 1201, top: 2201, lines: ['line 2200'] });
  ({ history } = terminal.store.getState());
  assert.deepEqual([history.first, history.top, history.lines.length, history.lines.at(-1)], [700, 2201, 1501, 'line 2200']);
  terminal.loadOlder();
  const next = socket.messages.at(-1);
  socket.receive({ type: 'scrollback-result', requestId: next.requestId, value: { first: 400, top: 700, floor: 400, cols: 80, lines: rows(400, 700) } });
  await tick();
  assert.equal(terminal.store.getState().history.first, 400);
  const count = socket.messages.length;
  assert.equal(terminal.loadOlder(), false, 'the floor is reached');
  assert.equal(socket.messages.length, count);
  // A new width rewraps every row, so the loaded pages are dropped with it.
  screen({ first: 1300, top: 2300, lines: rows(1300, 2300) }, 100);
  assert.deepEqual([terminal.store.getState().history.first, terminal.store.getState().historyFloor], [1300, null]);
  // A page read at another width is ignored.
  terminal.loadOlder();
  const stale = socket.messages.at(-1);
  socket.receive({ type: 'scrollback-result', requestId: stale.requestId, value: { first: 1000, top: 1300, floor: 0, cols: 80, lines: rows(1000, 1300) } });
  await tick();
  assert.equal(terminal.store.getState().history.first, 1300);
});

test('wheel steps reach a mouse-aware full-screen program one request at a time and never a plain screen', async t => {
  const socket = new Socket(), terminal = createTerminal(environment(socket)); t.after(() => terminal.channel.stop());
  terminal.channel.start(); await tick(); socket.onopen();
  const selection = { deviceId: 'mac', sessionId: 'pane' };
  socket.receive({ type: 'catalog', devices: [{ id: 'mac', name: 'Mac', status: 'ready', sessions: [{ id: 'pane', title: 'claude', window: '1', tab: '1' }] }] });
  terminal.select(selection); socket.receive({ type: 'attached', ...selection });
  const screen = extra => socket.receive({ type: 'screen', ...selection, cols: 80, rows: 2, lines: ['a', 'b'], cursor: { x: 0, y: 0 }, history: { first: 0, top: 0, lines: [] }, ...extra });
  screen({ alternate: true });
  assert.equal(terminal.scroll(-1), false, 'no mouse reporting, nothing is sent');
  screen({ alternate: true, mouse: true });
  assert.equal(terminal.scroll(-3, { x: 5, y: 1 }), true);
  const first = socket.messages.at(-1);
  assert.deepEqual({ type: first.type, lines: first.lines, x: first.x, y: first.y }, { type: 'scroll', lines: -3, x: 5, y: 1 });
  terminal.scroll(-4); terminal.scroll(-1); terminal.scroll(-20);
  const sent = () => socket.messages.filter(m => m.type === 'scroll');
  assert.deepEqual(sent().map(m => m.lines), [-3, -4, -1], 'three requests may be in flight; the rest wait');
  socket.receive({ type: 'scroll-result', requestId: first.requestId }); await tick();
  assert.equal(sent().at(-1).lines, -10, 'queued steps are sent in capped batches');
  // Reversing direction drops what is still queued the other way.
  terminal.scroll(2);
  socket.receive({ type: 'scroll-result', requestId: sent()[1].requestId }); await tick();
  assert.equal(sent().at(-1).lines, 2);
  socket.receive({ type: 'scroll-result', requestId: sent().at(-1).requestId, error: '当前程序没有开启鼠标滚动' }); await tick();
  assert.match(terminal.store.getState().error, /没有开启鼠标滚动/);
});
test('PowerShell devices open sessions from the page and close them under input control', async t => {
  const socket = new Socket(), terminal = createTerminal(environment(socket)); t.after(() => terminal.channel.stop());
  terminal.channel.start(); await tick(); socket.onopen();
  const device = { id: 'pc', name: 'PC', status: 'ready', terminal: 'powershell', sessions: [] };
  socket.receive({ type: 'catalog', devices: [device, { id: 'mac', name: 'Mac', status: 'ready', sessions: [] }] });
  assert.deepEqual(terminal.store.getState().devices.map(d => d.terminal), ['powershell', 'iterm2']);
  const created = terminal.createSession('pc');
  const request = socket.messages.at(-1);
  assert.equal(request.type, 'terminal-create');
  assert.equal(request.deviceId, 'pc');
  socket.receive({ type: 'terminal-create-result', requestId: request.requestId, error: null, value: { sessionId: 'ps-1' } });
  assert.equal(await created, 'ps-1');

  const failed = terminal.createSession('pc');
  socket.receive({ type: 'terminal-create-result', requestId: socket.messages.at(-1).requestId, error: '最多同时打开 16 个 PowerShell 会话' });
  assert.equal(await failed, null);
  assert.match(terminal.store.getState().error, /最多同时打开/);

  assert.equal(await terminal.closeSession(), false, 'closing needs an attached, owned session');
  socket.receive({ type: 'catalog', devices: [{ ...device, sessions: [{ id: 'ps-1', title: 'PowerShell', window: '1', tab: '1', tabTitle: 'PowerShell 1' }] }] });
  terminal.select({ deviceId: 'pc', sessionId: 'ps-1' });
  socket.receive({ type: 'attached', deviceId: 'pc', sessionId: 'ps-1' });
  socket.receive({ type: 'control', deviceId: 'pc', sessionId: 'ps-1', owned: true, busy: false });
  const closing = terminal.closeSession();
  const close = socket.messages.at(-1);
  assert.equal(close.type, 'terminal-close');
  socket.receive({ type: 'terminal-close-result', requestId: close.requestId, error: null });
  assert.equal(await closing, true);
  assert.equal(terminal.store.getState().selected, null);
  assert.deepEqual(terminal.store.getState().devices[0].sessions, []);
});
