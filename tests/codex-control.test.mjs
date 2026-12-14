import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, rename, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexControl, mergeUserInputRows, publicItem } from '../client/codex/control.ts';
import { codexProjectId } from '../client/codex/store.ts';
import { CODEX_PROJECTLESS } from '../shared/codex.ts';
const a = '12345678-1234-1234-1234-123456789abc', b = '22345678-1234-1234-1234-123456789abc';

async function fixture(t, recentOnly = false) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'codex-control-')));
  t.after(() => rm(home, { force: true, recursive: true }));
  const root = join(home, 'project'), other = join(home, 'private'); await mkdir(root); await mkdir(other);
  const project = { id: codexProjectId(root), name: 'project', root, appProjectId: 'app-one' };
  const thread = { id: a, cwd: root, name: 'Existing', canAcceptDirectInput: true, status: { type: 'idle' } };
  const threads = new Map([[a, thread]]), loaded = new Set([a]), calls = [], responses = [], rejected = [];
  let events, hook;
  const turns = new Map(), items = new Map();
  const rpc = {
    connect: async () => ({ codexHome: home }),
    request: async (method, params) => {
      calls.push({ method, params });
      const overridden = await hook?.(method, params); if (overridden !== undefined) return overridden;
      if (method === 'thread/loaded/list') return { data: [...loaded], nextCursor: null };
      if (method === 'thread/read' || method === 'thread/resume') return { thread: threads.get(params.threadId) };
      if (method === 'thread/start') {
        const created = { ...thread, id: b, cwd: params.cwd, name: 'New', status: { type: 'idle' } };
        threads.set(b, created); loaded.add(b); return { thread: created };
      }
      if (method === 'thread/turns/list') return { data: turns.has(params.threadId) ? [turns.get(params.threadId)] : [], nextCursor: null };
      if (method === 'thread/items/list' || method === 'thread/items/read') return { data: items.get(params.threadId) || [], nextCursor: null };
      if (method === 'turn/start') {
        threads.get(params.threadId).status = { type: 'active', activeFlags: [] };
        const turn = { id: 'turn-one', status: 'inProgress', error: null }; turns.set(params.threadId, turn); return { turn };
      }
      if (method === 'turn/steer' || method === 'turn/interrupt') return {};
      throw new Error('unexpected RPC ' + method);
    },
    respond: (id, result) => responses.push({ id, result }), reject: (id, message) => rejected.push({ id, message }),
    close: () => events.disconnected(new Error('closed')),
  };
  const control = new CodexControl(home, [recentOnly ? CODEX_PROJECTLESS.id : project.id], () => {}, callbacks => { events = callbacks; return rpc; });
  t.after(() => control.close());
  await control.start(); await control.refresh([project], [{ id: a }]); calls.length = 0;
  return { control, calls, responses, rejected, threads, loaded, turns, items, events, project, thread, root, other, home,
    hook: value => { hook = value; } };
}
const eventually = async action => {
  for (let i = 0; i < 100; i++) { if (await action()) return; await new Promise(resolve => setTimeout(resolve, 2)); }
  assert.fail('expected asynchronous request was not delivered');
};

test('a projectless share resumes and writes the original thread and revokes it when membership changes', async t => {
  const f = await fixture(t, true);
  const saved = { id: a, cwd: f.root, projectId: CODEX_PROJECTLESS.id };
  f.loaded.clear();
  await f.control.refresh([], [saved]);
  f.hook(method => { if (method === 'thread/resume') f.loaded.add(a); });
  await f.control.takeover(saved);
  const live = await f.control.refresh([], [saved]);
  assert.equal(live.get(a).projectId, CODEX_PROJECTLESS.id);
  await f.control.message(a, '继续');
  assert.equal(f.calls.find(call => call.method === 'turn/start').params.threadId, a);
  await assert.rejects(f.control.fileRoot(a), /未共享项目目录/);
  f.thread.projectId = 'private';
  await assert.rejects(f.control.message(a, '已移出', 'turn-one'), /移出共享项目/);
  await f.control.refresh([], []);
  await assert.rejects(f.control.message(a, '已撤销'), /未由指定/);
  assert.equal(f.calls.some(call => call.method === 'turn/steer'), false);
});

test('async questions attached to assistant messages appear as answerable requests while the turn keeps running', async t => {
  const f = await fixture(t);
  await f.control.message(a, '开始做吧');
  const question = '能否配置一个站点访问域名？';
  const options = ['可以配置，稍后提供域名', '目前只有现有域名，需要先做本地验证'];
  const item = { id: 'async-question', type: 'agentMessage', phase: 'commentary', delivery: 'async', text: question,
    questions: [{ title: question, options }] };
  f.events.notification('item/started', { threadId: a, turnId: 'turn-one', item });
  f.items.set(a, [{ turnId: 'turn-one', item }]);

  const activity = await f.control.activity(a);
  assert.equal(activity.runStatus, 'active');
  assert.equal(activity.requests.length, 1, 'structured async questions must open the existing question panel');
  const request = activity.requests[0];
  const questionId = JSON.stringify(['request_user_input_async', item.id, 0]);
  assert.equal(request.kind, 'input');
  assert.deepEqual(request.questions, [{ id: questionId, question, options: options.map(label => ({ label, description: '' })), secret: false }]);
  assert.equal((await f.control.activity(a)).requests[0].id, request.id, 'polling must preserve the panel and its draft');

  await f.control.respond(a, { id: request.id, answers: { [questionId]: options[1] } });
  const reply = f.calls.find(call => call.method === 'turn/steer');
  assert.equal(reply.params.expectedTurnId, 'turn-one');
  assert.equal(reply.params.input[0].text, `<send_user_message_question_reply>\n${JSON.stringify([{ questionItemId: questionId, question, answer: options[1] }])}\n</send_user_message_question_reply>`);
  assert.equal(f.responses.length, 0, 'async replies are user messages, not server-request acknowledgements');
  assert.deepEqual((await f.control.activity(a)).requests, [], 'a stale history snapshot must not resurrect a submitted question');
});

