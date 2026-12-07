import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { Connection } from '../client/connection.ts';
import { PowerShellHost } from '../client/terminal/powershell.ts';

const identity = () => ({ deviceId: '123456789', secret: 's'.repeat(43), verifier: { salt: 'A'.repeat(22), hash: 'A'.repeat(43) } });
const fakePty = () => {
  const pty = { written: [], killed: false, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), write(text) { pty.written.push(text); }, kill() { pty.killed = true; } };
  return pty;
};

function next(socket, type) {
  return new Promise(resolve => {
    const listener = raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === type) { socket.off('message', listener); resolve(message); }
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
