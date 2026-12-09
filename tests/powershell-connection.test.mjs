import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { Connection } from '../client/connection.ts';
import { PowerShellHost } from '../client/terminal/powershell.ts';
import { MacTerminalHost } from '../client/terminal/mac.ts';

const identity = () => ({ deviceId: '123456789', secret: 's'.repeat(43), verifier: { salt: 'A'.repeat(22), hash: 'A'.repeat(43) } });
const fakePty = () => {
  const pty = { written: [], killed: false, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), write(text) { pty.written.push(text); }, kill() { pty.killed = true; } };
  return pty;
};

function next(socket, type, accept = () => true) {
  return new Promise(resolve => {
    const listener = raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === type && accept(message)) { socket.off('message', listener); resolve(message); }
    };
    socket.on('message', listener);
  });
}

test('PowerShell sessions survive a Server reconnect and are announced again', async t => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const terminals = new PowerShellHost({ spawnPty: fakePty, shell: 'powershell.exe', home: 'C:\\Users\\me', env: {} });
  const connection = new Connection({ root: '.', identity, agents: [], terminals });
  t.after(() => { connection.stop(); terminals.dispose(); server.close(); });
  const accept = async () => {
    const [socket] = await once(server, 'connection');
    await next(socket, 'hello');
    const status = next(socket, 'status'), sessions = next(socket, 'sessions');
    socket.send(JSON.stringify({ type: 'registered' }));
    return { socket, status: await status, sessions: await sessions };
  };
  connection.start({ serverUrl: `http://127.0.0.1:${server.address().port}/`, token: 't'.repeat(32), name: 'PC' });
  let { socket, status, sessions } = await accept();
  assert.equal(status.terminal, 'powershell');
  assert.deepEqual(sessions.sessions, []);

  const created = next(socket, 'terminal-create-result');
  socket.send(JSON.stringify({ type: 'terminal-create', requestId: 'r1' }));
  const { value } = await created;
  assert.match(value.sessionId, /^ps-/);
  assert.equal(connection.state.sessions.length, 1);

  socket.close(1012, 'restart');
  ({ socket, status, sessions } = await accept());
  assert.equal(status.status, 'ready');
  assert.deepEqual(sessions.sessions.map(s => s.id), [value.sessionId]);

  const input = next(socket, 'input-result');
  socket.send(JSON.stringify({ type: 'input', requestId: 'r2', sessionId: value.sessionId, text: 'dir\r' }));
  assert.equal((await input).error, null);

  // Stopping sharing keeps the local shells; only quitting the Client ends them.
  connection.stop();
  assert.equal(connection.state.sessions.length, 1);
  connection.closeTerminal(value.sessionId);
  assert.equal(connection.state.sessions.length, 0);
});

test('iTerm2 hosts refuse to open terminals from a page', () => {
  const connection = new Connection({ root: '.', identity, agents: [] });
  assert.throws(() => connection.createTerminal(), /iTerm2/);
  assert.equal(connection.terminalName, 'iTerm2');
});
test('a reconnected Client publishes its Chrome catalog before asking for a native site tunnel', { timeout: 5000 }, async t => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await once(server, 'listening');
  const terminals = new PowerShellHost({ spawnPty: fakePty, shell: 'powershell.exe', home: 'C:\\Users\\me', env: {} });
  const connection = new Connection({ root: '.', identity, agents: [], terminals });
  t.after(() => { connection.stop(); terminals.dispose(); server.close(); });
  connection.start({ serverUrl: `http://127.0.0.1:${server.address().port}/`, token: 't'.repeat(32), name: 'PC' });
  const [socket] = await once(server, 'connection'); await next(socket, 'hello');
  connection.browser.state = { status: 'ready', epoch: 'epoch', detail: '', tabs: [] };
  const messages = []; socket.on('message', raw => messages.push(JSON.parse(raw)));
  const native = next(socket, 'browser-site-tunnel');
  socket.send(JSON.stringify({ type: 'registered', browser: true, browserSite: true }));
  await native;
  assert.ok(messages.findIndex(m => m.type === 'browser-catalog') < messages.findIndex(m => m.type === 'browser-site-tunnel'));
  assert.equal(messages.some(m => m.type === 'browser-media'), false, 'native mode must not start an unused screenshot transport');
});