test('joining a long-running turn restores async questions older than the first history page', async t => {
  const f = await fixture(t);
  await f.control.message(a, '开始做吧');
  const recent = Array.from({ length: 40 }, (_, i) => ({ turnId: 'turn-one', item: { id: `command-${i}`, type: 'commandExecution', command: 'pwd', status: 'completed' } }));
  const question = { turnId: 'turn-one', item: { id: 'early-question', type: 'agentMessage', text: '配置域名？', questions: [{ title: '配置域名？', options: ['稍后提供', '本地验证'] }] } };
  f.hook((method, params) => {
    if (method === 'thread/items/list') return params.cursor === 'older-items'
      ? { data: [question], nextCursor: null }
      : { data: recent, nextCursor: 'older-items' };
  });
  const activity = await f.control.activity(a);
  assert.equal(activity.requests.length, 1);
  assert.equal(activity.requests[0].questions[0].question, '配置域名？');
  assert.equal(activity.messages.length, 40, 'question recovery must not change visible history pagination');
  assert.equal(activity.cursor, 'older-items');
  await f.control.activity(a);
  assert.equal(f.calls.filter(c => c.method === 'thread/items/list' && c.params.cursor === 'older-items').length, 1, 'already recovered history should not be rescanned on every poll');
});

test('async questions stay open after completion and answer by starting a new turn', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'work');
  const item = { id: 'question', type: 'agentMessage', text: '域名？', questions: [{ title: '域名？' }] };
  f.events.notification('item/started', { threadId: a, turnId: 'turn-one', item });
  f.events.notification('turn/completed', { threadId: a, turn: { id: 'turn-one', status: 'completed' } });
  f.turns.set(a, { id: 'turn-one', status: 'completed' });
  f.thread.status = { type: 'idle' };
  f.items.set(a, [{ turnId: 'turn-one', item }]);
  const request = (await f.control.activity(a)).requests[0];
  assert.ok(request, 'async questions are not approvals that expire at turn completion');
  await f.control.respond(a, { id: request.id, answers: { [request.questions[0].id]: 'apps.example.com' } });
  assert.equal(f.calls.filter(c => c.method === 'turn/start').length, 2);
  assert.match(f.calls.filter(c => c.method === 'turn/start').at(-1).params.input[0].text, /apps\.example\.com/);
  assert.equal(f.calls.some(c => c.method === 'turn/steer'), false);
});

test('desktop answers clear async questions across live events and history replay', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'work');
  const item = { id: 'question', type: 'agentMessage', text: '确认？', questions: [{ title: '域名？' }, { title: '环境？', options: ['本地'] }] };
  f.items.set(a, [{ turnId: 'turn-one', item }]);
  const request = (await f.control.activity(a)).requests[0];
  const answer = question => `<send_user_message_question_reply>\n${JSON.stringify({ questionItemId: question.id, question: question.question, answer: '本地' })}\n</send_user_message_question_reply>`;
  const reply = { id: 'desktop-answer', type: 'steeringUserMessage', status: 'pending', input: [{ type: 'text', text: answer(request.questions[0]) }] };
  f.events.notification('item/started', { threadId: a, turnId: 'turn-one', item: reply });
  assert.equal((await f.control.activity(a)).requests[0].questions.length, 2, 'pending steering is not an acknowledged answer');
  f.events.notification('item/completed', { threadId: a, turnId: 'turn-one', item: { ...reply, status: 'accepted' } });
  assert.equal((await f.control.activity(a)).requests[0].questions.length, 1);
  f.items.set(a, [{ turnId: 'turn-one', item: { id: 'answer', type: 'userMessage', content: [{ type: 'text', text: answer(request.questions[1]) }] } }, { turnId: 'turn-one', item }]);
  assert.deepEqual((await f.control.activity(a)).requests, []);
  await assert.rejects(f.control.respond(a, { id: request.id, answers: { [request.questions[1].id]: 'duplicate' } }), /过期/);
  assert.equal(f.calls.some(c => c.method === 'turn/steer'), false);
});

test('async answers validate every question and failed sends remain available for explicit retry', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'work');
  const item = { id: 'question', type: 'agentMessage', text: '确认？', questions: [{ title: '域名？' }, { title: '环境？' }] };
  f.items.set(a, [{ turnId: 'turn-one', item }]);
  const request = (await f.control.activity(a)).requests[0];
  await assert.rejects(f.control.respond(a, { id: request.id, answers: { unknown: 'yes' } }), /未知问题/);
  await assert.rejects(f.control.respond(a, { id: request.id, answers: { [request.questions[0].id]: 'yes' } }), /所有问题/);
  assert.equal(f.calls.some(c => c.method === 'turn/steer'), false);
  const answers = Object.fromEntries(request.questions.map(q => [q.id, 'yes']));
  f.hook(method => { if (method === 'turn/steer') throw new Error('not accepted'); });
  await assert.rejects(f.control.respond(a, { id: request.id, answers }), /not accepted/);
  assert.equal((await f.control.activity(a)).requests[0].id, request.id);
  assert.equal(f.calls.filter(c => c.method === 'turn/steer').length, 1);
  await f.control.respond(a, { id: request.id, skip: true });
  assert.deepEqual((await f.control.activity(a)).requests, []);
  assert.equal(f.calls.filter(c => c.method === 'turn/steer').length, 1, 'skip must not send a synthetic answer');
});

