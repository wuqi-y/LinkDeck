import test from 'node:test';
import assert from 'node:assert/strict';
import { savedConfig, connectInput, trustedPage, desktopDevelopmentUrl } from '../client/config.ts';
import { agentDefinitions } from '../client/agents/registry.ts';
import { Connection } from '../client/connection.ts';
test('Codex remote access revokes reads and writes while preserving saved project choices', async () => {
  const config = savedConfig({ codexRemoteEnabled: false, codexWriteEnabled: true, codexProjectIds: ['chosen'] });
  assert.equal(config.codexRemoteEnabled, false);
  assert.deepEqual(config.codexProjectIds, ['chosen']);
  const codex = agentDefinitions.find(def => def.id === 'codex');
  assert.equal(codex.enabled(config), false);
  assert.equal(codex.enabled({ ...config, codexRemoteEnabled: true }), true);
  assert.equal(savedConfig({ codexProjectIds: ['chosen'] }).codexRemoteEnabled, true, 'preserve previously authorized history sharing');
  assert.throws(() => savedConfig({ codexRemoteEnabled: 'true' }), /开关/);
  const connection = new Connection({ root: '/unused', identity: () => ({ deviceId: '123456789', secret: 's'.repeat(43), verifier: { salt: 'A'.repeat(22), hash: 'A'.repeat(43) } }) });
  const changes = [];
  connection.config = { ...config, token: 'private' };
  connection.agents = { configure: async (...args) => changes.push(args) };
  connection.start = connection.stop = () => assert.fail('access changes must not restart other connections');
  assert.equal(typeof connection.configureCodex, 'function');
  await connection.configureCodex(false);
  assert.equal(changes[0][0], 'codex'); assert.equal(changes[0][1].codexRemoteEnabled, false);
  assert.deepEqual(changes[0][1].codexProjectIds, ['chosen']);
  await connection.configureCodex(true);
  assert.equal(connection.config.codexRemoteEnabled, true);
});
test('Codex writes default off and always use the App connection, ignoring legacy endpoints', () => {
  assert.equal(savedConfig({ codexProjectIds: ['project'] }).codexWriteEnabled, false);
  assert.throws(() => savedConfig({ codexWriteEnabled: 'true' }), /开关/);
  // A legacy saved endpoint (e.g. unix:// from the old shared-daemon flow) is dropped, not honoured.
  for (const codexEndpoint of ['unix://', 'ws://127.0.0.1:4999', 'ws://example.com:4999', 42]) {
    assert.equal('codexEndpoint' in savedConfig({ codexWriteEnabled: true, codexEndpoint }), false);
  }
  const base = { serverUrl: 'http://127.0.0.1:8787', name: 'Mac', token: 't'.repeat(43) };
  const enabled = connectInput({ ...base, codexWriteEnabled: true, codexEndpoint: 'ws://127.0.0.1:4999' }, '');
  assert.equal('codexEndpoint' in enabled, false); assert.equal(enabled.codexWriteEnabled, true);
});
test('client config preserves null defaults and empty authorization lists without exposing saved tokens', () => {
  const config = savedConfig({ deviceId: 'mac', serverUrl: 'http://127.0.0.1:8787', name: 'Mac', projectIds: null, pluginIds: [], codexProjectIds: [], encryptedToken: 'cipher' });
  assert.equal(config.projectIds, null); assert.deepEqual(config.pluginIds, []);
  assert.throws(() => savedConfig({ projectIds: [null] }), /ID/); assert.throws(() => savedConfig({ codexProjectIds: 'all' }), /格式/);
  const input = connectInput({ serverUrl: 'http://127.0.0.1:8787', name: 'Mac', token: '', projectIds: [], pluginIds: ['p', 'p'], codexProjectIds: [] }, 't'.repeat(43));
  assert.equal(input.token, 't'.repeat(43)); assert.deepEqual(input.pluginIds, ['p']); assert.deepEqual(input.projectIds, []);
  assert.throws(() => connectInput({ ...input, projectIds: [{}] }, ''), /ID/);
});
test('desktop development privileges are restricted to the explicit loopback page and port', () => {
  const page = 'http://127.0.0.1:5174/desktop.html';
  assert.equal(desktopDevelopmentUrl(page), page);
  assert.equal(trustedPage(page + '#/agent', page), true);
  for (const url of ['http://127.0.0.1:5175/desktop.html', page + '?injected=1', 'http://127.0.0.1:5174/other.html']) assert.equal(trustedPage(url, page), false);
  for (const url of ['https://example.com/desktop.html', 'http://localhost:5174/desktop.html', 'http://127.0.0.1/desktop.html',
    'http://127.0.0.1:5174/other.html', page + '?injected=1', page + '#/agent', 'http://user:password@127.0.0.1:5174/desktop.html', 'file:///desktop.html']) {
    assert.throws(() => desktopDevelopmentUrl(url), /本机开发服务/);
  }
});
test('HashRouter fragment changes remain authorized but foreign files, queries and origins do not', () => {
  const page = 'file:///app/dist/desktop/desktop.html';
  assert.equal(trustedPage(page, page), true); assert.equal(trustedPage(page + '#/agent', page), true);
  for (const url of ['file:///app/dist/desktop/other.html', page + '?injected=1', 'https://example.test/#/agent', 'invalid']) assert.equal(trustedPage(url, page), false);
});

test('Codex defaults migrate legacy empty choices once and preserve subsequent explicit empty saves', () => {
  assert.equal(savedConfig({}).codexProjectIds, null);
  assert.equal(savedConfig({ codexProjectIds: [] }).codexProjectIds, null);
  assert.deepEqual(savedConfig({ codexProjectIds: ['chosen'] }).codexProjectIds, ['chosen']);
  assert.deepEqual(savedConfig({ codexProjectSelectionVersion: 1, codexProjectIds: [] }).codexProjectIds, []);
  assert.equal(savedConfig({ codexProjectSelectionVersion: 1, codexProjectIds: null }).codexProjectIds, null);
  assert.throws(() => savedConfig({ codexProjectSelectionVersion: 2 }), /版本/);
});
