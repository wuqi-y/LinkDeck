import test from 'node:test';
import assert from 'node:assert/strict';
import { savedConfig, connectInput, trustedPage, desktopDevelopmentUrl } from '../client/config.ts';
test('Codex writes default off and use the shared daemon when the endpoint is empty', () => {
  assert.equal(savedConfig({ codexProjectIds: ['project'] }).codexWriteEnabled, false);
  const base = { serverUrl: 'http://127.0.0.1:8787', name: 'Mac', token: 't'.repeat(43) };
  for (const codexEndpoint of ['ws://example.com:4999', 'wss://127.0.0.1:4999', 'ws://localhost:4999', 'ws://127.0.0.1:4999/?token=secret']) {
    assert.throws(() => connectInput({ ...base, codexWriteEnabled: true, codexEndpoint }, ''));
  }
  assert.equal(connectInput({ ...base, codexWriteEnabled: true, codexEndpoint: '' }, '').codexEndpoint, '');
  assert.throws(() => savedConfig({ codexWriteEnabled: 'true' }), /开关/);
  const enabled = connectInput({ ...base, codexWriteEnabled: true, codexEndpoint: 'ws://127.0.0.1:4999' }, '');
  assert.equal(enabled.codexEndpoint, 'ws://127.0.0.1:4999/'); assert.equal(enabled.codexWriteEnabled, true);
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
