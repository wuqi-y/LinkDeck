import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { agyPage } from './helpers/antigravity.mjs';
import { reactDom } from './helpers/react-dom.mjs';
import { renderTimeline } from '../frontend/renderers/agy-timeline.ts';
import { AgyQuestionPanel } from '../frontend/antigravity/AgyQuestionPanel.tsx';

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

test('waiting ask_question step pops up interactive panel, submits respond call, and renders ask-card in timeline', async t => {
  const ui = await agyPage(t);
  const questions = [
    { question: 'PDF 排版方式更偏好哪一种？', options: [{ id: 'a4', text: 'A4 横版分页' }, { id: 'long', text: '单页长图' }], isMultiSelect: false },
  ];
  const live = {
    start: 23,
    end: 24,
    rows: [{
      index: 23,
      offset: 'live-23',
      role: 'result',
      state: 'WAITING',
      waitingInteraction: true,
      questions,
      call: { name: 'ask_question', title: '1 个问题', index: 23, questions },
    }],
  };
  const calls = [];
  ui.socket.handler = async (op, args) => {
    calls.push({ op, args });
    if (op === 'history') return { unchanged: true, live, runStatus: 'CASCADE_RUN_STATUS_RUNNING' };
    return { answered: true };
  };

  const dom = await reactDom(t);
  await ui.client.refresh();
  const state = ui.state();
  assert.equal(state.live?.rows?.[0]?.waitingInteraction, true);
  assert.equal(state.live?.rows?.[0]?.questions?.length, 1);

  const timeline = dom.document.createElement('div');
  const progress = dom.document.createElement('div');
  renderTimeline(timeline, progress, state.live.rows, 'CASCADE_RUN_STATUS_RUNNING', () => {});
  assert.ok(timeline.querySelector('.ask-card.waiting'));

  await dom.render(createElement(AgyQuestionPanel, {
    stepIndex: 23,
    questions: state.live.rows[0].questions,
    disabled: false,
    onSubmit: (responses, cancelled) => ui.client.answerQuestion(23, responses, cancelled),
  }));
  const panel = dom.document.querySelector('.agy-question-panel');
  assert.ok(panel);
  const optBtn = [...panel.querySelectorAll('.agy-q-option')].find(b => b.textContent?.includes('A4 横版分页'));
  await dom.act(async () => optBtn.click());
  const submitBtn = panel.querySelector('.agy-q-submit');
  await dom.act(async () => submitBtn.click());

  const respondCall = calls.find(c => c.op === 'respond');
  assert.ok(respondCall);
  assert.equal(respondCall.args.stepIndex, 23);
  assert.deepEqual(respondCall.args.responses[0].selectedOptionIds, ['a4']);
});
