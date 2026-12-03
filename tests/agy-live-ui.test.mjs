import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../web/agy.js', import.meta.url), 'utf8');
const handlers = source.slice(source.indexOf('function replacedLog('), source.indexOf('function closePanel('));

test('unchanged transcript still refreshes streaming text and keeps history readers in place', async () => {
  const live = { start: 4, end: 5, rows: [{ index: 4, offset: 'live-4', role: 'agy', text: '新的实时正文' }] };
  const list = { scrollHeight: 2000, scrollTop: 100, clientHeight: 500 };
  let drawn = 0;
  const context = {
    attached: true, selected: { kind: 'chat' }, reading: false, forceRefresh: false, before: 25,
    generation: 1, historyVersion: '1:100:1', previousEnd: 100, liveSnapshot: null,
    messages: new Map([[0, { offset: 0, index: 0, role: '你', text: '任务' }]]), optimistic: null,
    call: async () => ({ unchanged: true, live, runStatus: 'CASCADE_RUN_STATUS_RUNNING' }),
    $: id => id === 'messages' ? list : {},
    drawMessages: () => { drawn++; }, controls() {}, syncScrollUi() {}, error(message) { throw new Error(message); },
  };
  vm.createContext(context); vm.runInContext(handlers, context);
  await context.refresh();
  assert.equal(drawn, 1);
  assert.equal(context.liveSnapshot.rows[0].text, '新的实时正文');
  assert.equal(context.historyVersion, '1:100:1');
  assert.equal(context.before, 25);
  assert.equal(list.scrollTop, 100);
});

test('a failed live refresh cannot mask newer persisted text with an old snapshot', async () => {
  const final = { offset: 50, index: 1, role: 'agy', text: '已落盘的完整结果' };
  const list = { scrollHeight: 2000, scrollTop: 100, clientHeight: 500 };
  const errors = [];
  const context = {
    attached: true, selected: { kind: 'chat' }, reading: false, forceRefresh: false, before: null,
    generation: 1, historyVersion: '1:100:1', previousEnd: 100,
    liveSnapshot: { start: 1, end: 2, rows: [{ index: 1, role: 'agy', text: '旧快照' }] },
    messages: new Map([[0, { offset: 0, index: 0, role: '你', text: '任务' }]]), optimistic: null,
    call: async () => ({ version: '1:200:2', end: 200, before: 0, messages: [final], timingError: '实时输出暂不可用' }),
    $: id => id === 'messages' ? list : {},
    drawMessages() {}, controls() {}, syncScrollUi() {}, error(message) { errors.push(message); },
  };
  vm.createContext(context); vm.runInContext(handlers, context);
  await context.refresh();
  assert.equal(context.liveSnapshot, null);
  assert.equal(context.messages.get(50).text, final.text);
  assert.deepEqual(errors, ['实时输出暂不可用']);
});
