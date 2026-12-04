import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesktop, isDirty } from '../frontend/desktop/store.ts';
import { tick } from './helpers/transport.mjs';
function fixture(t, overrides = {}, config = {}) {
  const calls = [], host = { deviceId: 'mac', relay: 'offline', bridge: 'offline', sessions: [], agents: {}, pluginReports: [], reconnecting: false, detail: '', config: { serverUrl: 'http://127.0.0.1:8787', name: 'Mac', tokenConfigured: true, projectIds: null, pluginIds: null, codexProjectIds: [], ...config } };
  const ok = value => Promise.resolve({ ok: true, value });
  let listeners = 0;
  const api = { codexSharedMode: () => ok({ status: 'disabled', detail: '正在独立运行' }), codexEndpoint: () => ok({ endpoint: '', detail: '未发现可连接的本机 WebSocket 地址' }), getState: () => ok(host), projects: () => ok([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]), plugins: () => ok([{ id: 'plugin', name: 'Plugin' }]), codexProjects: () => ok([{ id: 'codex', name: 'Codex' }]), sessionsEnabled: () => ok(false), setSessionsEnabled: value => ok(value), onState: () => { listeners++; return () => listeners--; }, connect: value => { calls.push(value); return ok({ ...host, config: { ...host.config, ...value } }); }, ...overrides };
  const client = createDesktop(api); t.after(() => client.stop()); return { client, calls, host, listeners: () => listeners };
}
test('Codex endpoint and write permission participate in dirty state and typed save', async t => {
  const f = fixture(t); await f.client.start();
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
  f.client.store.setState({ codexWriteEnabled: true, codexEndpoint: 'ws://127.0.0.1:4999/' });
  assert.equal(isDirty(f.client.store.getState()), true);
  await f.client.connect();
  assert.equal(f.calls[0].codexWriteEnabled, true); assert.equal(f.calls[0].codexEndpoint, 'ws://127.0.0.1:4999/');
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

test('an empty endpoint is auto-filled and saved without enabling write permission', async t => {
  const f = fixture(t, { codexEndpoint: async () => ({ ok: true, value: { endpoint: 'ws://127.0.0.1:4999/', detail: '自动填入' } }) });
  await f.client.start(); await tick();
  assert.equal(f.client.store.getState().codexEndpoint, 'ws://127.0.0.1:4999/');
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
  assert.equal(isDirty(f.client.store.getState()), true);
  await f.client.connect(); assert.equal(f.calls[0].codexEndpoint, 'ws://127.0.0.1:4999/');
});

test('endpoint detection does not overwrite a saved or in-flight user edit', async t => {
  let finish;
  const f = fixture(t, { codexEndpoint: () => new Promise(resolve => { finish = resolve; }) });
  await f.client.start();
  f.client.setCodexEndpoint('ws://127.0.0.1:5000/');
  finish({ ok: true, value: { endpoint: 'ws://127.0.0.1:4999/', detail: '检测结果' } }); await tick();
  assert.equal(f.client.store.getState().codexEndpoint, 'ws://127.0.0.1:5000/');
  let detected = false;
  const saved = fixture(t, { codexEndpoint: async () => { detected = true; throw new Error('must not replace saved endpoint'); } }, { codexEndpoint: 'ws://127.0.0.1:5001/' });
  await saved.client.start(); await saved.client.refresh('codex');
  assert.equal(detected, false); assert.equal(saved.client.store.getState().codexEndpoint, 'ws://127.0.0.1:5001/');
});

test('Codex defaults still select all when the initial project discovery is retried', async t => {
  let available = false;
  const f = fixture(t, { codexProjects: async () => available ? { ok: true, value: [{ id: 'codex', name: 'Codex' }] } : { ok: false, error: 'temporarily unavailable' } }, { codexProjectIds: null });
  await f.client.start(); available = true; await f.client.refresh('codex');
  assert.deepEqual(f.client.store.getState().selected.codex, ['codex']);
});

test('shared mode waits for the restart verification, blocks concurrent saves and retains drafts', async t => {
  let finish, restarts = 0;
  const f = fixture(t, { setCodexSharedMode: () => { restarts++; return new Promise(resolve => { finish = resolve; }); } });
  await f.client.start();
  f.client.store.setState({ token: 'draft-token', name: 'Draft Mac' });
  f.client.select('codex', 'codex', true);
  assert.equal(typeof f.client.setCodexSharedMode, 'function');
  const restarting = f.client.setCodexSharedMode(true);
  await f.client.setCodexSharedMode(true); await f.client.connect();
  assert.equal(restarts, 1); assert.equal(f.calls.length, 0);
  assert.equal(f.client.store.getState().codexModeTarget, true);
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
  finish({ ok: true, value: { status: 'enabled', detail: 'ChatGPT 已重启，共享连接已验证' } });
  await restarting;
  const state = f.client.store.getState();
  assert.equal(state.codexModeTarget, null); assert.equal(state.codexWriteEnabled, true);
  assert.equal(state.codexEndpoint, 'unix://'); assert.match(state.codexSharedMode.detail, /已验证/);
  assert.equal(state.token, 'draft-token'); assert.equal(state.name, 'Draft Mac');
  assert.deepEqual(state.selected.codex, ['codex']); assert.equal(isDirty(state), true);
  assert.equal(f.calls.length, 0);
});

test('failed restart preserves permission and endpoint and exposes the actual failure', async t => {
  const f = fixture(t, { setCodexSharedMode: async () => ({ ok: false, error: '桌面仍在使用独立进程' }) }, { codexEndpoint: 'ws://127.0.0.1:5001/' });
  await f.client.start();
  assert.equal(typeof f.client.setCodexSharedMode, 'function');
  await f.client.setCodexSharedMode(true);
  const state = f.client.store.getState();
  assert.equal(state.codexWriteEnabled, false); assert.equal(state.codexEndpoint, 'ws://127.0.0.1:5001/');
  assert.match(state.codexModeError, /独立进程/); assert.equal(state.codexModeTarget, null);
});

test('a late restart result cannot overwrite a reopened UI or an edited endpoint', async t => {
  let finish;
  const f = fixture(t, { setCodexSharedMode: () => new Promise(resolve => { finish = resolve; }) });
  await f.client.start();
  assert.equal(typeof f.client.setCodexSharedMode, 'function');
  const pending = f.client.setCodexSharedMode(true);
  f.client.stop(); await f.client.start();
  f.client.setCodexEndpoint('ws://127.0.0.1:5002/');
  finish({ ok: true, value: { status: 'enabled', detail: '已验证' } }); await pending;
  assert.equal(f.client.store.getState().codexEndpoint, 'ws://127.0.0.1:5002/');
  assert.equal(f.client.store.getState().codexWriteEnabled, false);
  assert.equal(f.client.store.getState().codexModeTarget, null);
});

test('verified restart still requires reconnecting when the saved shared-mode configuration is unchanged', async t => {
  const f = fixture(t, { setCodexSharedMode: async () => ({ ok: true, value: { status: 'enabled', detail: '已验证，请保存并重连' } }) }, { codexWriteEnabled: true, codexEndpoint: 'unix://' });
  await f.client.start();
  assert.equal(isDirty(f.client.store.getState()), false);
  await f.client.setCodexSharedMode(true);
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
    setCodexSharedMode: async () => { status = 'enabled'; return { ok: false, error: 'verification timed out' }; },
  });
  await f.client.start(); await f.client.setCodexSharedMode(true);
  const state = f.client.store.getState();
  assert.equal(state.codexSharedMode.status, 'enabled'); assert.equal(state.codexWriteEnabled, false);
  assert.match(state.codexModeError, /verification timed out/);
});

