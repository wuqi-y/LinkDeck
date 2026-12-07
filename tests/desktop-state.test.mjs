import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesktop, isDirty } from '../frontend/desktop/store.ts';
import { tick } from './helpers/transport.mjs';
function fixture(t, overrides = {}, config = {}) {
  const calls = [], host = { deviceId: 'mac', relay: 'offline', bridge: 'offline', sessions: [], agents: {}, pluginReports: [], reconnecting: false, detail: '', config: { serverUrl: 'http://127.0.0.1:8787', name: 'Mac', tokenConfigured: true, projectIds: null, pluginIds: null, codexProjectIds: [], ...config } };
  const ok = value => Promise.resolve({ ok: true, value });
  let listeners = 0;
  const api = { codexSharedMode: () => ok({ status: 'disabled', detail: '正在独立运行' }), getState: () => ok(host), projects: () => ok([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]), plugins: () => ok([{ id: 'plugin', name: 'Plugin' }]), codexProjects: () => ok([{ id: 'codex', name: 'Codex' }]), sessionsEnabled: () => ok(false), setSessionsEnabled: value => ok(value), onState: () => { listeners++; return () => listeners--; }, connect: value => { calls.push(value); return ok({ ...host, config: { ...host.config, ...value } }); }, ...overrides };
  const client = createDesktop(api); t.after(() => client.stop()); return { client, calls, host, listeners: () => listeners };
}
test('Codex write permission participates in dirty state and typed save without an endpoint choice', async t => {
  const f = fixture(t); await f.client.start();
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
  f.client.store.setState({ codexWriteEnabled: true });
  assert.equal(isDirty(f.client.store.getState()), true);
  await f.client.connect();
  assert.equal(f.calls[0].codexWriteEnabled, true); assert.equal('codexEndpoint' in f.calls[0], false);
  assert.equal(isDirty(f.client.store.getState()), false);
  f.client.store.setState({ codexWriteEnabled: false }); assert.equal(isDirty(f.client.store.getState()), true);
});
test('first-run defaults and saved empty selections preserve their distinct authorization meaning', async t => {
  const first = fixture(t); await first.client.start(); assert.deepEqual(first.client.store.getState().selected, { project: ['a', 'b'], plugin: ['plugin'], codex: [] }); assert.equal(isDirty(first.client.store.getState()), false);
  const empty = fixture(t, {}, { projectIds: [], pluginIds: [], codexProjectIds: [] }); await empty.client.start(); assert.deepEqual(empty.client.store.getState().selected, { project: [], plugin: [], codex: [] });
  empty.client.select('project', 'a', true); assert.equal(isDirty(empty.client.store.getState()), true); await empty.client.connect(); assert.deepEqual(empty.calls[0].projectIds, ['a']); assert.equal(isDirty(empty.client.store.getState()), false);
});
test('failed Codex discovery retains saved access while other channels remain usable', async t => {
  const f = fixture(t, { codexProjects: async () => ({ ok: false, error: 'unavailable' }) }, { codexProjectIds: ['saved'] }); await f.client.start();
  assert.equal(f.client.store.getState().ready, true); assert.deepEqual(f.client.store.getState().selected.codex, ['saved']); assert.match(f.client.store.getState().codexError, /unavailable/);
  await f.client.connect(); assert.deepEqual(f.calls[0].codexProjectIds, ['saved']);
  f.client.store.setState({ toast: '' }); await f.client.refresh('codex');
  assert.equal(f.client.store.getState().toast, '');
  assert.match(f.client.store.getState().codexError, /unavailable/);
});
test('a failed connect retains draft credentials and saving selections cannot race repeated clicks', async t => {
  let complete; const f = fixture(t, { connect: () => new Promise(resolve => { complete = resolve; }) }); await f.client.start(); f.client.store.setState({ token: 'unsaved-token' });
  const first = f.client.connect(); await f.client.connect(); complete({ ok: false, error: 'disk failed' }); await first;
  assert.equal(f.client.store.getState().token, 'unsaved-token'); assert.match(f.client.store.getState().error, /disk failed/);
});
test('session setting rejects stale reads and restores the host value after a failed save', async t => {
  let finish; let reads = 0;
  const f = fixture(t, { sessionsEnabled: () => ++reads === 1 ? Promise.resolve({ ok: true, value: false }) : reads === 2 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ ok: true, value: false }), setSessionsEnabled: async () => ({ ok: false, error: 'permission denied' }) });
  await f.client.start(); await tick(); const read = f.client.readSessions(); const save = f.client.setSessions(true);
  finish({ ok: true, value: true }); await Promise.all([read, save]); assert.equal(f.client.store.getState().sessions, false); assert.match(f.client.store.getState().sessionError, /permission denied/);
  f.client.stop(); assert.equal(f.listeners(), 0);
});