test('new turns invalidate async questions and reading old history cannot reopen them', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'work');
  const item = { id: 'question', type: 'agentMessage', text: '域名？', questions: [{ title: '域名？' }] };
  f.items.set(a, [{ turnId: 'turn-one', item }]);
  const request = (await f.control.activity(a)).requests[0];
  f.turns.set(a, { id: 'turn-two', status: 'inProgress' });
  f.events.notification('turn/started', { threadId: a, turn: { id: 'turn-two' } });
  assert.deepEqual((await f.control.activity(a, 'old-page')).requests, []);
  await assert.rejects(f.control.respond(a, { id: request.id, answers: { [request.questions[0].id]: 'yes' } }), /过期/);
  f.events.notification('item/completed', { threadId: a, turnId: 'turn-one', item });
  assert.deepEqual((await f.control.activity(a)).requests, []);
  assert.equal(f.calls.some(c => c.method === 'turn/steer'), false);
});

test('a delayed activity snapshot cannot replace questions from a newer live turn', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'work');
  const oldItem = { id: 'old-question', type: 'agentMessage', text: '旧问题', questions: [{ title: '旧问题' }] };
  f.items.set(a, [{ turnId: 'turn-one', item: oldItem }]);
  await f.control.activity(a);
  let finish;
  f.hook(method => {
    if (method === 'thread/turns/list') return new Promise(resolve => { finish = resolve; });
  });
  const pending = f.control.activity(a);
  await eventually(() => Boolean(finish));
  f.events.notification('turn/started', { threadId: a, turn: { id: 'turn-two' } });
  f.events.notification('item/started', { threadId: a, turnId: 'turn-two', item: { ...oldItem, id: 'new-question', questions: [{ title: '新问题' }] } });
  finish({ data: [{ id: 'turn-one', status: 'inProgress' }], nextCursor: null });
  assert.deepEqual((await pending).requests.map(request => request.questions[0].question), ['新问题']);
});

test('an async question answered on the desktop during send validation cannot be submitted again', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'work');
  const item = { id: 'question', type: 'agentMessage', text: '域名？', questions: [{ title: '域名？' }] };
  f.items.set(a, [{ turnId: 'turn-one', item }]);
  const request = (await f.control.activity(a)).requests[0], question = request.questions[0];
  let reads = 0;
  f.hook(method => {
    if (method === 'thread/turns/list' && ++reads === 3) {
      const text = `<send_user_message_question_reply>\n${JSON.stringify([{ questionItemId: question.id, question: question.question, answer: 'desktop answer' }])}\n</send_user_message_question_reply>`;
      f.events.notification('item/completed', { threadId: a, turnId: 'turn-one', item: { id: 'desktop-answer', type: 'userMessage', content: [{ type: 'text', text }] } });
    }
  });
  await assert.rejects(f.control.respond(a, { id: request.id, answers: { [question.id]: 'duplicate' } }), /过期|变化/);
  assert.equal(f.calls.some(c => c.method === 'turn/steer'), false);
});

test('async answer history displays the question and answer without its desktop protocol envelope', () => {
  const replies = [{ questionItemId: '["request_user_input_async","question",0]', question: '域名？', answer: '稍后提供' }];
  const text = `<send_user_message_question_reply>\n${JSON.stringify(replies)}\n</send_user_message_question_reply>`;
  const item = { id: 'reply', type: 'userMessage', content: [{ type: 'text', text }] };
  assert.equal(publicItem(item, 'turn-one').text, '域名？\n稍后提供');
  const plain = '请解释 <send_user_message_question_reply> 的含义';
  assert.equal(publicItem({ ...item, content: [{ type: 'text', text: plain }] }, 'turn-one').text, plain);
});

test('live async questions survive transcript eviction before history persistence', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'work');
  f.events.notification('item/started', { threadId: a, turnId: 'turn-one', item: { id: 'question', type: 'agentMessage', text: '域名？', questions: [{ title: '域名？' }] } });
  for (let i = 0; i < 45; i++) f.events.notification('item/completed', { threadId: a, turnId: 'turn-one', item: { id: `command-${i}`, type: 'commandExecution', command: 'pwd', status: 'completed' } });
  const activity = await f.control.activity(a);
  assert.equal(activity.messages.some(message => message.id.endsWith(':question')), false);
  assert.equal(activity.requests[0].questions[0].question, '域名？');
});

test('async question history rejects broken pagination and malformed options explicitly', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'work');
  f.hook(method => {
    if (method === 'thread/items/list') return { data: [{ turnId: 'turn-one', item: { id: 'message', type: 'agentMessage', text: 'working' } }], nextCursor: 'loop' };
  });
  await assert.rejects(f.control.activity(a), /分页异常/);
  assert.equal(f.calls.filter(call => call.method === 'thread/items/list').length, 2);
  f.hook(undefined);
  f.items.set(a, [{ turnId: 'turn-one', item: { id: 'question', type: 'agentMessage', text: '确认？', questions: [{ title: '确认？', options: ['有效', {}] }] } }]);
  await assert.rejects(f.control.activity(a), /选项/);
  assert.equal(f.responses.length, 0);
});

test('creates in the authorized root, retains partial creation and never restores an unloaded desktop thread', async t => {
  const f = await fixture(t);
  f.loaded.delete(a);
  await assert.rejects(f.control.message(a, 'no'), /未由指定/);
  assert.equal(f.calls.some(call => call.method === 'thread/resume' || call.method === 'turn/start'), false);
  f.hook(method => { if (method === 'turn/start') throw new Error('turn rejected'); });
  const created = await f.control.create(f.project.id, 'hello');
  assert.deepEqual(created, { sessionId: b, sent: false, error: 'turn rejected' });
  const catalog = await f.control.refresh([f.project], [{ id: a }]);
  assert.equal(catalog.has(b), true);
  const start = f.calls.find(c => c.method === 'thread/start').params;
  assert.deepEqual(start, { cwd: f.root, projectId: 'app-one' });
  await assert.rejects(f.control.create('private', 'no'), /共享项目/);
});

