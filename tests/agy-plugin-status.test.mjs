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

test('Antigravity retries rejected catalogs, periodically resends unchanged items and stops on close', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const statuses = [], attempts = [];
  const host = new AgyHost({ projectIds: ['shared'] }, event => {
    attempts.push(event);
    if (attempts.length === 1) throw new Error('校验失败');
    return attempts.length !== 2;
  }, (detail, _reports, health) => statuses.push({ detail, health }));
  t.after(() => host.close());
  host.refreshChats = async () => {
    host.chats.set('chat', { id: 'chat', kind: 'chat', title: '共享会话', writable: false });
  };
  const advance = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)); };
  await host.poll(false);
  assert.match(statuses.at(-1).detail, /校验失败/);
  await advance(4000);
  assert.equal(statuses.at(-1).health, 'recovering');
  await advance(4000);
  assert.equal(attempts.length, 3);
  assert.equal(statuses.at(-1).health, 'readable');
  for (let i = 0; i < 7; i++) await advance(4000);
  assert.equal(attempts.length, 3);
  await advance(4000);
  assert.deepEqual(attempts[3], attempts[2]);
  host.close();
  await advance(60_000);
  assert.equal(attempts.length, 4);
});