test('Codex App projects default to all selected and preserve a saved opt-out', async t => {
  const f = fixture(t, {}, { codexProjectIds: null }); await f.client.start();
  assert.deepEqual(f.client.store.getState().selected.codex, ['codex']);
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
  assert.equal(isDirty(f.client.store.getState()), true);
  f.client.select('codex', 'codex', false);
  await f.client.refresh('codex');
  assert.deepEqual(f.client.store.getState().selected.codex, []);
  await f.client.connect();
  assert.deepEqual(f.calls[0].codexProjectIds, []);
  const reopened = fixture(t, {}, { codexProjectIds: [] }); await reopened.client.start();
  assert.deepEqual(reopened.client.store.getState().selected.codex, []);
});

test('Codex defaults still select all when the initial project discovery is retried', async t => {
  let available = false;
  const f = fixture(t, { codexProjects: async () => available ? { ok: true, value: [{ id: 'codex', name: 'Codex' }] } : { ok: false, error: 'temporarily unavailable' } }, { codexProjectIds: null });
  await f.client.start(); available = true; await f.client.refresh('codex');
  assert.deepEqual(f.client.store.getState().selected.codex, ['codex']);
});

test('shared mode waits for the restart verification, blocks concurrent saves and retains drafts', async t => {
  let finish, progress, restarts = 0;
  const f = fixture(t, {
    connectCodexBackend: () => { restarts++; return new Promise(resolve => { finish = resolve; }); },
    onCodexSetupProgress: callback => { progress = callback; return () => { progress = undefined; }; },
  });
  await f.client.start();
  f.client.store.setState({ token: 'draft-token', name: 'Draft Mac' });
  f.client.select('codex', 'codex', true);
  assert.equal(typeof f.client.connectCodexBackend, 'function');
  const restarting = f.client.connectCodexBackend();
  await f.client.connectCodexBackend(); await f.client.connect();
  assert.equal(restarts, 1); assert.equal(f.calls.length, 0);
  assert.equal(f.client.store.getState().codexModeTarget, true);
  progress('正在强制退出 Codex，随后会自动重启…');
  assert.match(f.client.store.getState().codexModeProgress, /强制退出.*自动重启/);
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
  finish({ ok: true, value: { status: 'enabled', detail: 'ChatGPT 已重启，共享连接已验证' } });
  await restarting;
  const state = f.client.store.getState();
  assert.equal(state.codexModeTarget, null); assert.equal(state.codexWriteEnabled, false);
  assert.equal(state.codexModeProgress, ''); assert.equal(progress, undefined);
  assert.equal(state.codexReconnectRequired, true); assert.match(state.codexSharedMode.detail, /已验证/);
  assert.equal(state.token, 'draft-token'); assert.equal(state.name, 'Draft Mac');
  assert.deepEqual(state.selected.codex, ['codex']); assert.equal(isDirty(state), true);
  assert.equal(f.calls.length, 0);
});

test('failed restart preserves permission and exposes the actual failure', async t => {
  const f = fixture(t, { connectCodexBackend: async () => ({ ok: false, error: '桌面仍在使用独立进程' }) });
  await f.client.start();
  assert.equal(typeof f.client.connectCodexBackend, 'function');
  await f.client.connectCodexBackend();
  const state = f.client.store.getState();
  assert.equal(state.codexWriteEnabled, false); assert.equal(state.codexReconnectRequired, false);
  assert.match(state.codexModeError, /独立进程/); assert.equal(state.codexModeTarget, null);
});

test('a late restart result cannot change a reopened UI', async t => {
  let finish;
  const f = fixture(t, { connectCodexBackend: () => new Promise(resolve => { finish = resolve; }) });
  await f.client.start();
  assert.equal(typeof f.client.connectCodexBackend, 'function');
  const pending = f.client.connectCodexBackend();
  f.client.stop(); await f.client.start();
  finish({ ok: true, value: { status: 'enabled', detail: '已验证' } }); await pending;
  assert.equal(f.client.store.getState().codexReconnectRequired, false);
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
  assert.equal(f.client.store.getState().codexModeTarget, null);
});

test('verified restart still requires reconnecting when the saved shared-mode configuration is unchanged', async t => {
  const f = fixture(t, { connectCodexBackend: async () => ({ ok: true, value: { status: 'enabled', detail: '已验证，请保存并重连' } }) }, { codexWriteEnabled: true });
  await f.client.start();
  assert.equal(isDirty(f.client.store.getState()), false);
  await f.client.connectCodexBackend();
  assert.equal(isDirty(f.client.store.getState()), true);
  await f.client.connect();
  assert.equal(isDirty(f.client.store.getState()), false);
});


