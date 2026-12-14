import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { agyPage } from './helpers/antigravity.mjs';
import { reactDom } from './helpers/react-dom.mjs';
import { mergeLiveRows, renderTimeline } from '../frontend/renderers/agy-timeline.ts';
import { AgyQuestionPanel } from '../frontend/antigravity/AgyQuestionPanel.tsx';
import { AntigravityPage } from '../frontend/antigravity/AntigravityPage.tsx';
import { createAntigravity } from '../frontend/antigravity/store.ts';
import { Socket, environment } from './helpers/transport.mjs';

test('AGY updates the fork action when the connected extension changes capabilities', async t => {
  const dom = await reactDom(t), client = createAntigravity(environment(new Socket()));
  await dom.render(createElement(MemoryRouter, null, createElement(AntigravityPage, { client })));
  const chat = { id: 'a', deviceId: 'mac', kind: 'chat', writable: true, title: 'Chat' };
  const rows = [{ role: 'agy', offset: 100, index: 7, text: '第一轮' }];
  const update = operations => dom.act(async () => client.store.setState({ selected: { ...chat, operations }, rows, attached: true }));
  await update(['message']);
  assert.ok(dom.document.querySelector('.copy-reply'));
  assert.equal(dom.document.querySelector('.fork-reply'), null);
  await update(['message', 'fork']);
  assert.ok(dom.document.querySelector('.fork-reply'));
  await update(undefined);
  assert.equal(dom.document.querySelector('.fork-reply'), null);
});

test('AGY forks once at an older answer and opens the matching catalog entry', async t => {
  const ui = await agyPage(t, async () => ({ id: 'chat-b' }));
  const dom = await reactDom(t);
  const timeline = dom.document.createElement('div'), progress = dom.document.createElement('div');
  const source = ui.state().selected;
  const devices = [{ id: 'mac', name: 'mac', agy: [source] }];
  ui.client.store.setState({ devices, deviceId: 'mac' });
  const rows = [{ role: 'agy', index: 7, offset: 100, text: '第一轮' }, { role: '你', index: 8, offset: 200, text: '继续' },
    { role: 'agy', index: 9, offset: 300, text: '下一轮' }];
  const draw = options => renderTimeline(timeline, progress, rows, source.runStatus, assert.fail, options);
  draw({});
  assert.equal(timeline.querySelector('.fork-reply'), null);
  draw({ onFork: ui.client.fork, forkDisabled: true });
  assert.equal(timeline.querySelector('.fork-reply').disabled, true);
  draw({ onFork: ui.client.fork });
  const buttons = timeline.querySelectorAll('.fork-reply');
  assert.equal(buttons.length, 1);
  buttons[0].click(); buttons[0].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ui.sent().map(m => [m.op, m.args, m.acquire]), [['fork', { lastTurnId: '7' }, true]]);
  assert.equal(ui.state().nextChat, 'chat-b');
  assert.equal(ui.state().selected.id, 'chat-a');
  ui.socket.receive({ type: 'catalog', devices: [{ ...devices[0], agy: [source, { ...source, id: 'chat-b' }] }] });
  assert.equal(ui.state().selected.id, 'chat-b');
});

test('AGY polling respects reading position during send and follows only at the bottom', async t => {
  const dom = await reactDom(t), client = createAntigravity(environment(new Socket()));
  await dom.render(createElement(MemoryRouter, null, createElement(AntigravityPage, { client })));
  const list = dom.document.querySelector('#messages');
  // Linkedom has no layout; model a viewport with 600px of scrollable content.
  Object.assign(list, { scrollHeight: 1000, clientHeight: 400, scrollTop: 0 });
  const update = patch => dom.act(async () => client.store.setState(patch));
  const scroll = top => dom.act(async () => {
    list.scrollTop = top;
    list.dispatchEvent(new dom.window.Event('scroll'));
  });
  await update({ selected: { id: 'a', kind: 'chat', title: 'Chat' }, rows: [{ role: '你', text: '旧消息', offset: 0 }] });
  await scroll(575);
  await update({ revision: 1 });
  assert.equal(list.scrollTop, 575);
  await scroll(110);
  await update({ optimistic: { text: '新消息', at: Date.now() } });
  await update({ revision: 2 });
  assert.equal(list.scrollTop, 110);
  await scroll(600);
  await update({ revision: 3 });
  assert.equal(list.scrollTop, list.scrollHeight);
});

test('AGY reconciles new echoes by step despite clock skew, without hiding an intentional repeat', async t => {
  const ui = await agyPage(t);
  const previous = { index: 3, offset: 0, role: '你', text: '再来一次', at: Date.now() };
  ui.client.store.setState({ rows: [previous], end: 100, draft: previous.text });
  await ui.client.submit(true);
  assert.ok(ui.state().optimistic, 'an earlier identical turn is not the echo');
  const echo = { ...previous, index: 5, offset: 'live-5', at: Date.now() - 60_000 };
  const live = { start: 5, end: 6, rows: [echo] };
  ui.socket.handler = async () => ({ unchanged: true, live });
  await ui.client.refresh();
  assert.equal(ui.state().optimistic, null);
  ui.socket.handler = async () => ({ version: '1:200:1', end: 200, before: null, messages: [previous, { ...echo, offset: 100 }], live });
  await ui.client.refresh();
  const dom = await reactDom(t);
  const timeline = dom.document.createElement('div');
  const { rows, optimistic } = ui.state();
  renderTimeline(timeline, dom.document.createElement('div'), mergeLiveRows(rows, ui.state().live), '', assert.fail, { optimistic });
  assert.equal(timeline.querySelectorAll('.user-bubble').length, 2);
});