test('Mac routes hosted shells and iTerm2 simultaneously, then keeps the hosted shell if the bridge exits', { timeout: 5000 }, async t => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const pty = fakePty();
  // Exercise JSONL routing without an iTerm2 process or UI authorization.
  const bridge = { command: process.execPath, args: ['-e', `
    const emit = m => console.log(JSON.stringify(m));
    emit({ type: 'status', status: 'ready', detail: 'bridge ready' });
    emit({ type: 'sessions', sessions: [{ id: 'pane', title: 'zsh', window: '1', tab: '1' }] });
    let watched = [];
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const message = JSON.parse(line);
      if (message.type === 'watch') watched = message.sessionIds;
      if (message.type === 'input') {
        emit({ type: 'input-result', requestId: message.requestId, error: watched.join(',') === 'pane' ? null : 'unexpected watch' });
        if (message.text === 'end-bridge') process.exitCode = 1, process.stdin.destroy();
      }
    });
  `], cwd: '.' };
  const terminals = new MacTerminalHost({ spawnPty: () => pty, shell: '/bin/zsh', env: {} });
  const connection = new Connection({ root: '.', identity, agents: [], terminals, bridge, enableITerm2: true });
  t.after(() => { connection.stop(); terminals.dispose(); server.close(); });
  const native = connection.createTerminal();
  connection.start({ serverUrl: `http://127.0.0.1:${server.address().port}/`, token: 't'.repeat(32), name: 'Mac' });
  const [socket] = await once(server, 'connection');
  await next(socket, 'hello');
  const listing = next(socket, 'sessions', m => m.sessions.length === 2);
  socket.send(JSON.stringify({ type: 'registered', macTerminal: true }));
  assert.deepEqual((await listing).sessions.map(s => [s.id, s.source]), [[native, undefined], ['pane', 'iterm2']]);
  socket.send(JSON.stringify({ type: 'watch', sessionIds: [native, 'pane'] }));

  const nativeInput = next(socket, 'input-result', m => m.requestId === 'native');
  socket.send(JSON.stringify({ type: 'input', requestId: 'native', sessionId: native, text: 'pwd\r' }));
  assert.equal((await nativeInput).error, null);
  assert.deepEqual(pty.written, ['pwd\r']);

  const error = next(socket, 'status', m => m.iterm2?.status === 'error');
  const paneInput = next(socket, 'input-result', m => m.requestId === 'pane-input');
  socket.send(JSON.stringify({ type: 'input', requestId: 'pane-input', sessionId: 'pane', text: 'end-bridge' }));
  assert.equal((await paneInput).error, null);
  assert.equal((await error).status, 'ready');
  assert.deepEqual(connection.state.sessions.map(s => s.id), [native]);
  assert.equal(pty.killed, false);
  assert.match(connection.state.iterm2.detail, /自动重连/);
  const recovered = await next(socket, 'sessions', m => m.sessions.some(s => s.id === 'pane'));
  assert.deepEqual(recovered.sessions.map(s => s.id), [native, 'pane']);
  assert.equal(connection.state.iterm2.status, 'ready');
  const close = next(socket, 'terminal-close-result');
  socket.send(JSON.stringify({ type: 'terminal-close', requestId: 'close', sessionId: native }));
  assert.equal((await close).error, null);
  assert.equal(pty.killed, true);
});

test('an open relay that never registers times out, reconnects, and honors manual disconnect', { timeout: 18_000 }, async t => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const connection = new Connection({ root: '.', identity, agents: [], enableITerm2: false });
  t.after(() => { connection.stop(); server.close(); });
  const accepted = once(server, 'connection');
  connection.start({ serverUrl: `http://127.0.0.1:${server.address().port}/`, token: 't'.repeat(32), name: 'PC' });
  const [first] = await accepted;
  await next(first, 'hello');
  const waitingForRetry = new Promise(resolve => {
    function changed(state) {
      if (state.relay === 'offline' && state.reconnecting) { connection.off('state', changed); resolve(state); }
    }
    connection.on('state', changed);
  });
  assert.match((await waitingForRetry).detail, /注册超时/);
  const reconnected = once(server, 'connection');
  const [second] = await reconnected;
  await next(second, 'hello');
  const online = once(connection, 'state');
  second.send(JSON.stringify({ type: 'registered' }));
  assert.equal((await online)[0].relay, 'online');
  connection.stop();
  assert.equal(connection.state.relay, 'offline');
  assert.equal(connection.state.reconnecting, false);
});