test('a status read started before switching cannot overwrite the verified result', async t => {
  let reads = 0, finish;
  const f = fixture(t, {
    codexSharedMode: () => ++reads === 1 ? Promise.resolve({ ok: true, value: { status: 'disabled', detail: '' } }) : new Promise(resolve => { finish = resolve; }),
    setCodexSharedMode: async () => ({ ok: true, value: { status: 'enabled', detail: 'verified' } }),
  });
  await f.client.start(); const pending = f.client.readCodexSharedMode();
  await f.client.setCodexSharedMode(true);
  finish({ ok: true, value: { status: 'disabled', detail: 'stale' } }); await pending;
  assert.equal(f.client.store.getState().codexSharedMode.status, 'enabled');
});

test('disabling shared mode prepares read-only access and requires explicit save', async t => {
  const f = fixture(t, {
    codexSharedMode: async () => ({ ok: true, value: { status: 'enabled', detail: '' } }),
    setCodexSharedMode: async enabled => { assert.equal(enabled, false); return { ok: true, value: { status: 'disabled', detail: '已关闭' } }; },
  }, { codexWriteEnabled: true, codexEndpoint: 'unix://', codexProjectIds: ['codex'] });
  await f.client.start(); await f.client.setCodexSharedMode(false);
  const state = f.client.store.getState();
  assert.equal(state.codexSharedMode.status, 'disabled'); assert.equal(state.codexWriteEnabled, false);
  assert.equal(state.codexReconnectRequired, true); assert.equal(f.calls.length, 0);
  assert.deepEqual(state.selected.codex, ['codex']); assert.equal(state.codexEndpoint, 'unix://');
  await f.client.connect(); assert.equal(f.calls[0].codexWriteEnabled, false);
});