test('new remote chats use the current App owner permission selection and reject unknown modes', async t => {
  const f = await fixture(t);
  const state = { 'electron-renderer-content-owner': 'current',
    'electron-owner-atoms:current': { 'permission-selection-by-host-id:local': { kind: 'agent-mode', agentMode: 'full-access' } },
    'electron-owner-atoms:other': { 'permission-selection-by-host-id:local': { kind: 'agent-mode', agentMode: 'read-only' } } };
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify(state));
  await f.control.create(f.project.id, 'hello');
  assert.deepEqual(f.calls.find(c => c.method === 'thread/start').params,
    { cwd: f.root, projectId: 'app-one', permissions: ':danger-full-access', approvalPolicy: 'never', approvalsReviewer: 'user' });
  state['electron-owner-atoms:current']['permission-selection-by-host-id:local'].agentMode = 'future-mode';
  await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify(state));
  const before = f.calls.filter(c => c.method === 'thread/start').length;
  await assert.rejects(f.control.create(f.project.id, 'no'), /权限.*不受支持/);
  assert.equal(f.calls.filter(c => c.method === 'thread/start').length, before);
});

test('existing threads rejoin the same server; steering and stopping require the current turn', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'hello');
  assert.deepEqual(f.calls.find(c => c.method === 'thread/resume').params, { threadId: a, excludeTurns: true });
  assert.deepEqual(f.calls.find(c => c.method === 'turn/start').params, { threadId: a, input: [{ type: 'text', text: 'hello', text_elements: [] }] });
  await assert.rejects(f.control.message(a, 'again'), /正在执行/);
  await assert.rejects(f.control.message(a, 'no', 'stale'), /轮次已变化/);
  await f.control.message(a, 'refine', 'turn-one');
  await assert.rejects(f.control.stop(a, 'stale'), /轮次已变化/);
  await f.control.stop(a, 'turn-one');
  assert.equal(f.calls.filter(c => c.method === 'turn/start').length, 1);
  assert.equal(f.calls.filter(c => c.method === 'thread/resume').length, 1);
  assert.equal(f.calls.find(c => c.method === 'turn/steer').params.expectedTurnId, 'turn-one');
  assert.equal(f.calls.find(c => c.method === 'turn/interrupt').params.turnId, 'turn-one');
});

test('missing current-owner choices never borrow another account or legacy full-access settings', async t => {
  const f = await fixture(t);
  const state = { 'electron-owner-atoms:other': { 'permission-selection-by-host-id:local': { kind: 'agent-mode', agentMode: 'full-access' } },
    'agent-mode': 'full-access' };
  for (const owner of [undefined, 'current']) {
    await writeFile(join(f.home, '.codex-global-state.json'), JSON.stringify({ ...state, 'electron-renderer-content-owner': owner }));
    await f.control.create(f.project.id, 'hello');
    assert.deepEqual(f.calls.filter(c => c.method === 'thread/start').at(-1).params, { cwd: f.root, projectId: 'app-one' });
  }
});

