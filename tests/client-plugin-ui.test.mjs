import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const source = await readFile(new URL('../client/ui/app.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../client/ui/index.html', import.meta.url), 'utf8');
const handlers = source.slice(source.indexOf('function selectedIds('), source.indexOf('function updatePipeline('))
  + source.slice(source.indexOf('async function loadChoices('), source.indexOf("$('toggle-all-projects').addEventListener"));

async function page(t) {
  const { document, HTMLInputElement, Event } = parseHTML(html);
  // Linkedom does not reflect the checked property used by the renderer's selectors.
  const original = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
  Object.defineProperty(HTMLInputElement.prototype, 'checked', {
    configurable: true, get() { return this.hasAttribute('checked'); },
    set(value) { this.toggleAttribute('checked', value); },
  });
  t.after(() => {
    if (original) Object.defineProperty(HTMLInputElement.prototype, 'checked', original);
    else delete HTMLInputElement.prototype.checked;
  });
  const $ = id => document.getElementById(id);
  const reports = [
    { id: 'app', status: 'ready', panelCount: 1, detail: '' },
    { id: 'tools', status: 'unsupported', panelCount: 0, detail: '仅提供 MCP 工具，未提供面板资源' },
    { id: 'broken', status: 'error', panelCount: 0, detail: '<img src=x onerror=alert(1)> catalog unavailable' },
  ];
  const state = { relay: 'online', config: { pluginIds: reports.map(r => r.id) }, pluginReports: reports };
  const context = vm.createContext({ document, $, latestState: state, savedPluginIds: state.config.pluginIds,
    savedProjectIds: [], projectCountTotal: 0, pluginCountTotal: reports.length, updatePipeline() {} });
  vm.runInContext(handlers, context);
  await context.loadChoices($('agy-plugins'), async () => ({ ok: true,
    value: [...reports.map(r => ({ id: r.id, name: r.id })), { id: 'new', name: 'new' }],
  }), state.config.pluginIds, 'empty');
  context.pluginCountTotal = 4;
  context.updateAgentOverview(state);
  const input = id => [...$('agy-plugins').querySelectorAll('input')].find(el => el.value === id);
  const row = id => input(id).closest('label');
  const toggle = (id, checked) => { input(id).checked = checked; input(id).dispatchEvent(new Event('change')); };
  return { $, context, state, row, toggle };
}

test('plugin selection count is separate from available panels and exposes discovery failures safely', async t => {
  const ui = await page(t);
  assert.equal(ui.$('plugins-count').textContent, '已勾选 3/4');
  assert.match(ui.$('plugins-capability-summary').textContent, /当前可共享 1 个面板/);
  assert.match(ui.row('app').textContent, /可共享 1 个面板/);
  assert.match(ui.row('tools').textContent, /无可共享面板.*未提供面板资源/);
  assert.match(ui.row('broken').textContent, /检测失败.*catalog unavailable/);
  assert.equal(ui.row('broken').querySelector('img'), null);
  assert.doesNotMatch(ui.$('overview-agent-meta').textContent, /已共享.*3 个插件/);
});

test('unsaved selections and disconnected clients cannot masquerade as supported panels', async t => {
  const ui = await page(t);
  ui.toggle('new', true);
  assert.match(ui.row('new').textContent, /待保存检测/);
  ui.toggle('app', false);
  assert.match(ui.row('app').textContent, /待取消共享/);
  assert.match(ui.$('plugins-capability-summary').textContent, /当前可共享 1 个面板/);
  ui.state.relay = 'offline';
  ui.context.updateAgentOverview(ui.state);
  assert.match(ui.row('tools').textContent, /待连接检测/);
  assert.doesNotMatch(ui.$('plugins-capability-summary').textContent, /可共享 1/);
  ui.state.relay = 'online';
  ui.state.pluginReports = [];
  ui.context.updateAgentOverview(ui.state);
  assert.match(ui.row('tools').textContent, /检测中/);
});