test('shared-mode status comes from the App on start and refresh without changing draft authorization', async t => {
  let status = 'enabled';
  const f = fixture(t, { codexSharedMode: async () => ({ ok: true, value: { status, detail: 'actual App state' } }) });
  await f.client.start();
  assert.equal(f.client.store.getState().codexSharedMode.status, 'enabled');
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
  f.client.store.setState({ token: 'draft-token' }); f.client.select('codex', 'codex', true);
  status = 'disabled'; await f.client.refresh('codex');
  assert.equal(f.client.store.getState().codexSharedMode.status, 'disabled');
  assert.equal(f.client.store.getState().token, 'draft-token');
  assert.deepEqual(f.client.store.getState().selected.codex, ['codex']);
  status = 'enabled'; f.client.stop(); await f.client.start();
  assert.equal(f.client.store.getState().codexSharedMode.status, 'enabled');
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
});

test('failed status reads display unknown instead of a stale enabled switch', async t => {
  let fail = false;
  const f = fixture(t, { codexSharedMode: async () => fail ? { ok: false, error: 'socket unavailable' } : { ok: true, value: { status: 'enabled', detail: 'connected' } } });
  await f.client.start(); fail = true; await f.client.readCodexSharedMode();
  assert.equal(f.client.store.getState().codexSharedMode.status, 'unknown');
  assert.match(f.client.store.getState().codexSharedMode.detail, /socket unavailable/);
  assert.equal(f.client.store.getState().codexModeReading, false);
});

test('a failed switch reads actual state even when the App changed before verification failed', async t => {
  let status = 'disabled';
  const f = fixture(t, {
    codexSharedMode: async () => ({ ok: true, value: { status, detail: 'current state' } }),
    connectCodexBackend: async () => { status = 'enabled'; return { ok: false, error: 'verification timed out' }; },
  });
  await f.client.start(); await f.client.connectCodexBackend();
  const state = f.client.store.getState();
  assert.equal(state.codexSharedMode.status, 'enabled'); assert.equal(state.codexWriteEnabled, false);
  assert.match(state.codexModeError, /verification timed out/);
});

test('a status read started before switching cannot overwrite the verified result', async t => {
  let reads = 0, finish;
  const f = fixture(t, {
    codexSharedMode: () => ++reads === 1 ? Promise.resolve({ ok: true, value: { status: 'disabled', detail: '' } }) : new Promise(resolve => { finish = resolve; }),
    connectCodexBackend: async () => ({ ok: true, value: { status: 'enabled', detail: 'verified' } }),
  });
  await f.client.start(); const pending = f.client.readCodexSharedMode();
  await f.client.connectCodexBackend();
  finish({ ok: true, value: { status: 'disabled', detail: 'stale' } }); await pending;
  assert.equal(f.client.store.getState().codexSharedMode.status, 'enabled');
});

test('remote access persists immediately without restarting App, saving drafts or losing project selection', async t => {
  let finish, switches = 0;
  const f = fixture(t, {
    connectCodexBackend: () => assert.fail('remote switch must not restart App'),
    setCodexRemoteEnabled: enabled => { switches++; return new Promise(resolve => { finish = () => resolve({ ok: true, value: { ...f.host, config: { ...f.host.config, codexRemoteEnabled: enabled } } }); }); },
  }, { codexRemoteEnabled: true, codexWriteEnabled: true, codexProjectIds: ['codex'] });
  await f.client.start();
  f.client.store.setState({ token: 'draft', name: 'Unsaved' });
  assert.equal(typeof f.client.setCodexRemoteEnabled, 'function');
  const pending = f.client.setCodexRemoteEnabled(false);
  await f.client.setCodexRemoteEnabled(false); await f.client.connect();
  assert.equal(switches, 1); assert.equal(f.calls.length, 0);
  assert.equal(f.client.store.getState().host.config.codexRemoteEnabled, true);
  finish(); await pending;
  const state = f.client.store.getState();
  assert.equal(state.host.config.codexRemoteEnabled, false);
  assert.equal(state.codexWriteEnabled, true);
  assert.equal(state.token, 'draft'); assert.equal(state.name, 'Unsaved');
  assert.deepEqual(state.selected.codex, ['codex']);
  assert.equal(isDirty(state), false);
  await f.client.connect(); assert.equal(f.calls[0].codexRemoteEnabled, false);
});

test('a failed remote access save keeps authoritative state and exposes the failure', async t => {
  const f = fixture(t, { setCodexRemoteEnabled: async () => ({ ok: false, error: 'disk failed' }) }, { codexRemoteEnabled: true });
  await f.client.start(); await f.client.setCodexRemoteEnabled(false);
  assert.equal(f.client.store.getState().host.config.codexRemoteEnabled, true);
  assert.match(f.client.store.getState().codexRemoteError, /disk failed/);
});