test('current App permission profiles and defaults remain explicit; corrupt settings fail before creating a chat', async t => {
  const f = await fixture(t), file = join(f.home, '.codex-global-state.json');
  for (const [selection, overrides] of [
    [{ kind: 'profile', profileId: 'my-profile' }, { permissions: 'my-profile' }],
    [{ kind: 'server-default' }, {}],
    [{ kind: 'agent-mode', agentMode: 'read-only' }, { permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' }],
  ]) {
    await writeFile(file, JSON.stringify({ 'electron-renderer-content-owner': 'current', 'electron-owner-atoms:current': { 'permission-selection-by-host-id:local': selection } }));
    await f.control.create(f.project.id, 'hello');
    assert.deepEqual(f.calls.filter(c => c.method === 'thread/start').at(-1).params, { cwd: f.root, projectId: 'app-one', ...overrides });
  }
  const before = f.calls.filter(c => c.method === 'thread/start').length;
  await writeFile(file, '{broken');
  await assert.rejects(f.control.create(f.project.id, 'no'), SyntaxError);
  assert.equal(f.calls.filter(c => c.method === 'thread/start').length, before);
});

test('project changes, unsupported direct input and symlink replacement prevent writes', async t => {
  const f = await fixture(t);
  f.thread.cwd = f.other;
  await assert.rejects(f.control.message(a, 'no'), /共享项目/);
  f.thread.cwd = f.root; f.thread.canAcceptDirectInput = false;
  await assert.rejects(f.control.message(a, 'no'), /不接受/);
  f.thread.canAcceptDirectInput = true;
  await rename(f.root, f.root + '-old'); await symlink(f.other, f.root);
  await assert.rejects(f.control.message(a, 'no'), /路径发生变化/);
  assert.equal(f.calls.some(c => ['turn/start', 'thread/resume'].includes(c.method)), false);
});

test('approvals are scoped, explicit, single use, and resolved notifications invalidate them', async t => {
  const f = await fixture(t); await f.control.message(a, 'hello');
  const params = { threadId: a, turnId: 'turn-one', itemId: 'command', command: 'rm example', availableDecisions: ['accept', 'decline', 'acceptForSession'] };
  f.events.request(90, 'item/commandExecution/requestApproval', params);
  let request;
  await eventually(async () => { request = (await f.control.activity(a)).requests[0]; return request; });
  assert.equal(f.responses.length, 0); assert.deepEqual(request.decisions, ['accept', 'decline']); assert.match(request.details, /rm example/);
  await assert.rejects(f.control.respond(a, { id: request.id, decision: 'acceptForSession' }), /不接受/);
  await f.control.respond(a, { id: request.id, decision: 'accept' });
  assert.deepEqual(f.responses, [{ id: 90, result: { decision: 'accept' } }]);
  await assert.rejects(f.control.respond(a, { id: request.id, decision: 'accept' }), /过期/);
  f.events.request(91, 'item/commandExecution/requestApproval', params);
  await eventually(async () => (await f.control.activity(a)).requests.length);
  f.events.notification('serverRequest/resolved', { threadId: a, requestId: 91 });
  assert.equal((await f.control.activity(a)).requests.length, 0);
  f.events.request(92, 'item/tool/call', { ...params, tool: 'unknown' });
  f.events.request(93, 'item/commandExecution/requestApproval', { ...params, threadId: b });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.rejected, []);
  assert.equal(f.responses.length, 1);
});

test('a resolved approval cannot be resurrected by a delayed authorization check', async t => {
  const f = await fixture(t); await f.control.message(a, 'hello');
  let release;
  f.hook(method => method === 'thread/loaded/list' ? new Promise(resolve => { release = resolve; }) : undefined);
  f.events.request(100, 'item/commandExecution/requestApproval', { threadId: a, turnId: 'turn-one', itemId: 'command' });
  await eventually(() => release);
  f.events.notification('serverRequest/resolved', { threadId: a, requestId: 100 });
  f.hook(undefined); release({ data: [a], nextCursor: null });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual((await f.control.activity(a)).requests, []);
  assert.deepEqual(f.responses, []);
});

test('file approvals display the actual changes and user questions require all answers', async t => {
  const f = await fixture(t); await f.control.message(a, 'hello');
  f.items.set(a, [{ turnId: 'turn-one', item: { id: 'patch', type: 'fileChange', changes: [{ path: 'file.ts', diff: '+hello' }] } }]);
  f.events.request(1, 'item/fileChange/requestApproval', { threadId: a, turnId: 'turn-one', itemId: 'patch' });
  let request; await eventually(async () => { request = (await f.control.activity(a)).requests[0]; return request; });
  assert.match(request.details, /\+hello/);
  f.events.notification('serverRequest/resolved', { threadId: a, requestId: 1 });
  f.events.request(2, 'item/tool/requestUserInput', { threadId: a, turnId: 'turn-one', itemId: 'question', questions: [{ id: 'choice', question: 'Which?', options: [{ label: 'One', description: 'first' }], isSecret: false }] });
  await eventually(async () => { request = (await f.control.activity(a)).requests[0]; return request?.kind === 'input'; });
  await assert.rejects(f.control.respond(a, { id: request.id, answers: {} }), /回答/);
  await f.control.respond(a, { id: request.id, answers: { choice: 'One' } });
  assert.deepEqual(f.responses.at(-1), { id: 2, result: { answers: { choice: { answers: ['One'] } } } });
});

test('public history and streaming exclude private reasoning and never accept an untyped delta', async t => {
  const f = await fixture(t);
  for (const item of [{ id: 'x', type: 'reasoning', content: ['SECRET'] }, { id: 'x', type: 'hookPrompt', fragments: ['SECRET'] }, { id: 'x', type: 'agentMessage', phase: 'analysis', text: 'SECRET' }]) assert.equal(publicItem(item, 'turn-one'), null);
  f.items.set(a, [{ turnId: 'turn-one', item: { id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'hello' }] } }]);
  f.events.notification('item/agentMessage/delta', { threadId: a, turnId: 'turn-one', itemId: 'unknown', delta: 'SECRET' });
  f.events.notification('item/started', { threadId: a, turnId: 'turn-one', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '' } });
  f.events.notification('item/agentMessage/delta', { threadId: a, turnId: 'turn-one', itemId: 'answer', delta: 'world' });
  const activity = await f.control.activity(a);
  assert.deepEqual(activity.messages.map(m => m.text), ['hello', 'world']);
  assert.doesNotMatch(JSON.stringify(activity), /SECRET/);
});

test('concurrent mutations fail explicitly and closing cannot replay or accept new work', async t => {
  const f = await fixture(t); let finish;
  const first = f.control.execute(a, () => new Promise(resolve => { finish = resolve; }));
  await assert.rejects(f.control.execute(a, () => f.control.message(a, 'duplicate')), /等待确认/);
  finish(); await first;
  f.control.close(); const count = f.calls.length;
  await assert.rejects(f.control.message(a, 'after close'), /断开/);
  assert.equal(f.calls.length, count);
});

test('different Codex homes fail before any thread RPC is issued', async t => {
  const f = await fixture(t);
  const calls = [];
  const replacement = new CodexControl(f.home, [f.project.id], () => {}, () => ({
    connect: async () => ({ codexHome: f.other }), close() {}, request: method => calls.push(method),
  }));
  t.after(() => replacement.close());
  await replacement.start();
  await replacement.refresh([f.project], [{ id: a }]);
  assert.equal(replacement.ready, false); assert.match(replacement.detail, /Home.*不一致/);
  assert.deepEqual(calls, []);
});


test('explicit takeover validates persisted project membership and never sends a turn', async t => {
  const f = await fixture(t); f.loaded.delete(a);
  f.hook((method, params) => {
    if (method === 'thread/resume') { f.loaded.add(params.threadId); return { thread: f.thread }; }
  });
  await f.control.takeover({ id: a, cwd: f.root });
  assert.equal(f.calls.filter(c => c.method === 'thread/resume').length, 1);
  assert.deepEqual(f.calls.find(c => c.method === 'thread/resume').params, { threadId: a, excludeTurns: true });
  assert.equal(f.calls.some(c => c.method === 'turn/start'), false);
  await assert.rejects(f.control.takeover({ id: a, cwd: f.other }), /共享项目/);
});

test('foreign locks fail explicitly, and releasing an active thread is refused', async t => {
  const f = await fixture(t); f.loaded.delete(a);
  f.hook(method => { if (method === 'thread/resume') throw new Error('thread is already open in another app'); });
  await assert.rejects(f.control.takeover({ id: a, cwd: f.root }), /另一|another app/);
  assert.equal(f.calls.some(c => c.method === 'turn/start'), false);
  f.hook(undefined); f.loaded.add(a); await f.control.message(a, 'hello');
  await assert.rejects(f.control.release(a), /停止|完成/);
  f.thread.status = { type: 'idle' }; f.turns.clear();
  f.hook(method => { if (method === 'thread/unsubscribe') { f.loaded.delete(a); return { status: 'unsubscribed' }; } });
  await f.control.release(a);
  await assert.rejects(f.control.message(a, 'after release'), /未由指定/);
});


