import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginPanels } from '../client/agy/plugins.mjs';

async function install(dir, id, version = '1') {
  const root = join(dir, 'plugins', id);
  await mkdir(root, { recursive: true });
  await copyFile(new URL('./fixtures/agy-plugin.mjs', import.meta.url), join(root, 'serve.mjs'));
  await writeFile(join(root, 'plugin.json'), JSON.stringify({ name: id, displayName: 'App ' + id, version }));
  await writeFile(join(root, 'mcp_config.json'), JSON.stringify({ mcpServers: { panel: {
    command: 'node', disabledTools: ['disabled'], args: ['${PLUGIN_ROOT}/serve.mjs', id, version],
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