test('AGY reconciles an unindexed saved echo with different line endings and host clock', async t => {
  const ui = await agyPage(t);
  ui.client.store.setState({ draft: '第一行\n第二行', end: 100 });
  ui.socket.handler = async op => op === 'history' ? { version: '1:200:1', end: 200, before: null,
    messages: [{ role: '你', offset: 100, text: '第一行\r\n第二行', at: Date.now() - 60_000 }] } : {};
  await ui.client.submit(true);
  assert.equal(ui.state().optimistic, null);
});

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

test('Antigravity keeps a new-chat draft on a rejected attachment submission and opens the acknowledged chat', async t => {
  const ui = await agyPage(t);
  const project = { ...ui.state().selected, id: 'project-entry', kind: 'project' };
  const created = { ...project, id: 'created-chat', kind: 'chat' };
  const attachments = [{ uploadId: '12345678-1234-4234-8234-123456789abc' }];
  const device = { id: 'mac', name: 'Mac', agy: [project] };
  ui.client.store.setState({ devices: [device], selected: project, deviceId: 'mac', draft: '看附件' });
  ui.socket.handler = async () => { throw new Error('首条消息未获确认'); };
  assert.equal(await ui.client.submit(false, null, attachments), false);
  assert.equal(ui.state().draft, '看附件');
  assert.match(ui.state().error, /首条消息未获确认/);
  assert.equal(ui.state().nextChat, '');

  ui.socket.handler = async () => ({ id: created.id });
  assert.equal(await ui.client.submit(false, null, attachments), true);
  assert.equal(ui.state().nextChat, created.id);
  assert.equal(ui.state().draft, '');
  assert.deepEqual(ui.sent().map(({ op, args }) => [op, args]), [
    ['create', { text: '看附件', model: 'model-a', attachments }],
    ['create', { text: '看附件', model: 'model-a', attachments }],
  ]);
  ui.socket.receive({ type: 'catalog', devices: [{ ...device, agy: [project, created] }] });
  assert.equal(ui.state().selected.id, created.id);
});

test('AGY loads older turns at the scroll boundary and fetches visible images within the conversation', async t => {
  const dom = await reactDom(t), socket = new Socket(), client = createAntigravity(environment(socket));
  const observers = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
  globalThis.IntersectionObserver = class {
    constructor(callback, options) { this.callback = callback; this.root = options.root; }
    observe(target) { observers.set(target, this); }
    unobserve(target) { if (observers.get(target) === this) observers.delete(target); }
    disconnect() { for (const target of observers.keys()) this.unobserve(target); }
  };
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'IntersectionObserver', previous); else delete globalThis.IntersectionObserver; });
  const show = element => {
    const observer = observers.get(element);
    assert.equal(observer.root, dom.document.getElementById('messages'));
    return dom.act(async () => observer.callback([{ isIntersecting: true, target: element }]));
  };
  const path = 'agy-image/media_1796631437299_90991e40.png';
  const page = { version: '1:100:1', before: 30, end: 100, messages: [{ role: '你', text: '最近一轮', index: 2, offset: 30 }],
    live: { start: 1, end: 3, rows: [{ role: '你', text: '最近一轮', index: 2, offset: 'live-2' }] } };
  let finishPoll;
  socket.handler = async (op, args) => {
    if (op === 'history' && args.before) return { ...page, before: null, end: 30, messages: [{ role: '你', text: '', images: [path], index: 1, offset: 0 }] };
    if (op === 'history' && args.version) return new Promise(resolve => { finishPoll = () => resolve({ unchanged: true, live: page.live }); });
    if (op === 'history') return page;
    if (op === 'file') return { path, mime: 'image/png', size: 3, offset: 0, version: 'a'.repeat(64), view: 'preview', data: 'aW1n' };
    return [];
  };
  await dom.render(createElement(MemoryRouter, null, createElement(AntigravityPage, { client })));
  await dom.act(async () => {
    socket.onopen();
    socket.receive({ type: 'catalog', devices: [{ id: 'mac', name: 'Mac', agy: [{ id: 'chat', project: 'Project', title: 'Chat', kind: 'chat' }] }] });
  });
  await dom.click('#tree .sessions .row');
  await dom.act(async () => socket.receive({ type: 'attached', deviceId: 'mac', sessionId: 'chat' }));
  const sentinel = dom.document.querySelector('.agy-load-older');
  assert.equal(sentinel.querySelector('button'), null);
  const poll = client.refresh();
  await show(sentinel);
  assert.equal(socket.messages.some(message => message.op === 'history' && message.args.before), false);
  assert.match(sentinel.textContent, /正在加载/);
  await dom.act(async () => { finishPoll(); await poll; });
  assert.equal(dom.document.querySelector('.agy-load-older'), null);
  const thumbnail = dom.document.querySelector('.agy-user-image');
  assert.ok(thumbnail);
  assert.equal(socket.messages.some(message => message.op === 'file'), false);
  await show(thumbnail);
  assert.match(thumbnail.querySelector('img').getAttribute('src'), /^blob:/);
  const file = socket.messages.find(message => message.op === 'file');
  assert.deepEqual([file.sessionId, file.args.path, file.args.view], ['chat', path, 'preview']);
  await dom.act(async () => client.choose(null));
  assert.equal(dom.document.querySelector('.agy-user-image'), null);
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