test('new threads send the first message before requesting materialized history', async t => {
  const f = await fixture(t);
  f.hook((method, params) => {
    if (method === 'thread/turns/list' && params.threadId === b && !f.turns.has(b)) throw new Error('not materialized yet');
  });
  const created = await f.control.create(f.project.id, 'first');
  assert.equal(created.sent, true);
  assert.equal(f.calls.filter(c => c.method === 'turn/start').length, 1);
  assert.equal(f.calls.some(c => c.method === 'thread/turns/list' && c.params.threadId === b), false);
});

test('a completed failed turn can accept explicit follow-up or release while its error stays visible', async t => {
  const f = await fixture(t);
  f.thread.status = { type: 'systemError' };
  f.turns.set(a, { id: 'failed-turn', status: 'failed', error: { message: 'Upstream request failed' } });
  assert.match((await f.control.activity(a)).notice, /Upstream/);
  await f.control.message(a, 'retry explicitly');
  assert.equal(f.calls.filter(c => c.method === 'turn/start').length, 1);
  f.thread.status = { type: 'systemError' }; f.turns.set(a, { id: 'retry-turn', status: 'failed' });
  f.hook(method => method === 'thread/unsubscribe' ? { status: 'unsubscribed' } : undefined);
  await f.control.release(a);
  // Shared WS servers may still load this thread for another subscriber; don't silently rejoin.
  assert.equal((await f.control.refresh([f.project], [{ id: a }])).has(a), false);
});

test('forks are assigned to the authorized App project and a partial assignment never creates twice', async t => {
  const f = await fixture(t);
  f.hook((method, params) => {
    if (method === 'thread/fork') { const thread = { ...f.thread, id: b }; f.threads.set(b, thread); f.loaded.add(b); return { thread }; }
    if (method === 'thread/metadata/update') { assert.equal(params.projectId, f.project.appProjectId); throw new Error('assignment unavailable'); }
  });
  const result = await f.control.fork({ id: a, cwd: f.root });
  assert.deepEqual(f.calls.find(c => c.method === 'thread/fork').params,
    { threadId: a, excludeTurns: true, deferGoalContinuation: true }, 'forks retain the original permissions');
  assert.equal(result.sessionId, b); assert.match(result.error, /分叉已创建.*assignment unavailable/);
  assert.equal((await f.control.refresh([f.project], [{ id: a }])).has(b), true);
  assert.equal(f.calls.filter(c => c.method === 'thread/fork').length, 1);
  assert.equal(f.calls.some(c => c.method === 'turn/start'), false);
});

test('message forks preserve the selected turn boundary and never start a turn', async t => {
  const f = await fixture(t);
  f.hook(method => {
    if (method === 'thread/fork') { const thread = { ...f.thread, id: b }; f.threads.set(b, thread); f.loaded.add(b); return { thread }; }
    if (method === 'thread/metadata/update') return {};
  });
  await f.control.fork({ id: a, cwd: f.root }, 'chosen-turn');
  assert.equal(f.calls.find(call => call.method === 'thread/fork').params.lastTurnId, 'chosen-turn');
  assert.equal(f.calls.some(call => call.method === 'turn/start'), false);
});

test('public memory metadata survives item conversion and hook statistics survive turn completion', async t => {
  const memoryCitation = { entries: [{ path: 'MEMORY.md', lineStart: 2, lineEnd: 4, note: 'context' }], threadIds: [] };
  assert.deepEqual(publicItem({ id: 'answer', type: 'agentMessage', text: 'Done', memoryCitation }, 'one').memoryCitation, memoryCitation);
  const f = await fixture(t);
  f.items.set(a, [
    { turnId: 'one', item: { id: 'a', type: 'agentMessage', text: 'First', phase: 'final_answer' } },
    { turnId: 'two', item: { id: 'b', type: 'agentMessage', text: 'Second', phase: 'final_answer' } },
  ].reverse());
  f.events.notification('hook/completed', { threadId: a, turnId: 'one', run: { id: 'hook', eventName: 'Stop', status: 'completed', durationMs: 12, entries: [{ text: 'PRIVATE' }] } });
  f.events.notification('turn/completed', { threadId: a, turn: { id: 'one', status: 'completed' } });
  const activity = await f.control.activity(a);
  assert.equal(activity.messages[0].hookRun.durationMs, 12);
  assert.deepEqual(activity.messages.map(row => row.turnId), ['one', 'one', 'two']);
  assert.doesNotMatch(JSON.stringify(activity), /PRIVATE/);
});

test('first metadata reads tolerate a bounded rollout flush without resending a turn', async t => {
  const f = await fixture(t);
  await f.control.create(f.project.id, 'hello');
  let reads = 0;
  f.hook((method, params) => {
    if (method === 'thread/read' && params.threadId === b && ++reads < 3) throw new Error('rollout /test/session.jsonl is empty');
  });
  assert.ok((await f.control.refresh([f.project], [])).has(b));
  assert.equal(reads, 3);
  assert.equal(f.calls.filter(c => c.method === 'turn/start').length, 1);
  f.hook(method => { if (method === 'thread/read') throw new Error('permission denied'); });
  await assert.rejects(f.control.refresh([f.project], []), /permission denied/);
});

