import test from 'node:test';
import assert from 'node:assert/strict';
import { AgyHost } from '../client/agy/host.ts';
import { Connection } from '../client/connection.ts';

test('local capability changes are published even when the web panel catalog is unchanged', async t => {
  const updates = [], catalogs = [];
  const host = new AgyHost({ pluginIds: ['tools'] }, msg => catalogs.push(msg),
    (detail, reports) => updates.push({ detail, reports }));
  t.after(() => host.close());
  let detail = '未提供面板资源';
  host.plugins.refresh = async () => {
    host.plugins.reports = new Map([['tools', { id: 'tools', status: 'unsupported', panelCount: 0, detail }]]);
    return [];
  };
  await host.poll(true);
  assert.equal(updates[0].reports?.[0]?.status, 'unsupported');
  detail = '当前仅支持本地 stdio MCP 服务';
  await host.poll(true);
  assert.equal(updates.length, 2);
  assert.equal(updates[1].reports[0].detail, detail);
  assert.equal(catalogs[0].pluginReports, undefined, 'diagnostics stay on the local client');

  host.plugins.refresh = async () => { throw new Error('plugin config is invalid'); };
  await host.poll(true);
  assert.equal(updates[2].reports[0].status, 'error');
  assert.equal(updates[2].reports[0].panelCount, 0);
  assert.match(updates[2].reports[0].detail, /plugin config is invalid/);
});

test('disconnect clears previously discovered capabilities', () => {
  const connection = new Connection({ root: '.', identity: () => ({ deviceId: '123456789', secret: 's'.repeat(43), verifier: { salt: 'A'.repeat(22), hash: 'A'.repeat(43) } }) });
  connection.update({ pluginReports: [{ id: 'app', status: 'ready', panelCount: 1 }] });
  connection.stopAgents();
  assert.deepEqual(connection.state.pluginReports, []);
});
