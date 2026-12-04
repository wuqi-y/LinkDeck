import test from 'node:test';
import assert from 'node:assert/strict';
import { agyPage } from './helpers/antigravity.mjs';

test('unchanged transcript still replaces streaming text without resetting the paging cursor', async t => {
  const ui = await agyPage(t);
  const live = { start: 4, end: 5, rows: [{ index: 4, offset: 'live-4', role: 'agy', text: '新的实时正文' }] };
  ui.client.store.setState({ version: '1:100:1', before: 25, end: 100, rows: [{ offset: 0, role: '你', text: '任务' }] });
  ui.socket.handler = async () => ({ unchanged: true, live, runStatus: 'CASCADE_RUN_STATUS_RUNNING' });
  await ui.client.refresh();
  assert.equal(ui.state().live.rows[0].text, '新的实时正文'); assert.equal(ui.state().version, '1:100:1'); assert.equal(ui.state().before, 25);
});
test('failed live refresh cannot mask newer persisted text with an old snapshot', async t => {
  const ui = await agyPage(t); const final = { offset: 50, index: 1, role: 'agy', text: '已落盘的完整结果' };
  ui.client.store.setState({ version: '1:100:1', before: null, end: 100, live: { start: 1, end: 2, rows: [{ index: 1, role: 'agy', text: '旧快照' }] }, rows: [{ offset: 0, role: '你', text: '任务' }] });
  ui.socket.handler = async () => ({ version: '1:200:2', end: 200, before: 0, messages: [final], timingError: '实时输出暂不可用' });
  await ui.client.refresh(); assert.equal(ui.state().live, null); assert.equal(ui.state().rows[0].text, final.text); assert.equal(ui.state().error, '实时输出暂不可用');
});