test('reasoning summary streams publicly while raw content remains excluded; token usage and turn diff update', async t => {
  const f = await fixture(t);
  assert.equal(publicItem({ id: 'r0', type: 'reasoning', content: ['RAW_SECRET'], summary: [] }, 'turn-one'), null);
  const pub = publicItem({ id: 'r1', type: 'reasoning', content: ['RAW_SECRET'], summary: ['Checking auth flow'] }, 'turn-one');
  assert.equal(pub?.kind, 'reasoning');
  assert.equal(pub?.text, 'Checking auth flow');
  assert.doesNotMatch(JSON.stringify(pub), /RAW_SECRET/);

  f.events.notification('item/reasoning/summaryPartAdded', { threadId: a, turnId: 'turn-one', itemId: 'r2', summaryIndex: 0 });
  f.events.notification('item/reasoning/summaryTextDelta', { threadId: a, turnId: 'turn-one', itemId: 'r2', summaryIndex: 0, delta: 'Step 1' });
  f.events.notification('item/reasoning/textDelta', { threadId: a, turnId: 'turn-one', itemId: 'r2', delta: 'RAW_DELTA_SECRET' });
  f.events.notification('thread/tokenUsage/updated', { threadId: a, turnId: 'turn-one', tokenUsage: { last: { totalTokens: 1200 }, total: { totalTokens: 3400 }, modelContextWindow: 128000 } });
  f.events.notification('turn/diff/updated', { threadId: a, turnId: 'turn-one', diff: '+line1\n-line2' });

  const activity = await f.control.activity(a);
  assert.ok(activity.messages.some(m => m.kind === 'reasoning' && m.text === 'Step 1'));
  assert.doesNotMatch(JSON.stringify(activity), /RAW_DELTA_SECRET/);
  assert.deepEqual(activity.tokenUsage, { used: 1200, limit: 128000, total: 3400 });
  assert.equal(activity.turnDiff, '+line1\n-line2');
});

test('models, queue, enqueue, dequeue (delete and steer) and model/effort turn options work', async t => {
  const f = await fixture(t);
  const queued = [];
  f.hook((method, params) => {
    if (method === 'model/list') {
      return {
        data: [{
          id: 'gpt-5', model: 'gpt-5', displayName: '6 Astra', description: 'Flagship',
          isDefault: true, defaultReasoningEffort: 'high',
          supportedReasoningEfforts: [
            { reasoningEffort: 'low', description: 'Fast' },
            { reasoningEffort: 'high', description: 'Deep' },
            { reasoningEffort: 'xhigh', description: 'Max' },
          ],
        }],
      };
    }
    if (method === 'thread/queue/add') {
      const sub = { id: 'q-' + (queued.length + 1), clientUserMessageId: params.clientUserMessageId, input: params.input };
      queued.push(sub);
      return { queuedSubmission: sub };
    }
    if (method === 'thread/queue/list') return { data: [...queued], nextCursor: null };
    if (method === 'thread/queue/delete') {
      const idx = queued.findIndex(q => q.id === params.queuedSubmissionId);
      if (idx >= 0) queued.splice(idx, 1);
      return { deleted: idx >= 0 };
    }
    if (method === 'thread/queue/start') {
      const idx = queued.findIndex(q => q.id === params.queuedSubmissionId);
      if (idx >= 0) queued.splice(idx, 1);
      return { turn: { id: 'turn-from-queue', status: 'inProgress' } };
    }
  });

  const models = await f.control.models();
  assert.equal(models.defaultModel, 'gpt-5');
  assert.equal(models.models[0].supportedReasoningEfforts.length, 3);

  await f.control.message(a, 'start with xhigh', undefined, { model: 'gpt-5', effort: 'xhigh' });
  const turnStart = f.calls.find(c => c.method === 'turn/start').params;
  assert.equal(turnStart.model, 'gpt-5');
  assert.equal(turnStart.effort, 'xhigh');

  await f.control.enqueue(a, 'queued one');
  await f.control.enqueue(a, 'queued two');
  const listed = await f.control.queue(a);
  assert.deepEqual(listed.map(q => q.text), ['queued one', 'queued two']);

  await f.control.dequeue(a, listed[0].id, 'steer');
  assert.equal(f.calls.find(c => c.method === 'turn/steer').params.expectedTurnId, 'turn-one');
  assert.equal((await f.control.queue(a)).length, 1);

  await f.control.dequeue(a, listed[1].id, 'delete');
  assert.equal((await f.control.queue(a)).length, 0);
});

test('plan mode collaborationMode, skip/header on requestUserInput, deduplicated replay, and slash operations', async t => {
  const f = await fixture(t);
  f.hook(async (method, params) => {
    if (method === 'collaborationMode/list') {
      return {
        data: [
          { mode: 'plan', settings: { developer_instructions: '# Plan Mode' } },
          { mode: 'default', settings: { developer_instructions: '# Default Mode' } },
        ],
      };
    }
    if (method === 'mcpServerStatus/list') {
      return { data: [{ name: 'github', authStatus: 'connected', tools: { search: {}, read: {} }, resources: [{ uri: 'r1' }] }] };
    }
    if (method === 'account/rateLimits/read') return { rateLimits: { tier: 'plus' } };
    if (method === 'thread/compact/start') return {};
    if (method === 'thread/archive') { f.loaded.delete(params.threadId); return {}; }
  });

  await f.control.message(a, 'design update flow', undefined, { model: 'gpt-5', effort: 'high', collaborationMode: 'plan' });
  const planTurn = f.calls.filter(c => c.method === 'turn/start').at(-1).params;
  assert.equal(planTurn.collaborationMode.mode, 'plan');
  assert.equal(planTurn.collaborationMode.settings.developer_instructions, '# Plan Mode');
  assert.equal((await f.control.activity(a)).collaborationMode, 'plan');

  // Replaying an identical wireId request deduplicates; header is preserved; skip sends empty answers.
  const qParams = {
    threadId: a,
    turnId: 'turn-one',
    itemId: 'q1',
    questions: [{ id: 'domain', header: '下载域名', question: '使用哪个域名？', options: [{ label: 'R2', description: '免费' }] }],
  };
  f.events.request(701, 'item/tool/requestUserInput', qParams);
  f.events.request(701, 'item/tool/requestUserInput', qParams);
  let reqs;
  await eventually(async () => { reqs = (await f.control.activity(a)).requests; return reqs.length > 0; });
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].questions[0].header, '下载域名');
  await f.control.respond(a, { id: reqs[0].id, skip: true });
  assert.deepEqual(f.responses.at(-1), { id: 701, result: { answers: {} } });

  const mcp = await f.control.mcpStatus();
  assert.deepEqual(mcp.servers, [{ name: 'github', authStatus: 'connected', toolCount: 2, resourceCount: 1 }]);
  const status = await f.control.threadStatus(a);
  assert.equal(status.collaborationMode, 'plan');
  assert.deepEqual(status.rateLimits, { tier: 'plus' });

  // Finish active turn before compact/default turn/archive.
  f.thread.status = { type: 'idle' };
  f.turns.set(a, { id: 'turn-one', status: 'completed', error: null });
  await f.control.compact(a);
  assert.equal(f.calls.some(c => c.method === 'thread/compact/start'), true);

  await f.control.message(a, 'implement it', undefined, { collaborationMode: 'default' });
  const execTurn = f.calls.filter(c => c.method === 'turn/start').at(-1).params;
  assert.equal(execTurn.collaborationMode.mode, 'default');
  assert.equal((await f.control.activity(a)).collaborationMode, 'default');

  f.thread.status = { type: 'idle' };
  f.turns.set(a, { id: 'turn-one', status: 'completed', error: null });
  await f.control.archive(a);
  assert.equal(f.calls.some(c => c.method === 'thread/archive'), true);
});

