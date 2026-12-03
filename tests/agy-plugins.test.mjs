import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginPanels } from '../client/agy/plugins.mjs';

async function install(dir, id, version = '1', mode = '') {
  const root = join(dir, 'plugins', id);
  await mkdir(root, { recursive: true });
  await copyFile(new URL('./fixtures/agy-plugin.mjs', import.meta.url), join(root, 'serve.mjs'));
  await writeFile(join(root, 'plugin.json'), JSON.stringify({ name: id, displayName: 'App ' + id, version }));
  await writeFile(join(root, 'mcp_config.json'), JSON.stringify({ mcpServers: { panel: {
    command: 'node', disabledTools: ['disabled'], args: ['${PLUGIN_ROOT}/serve.mjs', id, version, mode],
  } } }));
}

test('local MCP apps serve their own pages and tools across updates, disable and removal', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agy-panels-')));
  const panels = new PluginPanels(['one', 'two'], { dir, data: dir });
  t.after(async () => { await panels.close(); await rm(dir, { recursive: true, force: true }); });
  await install(dir, 'one');
  await install(dir, 'hidden');
  assert.deepEqual(await panels.refresh(), []);
  assert.equal(panels.items.size, 1);
  await install(dir, 'two');
  assert.deepEqual(await panels.refresh(), []);
  assert.equal(panels.items.size, 2);
  const [one, two] = [...panels.items.keys()];
  const getHtml = async id => {
    const page = await panels.call(id, 'panel');
    assert.ok(page.html.length < page.length);
    await assert.rejects(panels.call(id, 'panel', { offset: page.html.length, version: 'wrong' }), /失效/);
    while (page.html.length < page.length) page.html += (await panels.call(id, 'panel', { offset: page.html.length, version: page.version })).html;
    assert.equal(page.html.length, page.length);
    return page.html;
  };
  assert.match(await getHtml(one), /ui:\/\/one\/v1/);
  assert.match(await getHtml(two), /ui:\/\/two\/v1/);
  assert.deepEqual((await panels.call(one, 'tools')).tools.map(t => t.name), ['open_one', 'one_action_1']);
  const args = { text: "中文 '$HOME'", value: [1, 2] };
  const result = await panels.call(one, 'tool', { name: 'one_action_1', arguments: args });
  assert.deepEqual(result.structuredContent, { args, version: '1', directory: join(dir,'plugins/one'), data: join(dir,'plugin_data/one') });
  assert.equal((await panels.call(two, 'launch')).content[0].text, 'open_two');
  for (const name of ['two_action_1', 'private', 'disabled', 'unknown']) await assert.rejects(panels.call(one, 'tool', { name }), /无权/);
  await install(dir, 'one', '2');
  await assert.rejects(panels.call(one, 'tool', { name: 'one_action_1' }), /改变/);
  assert.deepEqual(await panels.refresh(), []);
  await assert.rejects(panels.call(one, 'panel'), /更新或关闭/);
  const updated = [...panels.items.keys()].find(id => id !== two);
  assert.match(await getHtml(updated), /ui:\/\/one\/v2/);
  assert.equal((await panels.call(updated, 'tool', { name: 'one_action_2' })).structuredContent.version, '2');
  await assert.rejects(panels.call(updated, 'tool', { name: 'one_action_1' }), /无权/);
  await writeFile(join(dir, 'config.json'), JSON.stringify({ plugins: { one: { enabled: false } } }));
  await rm(join(dir, 'plugins/two'), {recursive: true});
  for (const id of [updated, two]) await assert.rejects(panels.call(id, 'launch'), /改变/);
  assert.deepEqual(await panels.refresh(), []);
  assert.equal(panels.items.size, 0);
  assert.equal(panels.servers.size, 0);
});

test('discovery reports panels, tools-only plugins and errors without opening extra connections', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agy-capabilities-')));
  const panels = new PluginPanels(['app', 'tools', 'broken'], { dir, data: dir });
  t.after(async () => { await panels.close(); await rm(dir, { recursive: true, force: true }); });
  await install(dir, 'app');
  await install(dir, 'tools', '1', 'tools-only');
  await install(dir, 'broken', '1', 'error');
  assert.match((await panels.refresh())[0], /catalog unavailable/);
  assert.equal(panels.reports?.get('app')?.status, 'ready');
  assert.equal(panels.reports.get('app').panelCount, 1);
  assert.equal(panels.reports.get('tools').status, 'unsupported');
  assert.match(panels.reports.get('tools').detail, /未提供面板资源/);
  assert.equal(panels.reports.get('broken').status, 'error');
  assert.match(panels.reports.get('broken').detail, /catalog unavailable/);
  assert.equal(panels.items.size, 1);
  const client = panels.servers.get(JSON.stringify(['app', 'panel'])).client;
  await panels.refresh();
  assert.equal(panels.servers.get(JSON.stringify(['app', 'panel'])).client, client);

  await install(dir, 'broken', '2');
  assert.deepEqual(await panels.refresh(), []);
  assert.equal(panels.reports.get('broken').status, 'ready');
  assert.equal(panels.items.size, 2);
  await writeFile(join(dir, 'config.json'), JSON.stringify({ plugins: { app: { enabled: false } } }));
  await panels.refresh();
  assert.equal(panels.reports.get('app').panelCount, 0);
  assert.equal(panels.reports.get('app').status, 'unavailable');
  await panels.close();
  assert.equal(panels.reports.size, 0);
});

test('one malformed plugin config does not invalidate another plugin panel', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agy-invalid-plugin-')));
  const panels = new PluginPanels(['app', 'broken'], { dir, data: dir });
  t.after(async () => { await panels.close(); await rm(dir, { recursive: true, force: true }); });
  await install(dir, 'app');
  await install(dir, 'broken');
  await panels.refresh();
  await writeFile(join(dir, 'plugins/broken/mcp_config.json'), '{invalid');
  let errors;
  await assert.doesNotReject(async () => { errors = await panels.refresh(); });
  assert.equal(errors.length, 1);
  assert.equal(panels.reports.get('broken').status, 'error');
  assert.equal(panels.reports.get('app').status, 'ready');
  assert.equal(panels.items.size, 1);
  assert.equal(panels.servers.size, 1);
});

test('a multi-server plugin keeps working panels while reporting individual failures and unsupported transports', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agy-partial-plugin-')));
  const panels = new PluginPanels(['mixed', 'remote'], { dir, data: dir });
  t.after(async () => { await panels.close(); await rm(dir, { recursive: true, force: true }); });
  await install(dir, 'mixed');
  await install(dir, 'remote');
  const file = join(dir, 'plugins/mixed/mcp_config.json');
  const config = JSON.parse(await readFile(file, 'utf8'));
  config.mcpServers.broken = { ...config.mcpServers.panel, args: ['${PLUGIN_ROOT}/serve.mjs', 'broken', '1', 'error'] };
  await writeFile(file, JSON.stringify(config));
  await writeFile(join(dir, 'plugins/remote/mcp_config.json'), JSON.stringify({ mcpServers: {
    remote: { url: 'https://example.invalid/mcp' }, disabled: { command: 'node', disabled: true },
  } }));
  assert.equal((await panels.refresh()).length, 1);
  assert.equal(panels.reports.get('mixed').status, 'partial');
  assert.equal(panels.reports.get('mixed').panelCount, 1);
  assert.match(panels.reports.get('mixed').detail, /broken.*catalog unavailable/);
  assert.equal(panels.reports.get('remote').status, 'unsupported');
  assert.match(panels.reports.get('remote').detail, /stdio.*已停用/);
  assert.equal(panels.servers.size, 1);
});
