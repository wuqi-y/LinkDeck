import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace } from '../frontend/state/workspace.ts';

class Socket {
  readyState = 1; bufferedAmount = 0; messages = [];
  onopen = null; onclose = null; onmessage = null;
  send(raw) { this.messages.push(JSON.parse(raw)); }
  close() { this.readyState = 3; }
  receive(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
}
const item = { id: 'same', title: 'chat', project: 'shared', kind: 'chat', writable: false, operations: ['history'] };
const credential = { deviceId: 'mac', password: 'correct-horse-battery' };
function fixture(t, credentials = [credential]) {
  const socket = new Socket();
  const workspace = createWorkspace({ socket: () => socket, credentials: () => credentials });
  t.after(() => workspace.stop());
  const catalog = () => socket.receive({ type: 'catalog', devices: [{ id: 'mac', name: 'Mac', agents: [
    { id: 'a', name: 'A', detail: '', items: [item] }, { id: 'b', name: 'B', detail: '', items: [item] },
  ] }] });
  const select = (provider = 'a') => {
    const selection = { deviceId: 'mac', provider, sessionId: 'same' };
    workspace.select(selection); socket.receive({ type: 'attached', ...selection });
  };
  return { workspace, socket, catalog, select };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('Zustand directory selects provider-scoped sessions and correlates only requested replies', async t => {
  const f = fixture(t); f.workspace.start(); await tick(); f.socket.onopen(); f.catalog(); f.select();
  const first = f.workspace.call('history');
  const sent = f.socket.messages.at(-1);
  assert.equal(sent.type, 'agent-call'); assert.equal(sent.provider, 'a');
  f.socket.receive({ type: 'agent-result', provider: 'a', requestId: sent.requestId, value: { messages: [] } });
  assert.deepEqual(await first, { messages: [] });
  const pending = f.workspace.call('history'); const result = assert.rejects(pending, /切换会话/);
  f.select('b'); await result;
  f.socket.receive({ type: 'control', deviceId: 'mac', sessionId: 'same', provider: 'a', owned: true, busy: false });
  assert.equal(f.workspace.store.getState().owned, false);
});

test('disconnect rejects writes and reads without replay and cleanup disables all old socket callbacks', async t => {
  const f = fixture(t); f.workspace.start(); await tick(); f.catalog(); f.select();
  const pending = f.workspace.call('history'); const result = assert.rejects(pending, /结果未知/);
  f.socket.onclose({ code: 1006 }); await result;
  assert.equal(f.workspace.store.getState().attached, false);
  assert.deepEqual(f.workspace.store.getState().devices, []);
  const count = f.socket.messages.length;
  f.workspace.stop();
  assert.equal(f.socket.onclose, null); assert.equal(f.socket.onmessage, null);
  assert.equal(f.socket.messages.length, count);
});

test('the device password is proved inside the socket and a page without one never connects', async t => {
  const f = fixture(t); f.workspace.start(); f.socket.onopen();
  assert.equal(f.socket.messages[0].type, 'auth');
  assert.deepEqual(f.socket.messages[0].devices, [credential]);
  assert.match(f.socket.messages[0].browser.fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(f.workspace.store.getState().authenticated, true, 'checking counts as allowed until the Server answers');
  f.socket.receive({ type: 'auth-result', deviceId: 'mac', status: 'denied', reason: '设备密码不正确' });
  assert.equal(f.workspace.store.getState().authenticated, false);
  assert.equal(f.workspace.channel.store.getState().auth.mac.reason, '设备密码不正确');
  // Results for devices the page never asked about are ignored.
  f.socket.receive({ type: 'auth-result', deviceId: 'other', status: 'ok' });
  assert.equal(f.workspace.channel.store.getState().auth.other, undefined);

  let opened = 0;
  const empty = createWorkspace({ socket: () => { opened++; return new Socket(); }, credentials: () => [] });
  t.after(() => empty.stop());
  empty.start(); await tick();
  assert.equal(opened, 0);
  assert.equal(empty.store.getState().authenticated, false);
  assert.equal(empty.store.getState().connection, 'offline');
});

test('unavailable operations never leave the browser and a stopped page drops shared content', async t => {
  const f = fixture(t); f.workspace.start(); await tick(); f.catalog(); f.select();
  await assert.rejects(f.workspace.call('message', { text: 'run' }), /不支持/);
  assert.equal(f.socket.messages.filter(message => message.type === 'agent-call').length, 0);
  f.workspace.stop();
  assert.equal(f.workspace.store.getState().attached, false);
  assert.deepEqual(f.workspace.store.getState().devices, []);
});

test('catalog revocation cancels pending data and stale selection stays unattached', async t => {
  const f = fixture(t); f.workspace.start(); await tick(); f.catalog(); f.select();
  const pending = f.workspace.call('history'); const result = assert.rejects(pending, /关闭/);
  f.socket.receive({ type: 'catalog', devices: [] }); await result;
  assert.equal(f.workspace.store.getState().attached, false);
  assert.equal(f.workspace.selectedItem(), undefined);
});

test('repeated catalogs cannot reattach a session while its attach acknowledgement is pending', async t => {
  const f = fixture(t); f.workspace.start(); await tick(); f.catalog();
  f.workspace.select({ deviceId: 'mac', provider: 'a', sessionId: 'same' });
  f.catalog(); f.catalog();
  assert.equal(f.socket.messages.filter(message => message.type === 'attach').length, 1);
});

test('a kick or block from the device owner ends the workspace like a wrong password', async t => {
  for (const status of ['kicked', 'blocked']) {
    const f = fixture(t); f.workspace.start(); f.socket.onopen();
    f.socket.receive({ type: 'auth-result', deviceId: 'mac', status: 'ok' });
    assert.equal(f.workspace.store.getState().authenticated, true);
    f.socket.receive({ type: 'auth-result', deviceId: 'mac', status, reason: '设备所有者已断开此浏览器的连接' });
    assert.equal(f.workspace.store.getState().authenticated, false, status);
    assert.equal(f.workspace.channel.store.getState().auth.mac.reason, '设备所有者已断开此浏览器的连接');
    f.workspace.stop();
  }
});