test('empty-diff live fileChange notifications never overwrite persisted diffs from thread/items/list', async t => {
  const f = await fixture(t);
  await f.control.message(a, 'edit file');
  const persisted = { id: 'fc-1', type: 'fileChange', status: 'completed', changes: [{ path: `${f.root}/a.ts`, kind: 'update', diff: '@@ -1 +1 @@\n-old\n+new' }] };
  const stripped = { id: 'fc-1', type: 'fileChange', status: 'completed', changes: [{ path: `${f.root}/a.ts`, kind: 'update', diff: '' }] };
  f.items.set(a, [{ turnId: 'turn-one', item: persisted }]);
  f.events.notification('item/completed', { threadId: a, turnId: 'turn-one', item: stripped });
  const activity = await f.control.activity(a);
  const row = activity.messages.find(m => m.id === 'turn-one:fc-1');
  assert.equal(row?.changes?.[0].diff, '@@ -1 +1 @@\n-old\n+new');
  assert.equal(row?.changes?.[0].additions, 1);
});

test('live requestUserInput appears as an expandable timeline row and merges answered rollout rows before final_answer', async t => {
  const f = await fixture(t);
  await f.control.message(a, '在问一次');
  const t1 = 1796786007518;
  f.items.set(a, [
    { turnId: 'turn-one', item: { id: 'c1', type: 'agentMessage', phase: 'commentary', text: '我再用交互面板发一次刚才的问题。', startedAtMs: t1 + 5000, completedAtMs: t1 + 5100 } },
    { turnId: 'turn-one', item: { id: 'u1', type: 'userMessage', content: [{ type: 'text', text: '在问一次' }], startedAtMs: t1, completedAtMs: t1 } },
  ]);
  f.events.request(0, 'item/tool/requestUserInput', {
    threadId: a,
    turnId: 'turn-one',
    itemId: 'call_qa_1',
    questions: [{ id: 'preferred_skill', header: '技能偏好', question: '你最想选哪一项？', options: [{ label: '外语会话 (Recommended)', description: '聊天' }] }],
  });

  let activity;
  await eventually(async () => { activity = await f.control.activity(a); return activity.requests.length === 1; });
  const pendingRow = activity.messages.find(m => m.kind === 'userInput');
  assert.equal(pendingRow?.id, 'turn-one:userInput:call_qa_1');
  assert.equal(pendingRow?.status, 'inProgress');
  assert.equal(pendingRow?.qa?.[0].question, '你最想选哪一项？');

  await f.control.respond(a, { id: activity.requests[0].id, answers: { preferred_skill: '外语会话 (Recommended)' } });
  // Simulate final answer arriving after user answered (thread/items/list returns desc order).
  f.items.set(a, [
    { turnId: 'turn-one', item: { id: 'f1', type: 'agentMessage', phase: 'final_answer', text: '收到了。', startedAtMs: Date.now() + 5000, completedAtMs: Date.now() + 5100 } },
    ...f.items.get(a),
  ]);
  f.turns.set(a, { id: 'turn-one', status: 'completed', error: null });
  f.thread.status = { type: 'idle' };

  const after = await f.control.activity(a);
  const doneIdx = after.messages.findIndex(m => m.id === 'turn-one:userInput:call_qa_1');
  const finalIdx = after.messages.findIndex(m => m.id === 'turn-one:f1');
  assert.ok(doneIdx > 0 && doneIdx < finalIdx, 'Q&A row must stay before final_answer');
  assert.equal(after.messages[doneIdx].status, 'completed');
  assert.equal(after.messages[doneIdx].qa?.[0].answer, '外语会话 (Recommended)');

  // Persisted rollout Q&A overrides an answer-less live resolved row without duplication.
  const withoutAnswer = after.messages.map(m => (m.kind === 'userInput' ? { ...m, qa: [{ id: 'preferred_skill', question: '你最想选哪一项？' }] } : m));
  const merged = mergeUserInputRows(withoutAnswer, [{
    id: 'turn-one:userInput:call_qa_1',
    role: '提问',
    kind: 'userInput',
    status: 'completed',
    text: '你最想选哪一项？',
    qa: [{ id: 'preferred_skill', question: '你最想选哪一项？', answer: '外语会话 (Recommended)' }],
    callId: 'call_qa_1',
    turnId: 'turn-one',
    startedAt: t1 + 5500,
    completedAt: t1 + 10000,
  }]);
  assert.equal(merged.filter(m => m.kind === 'userInput').length, 1);
  assert.equal(merged.find(m => m.kind === 'userInput')?.qa?.[0].answer, '外语会话 (Recommended)');
});
