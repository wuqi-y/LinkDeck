import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, StrictMode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { CodexPage } from '../frontend/codex/CodexPage.tsx';
import { CodexSidebar } from '../frontend/codex/CodexSidebar.tsx';
import { CODEX_PROJECTLESS } from '../shared/codex.ts';
import { CodexSession } from '../frontend/codex/CodexSession.tsx';
import { CodexConversation } from '../frontend/codex/CodexConversation.tsx';
import { WorkspaceContext } from '../frontend/state/context.tsx';
import { createWorkspace } from '../frontend/state/workspace.ts';
import { environment, Socket } from './helpers/transport.mjs';
import { reactDom } from './helpers/react-dom.mjs';
import { ErrorNotice } from '../frontend/components/ErrorNotice.tsx';
import { contextUsage } from '../frontend/codex/CodexComposer.tsx';
import { CodexAsyncQuestions } from '../client/codex/async-questions.ts';

const idle = { messages: [{ id: 'row', role: 'Codex', text: '<script>escaped</script>' }], cursor: null, runStatus: 'idle', turnId: null, requests: [], notice: '' };
const chat = { id: 'chat', kind: 'chat', title: 'Chat', project: 'Project', writable: true, operations: ['activity', 'message', 'steer', 'stop', 'respond'] };

async function fixture(t, { item = chat, handler = async () => ({}), draft = 'hello', activity = idle, queue = [], models = null } = {}) {
  const dom = await reactDom(t);
  const calls = [];
  const workspace = createWorkspace({ request: () => {}, socket: () => {} });
  const selection = { deviceId: 'mac', provider: 'codex', sessionId: item.id };
  workspace.store.setState({ attached: true, selection });
  workspace.call = async (op, args = {}) => {
    calls.push({ op, args });
    if (op === 'activity') return activity;
    if (op === 'queue') return queue;
    if (op === 'models') return models || { defaultModel: 'gpt-5', models: [] };
    return handler(op, args);
  };
  let location;
  function Location() {
    location = useLocation();
    return null;
  }
  const node = (attached = true, entry = item) =>
    createElement(
      StrictMode,
      null,
      createElement(
        WorkspaceContext.Provider,
        { value: workspace },
        createElement(
          MemoryRouter,
          { initialEntries: [{ pathname: '/codex/mac/' + item.id, state: { draft } }] },
          createElement(Location),
          createElement(CodexSession, { item: entry, attached, deviceId: 'mac', sessionId: item.id }),
        ),
      ),
    );
  await dom.render(node());
  const submit = () => dom.act(async () => dom.document.querySelector('.codex-composer').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
  return { dom, calls, workspace, submit, render: attached => dom.render(node(attached)), location: () => location };
}

test('answer menus branch at the selected turn and show memory and hook details', async t => {
  const f = await fixture(t, {
    item: { ...chat, operations: [...chat.operations, 'fork'] },
    activity: { ...idle, messages: [
      { id: 'hook', turnId: 'selected', role: '钩子', kind: 'tool', text: '', hookRun: { id: 'h', eventName: 'Stop', status: 'completed', durationMs: 12 } },
      { id: 'answer', turnId: 'selected', role: 'Codex', kind: 'assistant', text: '已完成', completedAt: 1700000000000,
        memoryCitation: { entries: [{ path: 'MEMORY.md', lineStart: 2, lineEnd: 4, note: '引用说明' }], threadIds: [] } },
    ] },
    handler: async op => { assert.equal(op, 'fork'); return { sessionId: 'branched' }; },
  });
  const openMenu = () => f.dom.act(async () => f.dom.document.querySelector('[aria-label="更多消息操作"]').click());
  await openMenu();
  await f.dom.act(async () => [...f.dom.document.querySelectorAll('.cx-message-menu button')].find(button => button.textContent.includes('记忆引用')).click());
  assert.match(f.dom.document.querySelector('[role="dialog"]').textContent, /MEMORY\.md.*2–4.*引用说明/);
  await f.dom.act(async () => f.dom.document.querySelector('[role="dialog"] [aria-label="关闭"]').click());
  await openMenu();
  await f.dom.act(async () => [...f.dom.document.querySelectorAll('.cx-message-menu button')].find(button => button.textContent.includes('钩子统计信息')).click());
  assert.match(f.dom.document.querySelector('[role="dialog"]').textContent, /Stop.*已完成.*12 ms/);
  await f.dom.act(async () => f.dom.document.querySelector('[role="dialog"] [aria-label="关闭"]').click());
  await openMenu();
  await f.dom.act(async () => [...f.dom.document.querySelectorAll('.cx-message-menu button')].find(button => button.textContent.includes('分支到新聊天')).click());
  assert.deepEqual(f.calls.find(call => call.op === 'fork').args, { lastTurnId: 'selected' });
  assert.equal(f.location().pathname, '/codex/mac/branched');
});

test('Codex failed sends preserve the draft, late replies after a selection change do not clear it', async t => {
  const f = await fixture(t, { handler: async () => { throw new Error('not sent'); } });
  assert.equal(f.dom.document.querySelector('script'), null);
  await f.submit();
  assert.equal(f.dom.document.querySelector('textarea').value, 'hello');
  assert.match(f.dom.document.body.textContent, /not sent/);
  await f.render(false);
  assert.equal(f.dom.document.querySelector('textarea').value, 'hello');
  let complete;
  f.workspace.call = op => (op === 'activity' ? Promise.resolve(idle) : new Promise(resolve => { complete = resolve; }));
  await f.render(true);
  await f.submit();
  await f.dom.act(async () => {
    f.workspace.store.setState({ selection: { deviceId: 'mac', provider: 'codex', sessionId: 'other' } });
    complete({ accepted: true });
  });
  assert.equal(f.dom.document.querySelector('textarea').value, 'hello');
});

test('Codex duplicate clicks send once and only acknowledged delivery clears the draft', async t => {
  let complete;
  const f = await fixture(t, { handler: () => new Promise(resolve => { complete = resolve; }) });
  await f.submit();
  await f.submit();
  assert.equal(f.calls.filter(c => c.op === 'message').length, 1);
  await f.dom.act(async () => complete({ accepted: true }));
  assert.equal(f.dom.document.querySelector('textarea').value, '');
});

test('Codex renders a real thumbnail for a desktop image and hides its duplicate Windows file chip', async t => {
  const name = 'codex-clipboard-12345678-1234-4234-8234-123456789abc.png';
  const path = 'codex-image:' + 'a'.repeat(64) + '/' + name;
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r1sAAAAASUVORK5CYII=';
  const f = await fixture(t, {
    activity: { ...idle, messages: [{ id: 'desktop-image', role: '你', kind: 'user', images: [{ path }],
      text: `# Files mentioned by the user:\n\n## ${name}: C:/Users/test/Temp/${name}\nImage attachment: true\n\n## My request:\n看截图` }] },
    handler: async op => {
      assert.equal(op, 'file');
      return { path, view: 'preview', size: Buffer.from(data, 'base64').length, version: 'b'.repeat(64), offset: 0, mime: 'image/png', data };
    },
  });
  const image = f.dom.document.querySelector('.cx-user-image img');
  assert.match(image?.getAttribute('src') ?? '', /^blob:/);
  assert.equal(f.dom.document.querySelectorAll('.cx-user-attachments li').length, 1);
  assert.equal(f.dom.document.querySelector('.cx-user-bubble').textContent, '看截图');
  assert.ok(f.calls.some(c => c.op === 'file' && c.args.path === path && c.args.view === 'preview'));
});

test('Codex shows a sent Web upload as a thumbnail and opens it in the file viewer', async t => {
  const dom = await reactDom(t);
  const path = '/client/uploads/12345678-1234-4234-8234-123456789abc/截图.png';
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r1sAAAAASUVORK5CYII=';
  const requests = [];
  const workspace = createWorkspace(environment(new Socket()));
  const saved = { ...chat, writable: false, operations: ['history', 'file'] };
  const message = { offset: 1, role: '你', images: [{ path }],
    text: '# Files mentioned by the user:\n\n## notes.txt: /client/uploads/notes.txt\n\n## My request:\n' };
  workspace.store.setState({
    authenticated: true,
    devices: [{ id: 'mac', name: 'Mac', agents: [{ id: 'codex', name: 'Codex', detail: '', items: [saved] }] }],
  });
  workspace.call = async (op, args) => {
    if (op === 'history') return { version: '1', before: null, end: 2, messages: [message] };
    requests.push([op, args]);
    return { path, view: 'preview', size: Buffer.from(data, 'base64').length, version: 'b'.repeat(64), offset: 0, mime: 'image/png', data };
  };
  await dom.render(createElement(WorkspaceContext.Provider, { value: workspace },
    createElement(MemoryRouter, { initialEntries: ['/codex/mac/chat'] },
      createElement(Routes, null, createElement(Route, { path: '/codex/:deviceId/:sessionId', element: createElement(CodexConversation) })))));
  const dialog = dom.document.querySelector('.file-viewer');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  await dom.act(async () => workspace.store.setState({ attached: true }));

  const thumb = dom.document.querySelector('.cx-user-image img');
  assert.match(thumb?.getAttribute('src') ?? '', /^blob:/);
  assert.equal(thumb.alt, '截图.png');
  assert.equal(dom.document.querySelector('.cx-user-att:not(.cx-user-image)').textContent, 'notes.txt');
  const request = ['file', { path, view: 'preview', offset: 0 }];
  assert.deepEqual(requests, [request]);

  await dom.click('.cx-user-image');
  assert.equal(dialog.open, true);
  assert.match(dialog.querySelector('.file-preview-media')?.getAttribute('src') ?? '', /^blob:/);
  assert.deepEqual(requests, [request, request]);
});

test('active Codex uses steering when queue unsupported and stop never masquerades as completed', async t => {
  const f = await fixture(t, { activity: { ...idle, runStatus: 'active', turnId: 'turn-one' } });
  await f.submit();
  assert.deepEqual(f.calls.find(c => c.op === 'steer').args, { text: 'hello', expectedTurnId: 'turn-one' });
  const stop = [...f.dom.document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '停止执行');
  await f.dom.act(async () => stop.click());
  assert.deepEqual(f.calls.find(c => c.op === 'stop').args, { expectedTurnId: 'turn-one' });
  assert.match(f.dom.document.body.textContent, /正在执行/);
});

test('partial creation navigates to the created thread with its unsent draft and diagnostic', async t => {
  const f = await fixture(t, { item: { ...chat, id: 'project', kind: 'project', operations: ['create'] }, handler: async () => ({ sessionId: 'new-chat', sent: false, error: 'turn rejected' }) });
  await f.submit();
  assert.equal(f.location().pathname, '/codex/mac/new-chat');
  assert.equal(f.location().state.draft, 'hello');
  assert.match(f.location().state.error, /会话已创建.*turn rejected/);
});

test('approval controls submit only an explicit decision under the selected request ID', async t => {
  const request = { id: 'approval', kind: 'approval', title: '审批', details: '<script>command</script>', decisions: ['accept', 'decline'], questions: [] };
  const f = await fixture(t, { activity: { ...idle, requests: [request] } });
  assert.equal(f.calls.some(c => c.op === 'respond'), false);
  assert.equal(f.dom.document.querySelector('script'), null);
  const decline = [...f.dom.document.querySelectorAll('button')].find(b => b.textContent === '拒绝');
  await f.dom.act(async () => decline.click());
  assert.deepEqual(f.calls.find(c => c.op === 'respond').args, { id: 'approval', decision: 'decline' });
});

test('native async questions open a usable panel while Codex is still running', async t => {
  const questions = new CodexAsyncQuestions('turn-one');
  questions.observe({ id: 'question', type: 'agentMessage', delivery: 'async', text: '能否配置域名？',
    questions: [{ title: '能否配置域名？', options: ['可以配置，稍后提供域名', '需要先做本地验证'] }] });
  const requests = questions.requests;
  const f = await fixture(t, { activity: { ...idle, runStatus: 'active', turnId: 'turn-one', requests }, draft: '保留草稿' });
  assert.equal(f.dom.document.querySelector('.cx-question-panel .cx-q-title').textContent, '能否配置域名？');
  assert.equal(f.dom.document.querySelectorAll('.cx-q-option').length, 2);
  assert.equal(f.dom.document.querySelector('.cx-q-option').disabled, false);
  assert.equal(f.calls.some(call => call.op === 'respond'), false, 'opening the panel must not submit a default answer');
  await f.dom.act(async () => f.dom.document.querySelectorAll('.cx-q-option')[1].click());
  assert.deepEqual(f.calls.find(call => call.op === 'respond').args, {
    id: requests[0].id, answers: { [requests[0].questions[0].id]: '需要先做本地验证' },
  });
  assert.equal(f.dom.document.querySelector('.codex-composer textarea').value, '保留草稿');
});

test('saved conversations only take over or fork after explicit clicks and retain drafts on failure', async t => {
  const f = await fixture(t, { item: { ...chat, writable: false, operations: ['history', 'takeover', 'fork'] }, handler: async () => { throw new Error('另一端占用'); } });
  assert.equal(f.calls.length, 0);
  const button = text => [...f.dom.document.querySelectorAll('button')].find(b => b.textContent === text);
  await f.dom.act(async () => button('继续会话').click());
  assert.deepEqual(f.calls.find(c => c.op === 'takeover').args, {});
  assert.equal(f.dom.document.querySelector('textarea').value, 'hello');
  assert.match(f.dom.document.body.textContent, /另一端占用/);
  f.workspace.call = async op => {
    assert.equal(op, 'fork');
    return { sessionId: 'forked' };
  };
  await f.dom.act(async () => button('分叉继续').click());
  assert.equal(f.location().pathname, '/codex/mac/forked');
  assert.equal(f.location().state.draft, 'hello');
});

test('returning a conversation via header menu releases the host before releasing the webpage lease', async t => {
  const dom = await reactDom(t);
  const events = [];
  const socket = new Socket();
  const workspace = createWorkspace(environment(socket));
  const releaseChat = { ...chat, operations: [...chat.operations, 'release'] };
  workspace.store.setState({
    authenticated: true,
    devices: [{ id: 'mac', name: 'Mac', agents: [{ id: 'codex', name: 'Codex', detail: '', items: [releaseChat] }] }],
  });
  workspace.call = async op => {
    if (op === 'activity') return idle;
    events.push(op);
    return { released: true };
  };
  workspace.release = () => events.push('web-release');
  await dom.render(
    createElement(
      WorkspaceContext.Provider,
      { value: workspace },
      createElement(
        MemoryRouter,
        { initialEntries: ['/codex/mac/chat'] },
        createElement(Routes, null, createElement(Route, { path: '/codex/:deviceId/:sessionId', element: createElement(CodexConversation) })),
      ),
    ),
  );
  await dom.act(async () => {
    workspace.store.setState({ attached: true });
  });
  await dom.click('[aria-label="更多会话操作"]');
  const button = [...dom.document.querySelectorAll('button')].find(b => b.textContent?.includes('断开网页会话'));
  await dom.act(async () => button.click());
  assert.deepEqual(events, ['release', 'web-release']);
});

test('Enter submits once while Shift+Enter and IME confirmation preserve the draft', async t => {
  const f = await fixture(t);
  const input = f.dom.document.querySelector('textarea');
  const form = input.closest('form');
  Object.defineProperty(input, 'form', { value: form });
  form.requestSubmit = () => form.dispatchEvent(new f.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  const key = fields =>
    f.dom.act(async () => {
      const event = new f.dom.window.Event('keydown', { bubbles: true, cancelable: true });
      Object.assign(event, { key: 'Enter', keyCode: 13, ...fields });
      input.dispatchEvent(event);
    });
  await key({ shiftKey: true });
  await key({ isComposing: true });
  await key({ keyCode: 229 });
  assert.equal(f.calls.filter(c => c.op === 'message').length, 0);
  assert.equal(input.value, 'hello');
  await key({});
  assert.equal(f.calls.filter(c => c.op === 'message').length, 1);
  assert.equal(input.value, '');
});

test('form submission cannot bypass missing activity state and long errors retain expandable diagnostics', async t => {
  const f = await fixture(t, { activity: { ...idle, runStatus: '', notice: '403 Forbidden: ' + 'diagnostic '.repeat(80) } });
  await f.submit();
  assert.equal(f.calls.filter(c => c.op === 'message').length, 0);
  assert.equal(f.dom.document.querySelector('.send-button').disabled, true);
  const details = f.dom.document.querySelector('.error-notice details');
  assert.equal(details.hasAttribute('open'), false);
  assert.match(details.textContent, /403 Forbidden/);
  assert.match(f.dom.document.querySelector('[role=alert]').textContent, /模型服务拒绝/);
});

test('official-client restrictions explain the limitation even when the provider error is short', async t => {
  const dom = await reactDom(t);
  const message = '403 Forbidden: This account only allows Codex official clients';
  await dom.render(createElement(ErrorNotice, { message }));
  assert.match(dom.document.querySelector('[role=alert]').textContent, /仅允许.*官方客户端/);
  assert.match(dom.document.querySelector('details').textContent, /This account only allows/);
  assert.doesNotMatch(dom.document.querySelector('[role=alert]').textContent, /检查本机.*配置/);
});

test('Codex sidebar shows only Codex projects and excludes Antigravity', async t => {
  const dom = await reactDom(t);
  const socket = new Socket();
  const workspace = createWorkspace(environment(socket));
  await dom.render(
    createElement(
      WorkspaceContext.Provider,
      { value: workspace },
      createElement(MemoryRouter, { initialEntries: ['/codex'] }, createElement(CodexPage)),
    ),
  );
  await dom.act(async () => {
    socket.onopen();
    socket.receive({
      type: 'catalog',
      devices: [{
        id: 'mac',
        name: 'Mac',
        agents: [
          { id: 'codex', name: 'Codex', detail: '', items: [{ id: 'c1', kind: 'chat', project: 'CodexRepo', title: 'Codex Thread', writable: false, operations: ['history'] }] },
          { id: 'agy', name: 'Antigravity', detail: '', items: [{ id: 'a1', kind: 'chat', project: 'AgySecretProject', title: 'Agy Thread', writable: false, operations: ['history'] }] },
        ],
      }],
    });
  });
  const sidebarText = dom.document.querySelector('#codex-directory').textContent;
  assert.match(sidebarText, /CodexRepo/);
  assert.match(sidebarText, /Codex Thread/);
  assert.doesNotMatch(sidebarText, /AgySecretProject/);
  assert.doesNotMatch(sidebarText, /Agy Thread/);
});

test('Codex UI folds finished reasoning, renders inline diff cards, model/effort picker, queue steer/delete, and context ring', async t => {
  const queueChat = { ...chat, operations: ['activity', 'message', 'steer', 'stop', 'respond', 'models', 'queue', 'dequeue'] };
  const f = await fixture(t, {
    item: queueChat,
    activity: {
      messages: [
        { id: 'r1', role: '思考', kind: 'reasoning', status: 'completed', text: 'Analyze layout tokens' },
        { id: 'd1', role: '文件修改', kind: 'fileChange', text: 'src/app.ts\n+const x = 1;', changes: [{ path: 'src/app.ts', kind: 'update', diff: '+const x = 1;', additions: 1, deletions: 0 }] },
      ],
      cursor: null,
      runStatus: 'active',
      turnId: 'turn-1',
      requests: [],
      notice: '',
      model: 'gpt-5',
      reasoningEffort: 'high',
      tokenUsage: { used: 32000, limit: 128000, total: 32000 },
    },
    queue: [{ id: 'q-1', text: 'Next check tests' }],
    models: {
      defaultModel: 'gpt-5',
      models: [
        {
          id: 'gpt-5',
          model: 'gpt-5',
          displayName: '6 Astra',
          description: '',
          isDefault: true,
          defaultReasoningEffort: 'high',
          supportedReasoningEfforts: [
            { reasoningEffort: 'low', description: '' },
            { reasoningEffort: 'high', description: '' },
            { reasoningEffort: 'xhigh', description: '' },
          ],
        },
        {
          id: 'gpt-5-2',
          model: 'gpt-5-2',
          displayName: '6.2 Astra',
          description: '',
          isDefault: false,
          defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }],
        },
      ],
    },
  });

  // As in the Codex App, a finished thought folds behind "已完成思考" and file edits are collapsed rows
  const trigger = label => [...f.dom.document.querySelectorAll('.cx-disc-trigger')].find(b => b.textContent.includes(label));
  assert.equal(trigger('已完成思考').getAttribute('aria-expanded'), 'false');
  assert.doesNotMatch(f.dom.document.body.textContent, /Analyze layout tokens/);
  await f.dom.act(async () => trigger('已完成思考').click());
  assert.match(f.dom.document.querySelector('.cx-thought-body').textContent, /Analyze layout tokens/);
  assert.equal(trigger('已编辑的文件').getAttribute('aria-expanded'), 'false');
  assert.match(trigger('已编辑的文件').textContent, /app\.ts\s*\+1/);
  await f.dom.act(async () => trigger('已编辑的文件').click());
  assert.match(f.dom.document.querySelector('.cx-diff-path').textContent, /src\/app\.ts/);
  // The context card under the ring reads like the App's: label, percentage and whole-k tokens.
  const context = f.dom.document.querySelector('.cx-context');
  assert.equal(context.getAttribute('aria-label'), '背景信息用量：25%');
  const tip = f.dom.document.getElementById(context.getAttribute('aria-describedby'));
  assert.deepEqual([...tip.children].map(node => node.textContent), ['背景信息窗口：', '25% 已用（剩余 75%）', '已用 32k 标记，共 128k']);

  // Queue panel: steer and delete
  assert.match(f.dom.document.querySelector('.cx-queue-tray').textContent, /Next check tests/);
  await f.dom.click('.cx-queue-steer');
  assert.deepEqual(f.calls.find(c => c.op === 'dequeue').args, { messageId: 'q-1', action: 'steer' });
  await f.dom.click('.cx-queue-delete');
  assert.equal(f.calls.filter(c => c.op === 'dequeue').at(-1).args.action, 'delete');

  // Sending while active with queue support enqueues instead of steering
  await f.submit();
  assert.deepEqual(f.calls.find(c => c.op === 'message').args, { text: 'hello', delivery: 'queue' });

  // Model & effort picker
  await f.dom.click('.cx-model-trigger');
  assert.match(f.dom.document.querySelector('.cx-effort-popover').textContent, /高/);
  await f.dom.click('.cx-effort-switch');
  const opt = [...f.dom.document.querySelectorAll('.cx-model-option')].find(el => el.textContent?.includes('6.2 Astra'));
  await f.dom.act(async () => opt.click());
  assert.match(f.dom.document.querySelector('.cx-model-trigger').textContent, /6\.2 Astra/);
});

test('Codex welcome and sidebar sort projects by latest chat, keeping running chats first within a project', async t => {
  const dom = await reactDom(t);
  const socket = new Socket();
  const workspace = createWorkspace(environment(socket));
  await dom.render(
    createElement(
      WorkspaceContext.Provider,
      { value: workspace },
      createElement(MemoryRouter, { initialEntries: ['/codex'] },
        createElement(Routes, null, createElement(Route, { path: '/codex/*', element: createElement(CodexPage) })),
      ),
    ),
  );
  const now = Date.now();
  await dom.act(async () => {
    socket.onopen();
    socket.receive({
      type: 'catalog',
      devices: [{
        id: 'mac',
        name: 'Mac',
        agents: [{
          id: 'codex',
          name: 'Codex',
          detail: '',
          items: [
            { id: 'empty-proj', kind: 'project', project: 'EmptyProj', projectId: 'p-empty', title: 'New', writable: true, operations: ['create'] },
            { id: 'standalone', kind: 'chat', project: CODEX_PROJECTLESS.name, projectId: CODEX_PROJECTLESS.id, title: 'Standalone', writable: false, operations: ['history'] },
            { id: 'old-proj', kind: 'project', project: 'OldProj', projectId: 'p-old', title: 'New', writable: true, operations: ['create'] },
            { id: 'old-chat', kind: 'chat', project: 'OldProj', projectId: 'p-old', title: 'Old Idle', writable: false, operations: ['history'], updatedAt: now - 120_000 },
            { id: 'recent-proj', kind: 'project', project: 'RecentProj', projectId: 'p-recent', title: 'New', writable: true, operations: ['create'] },
            { id: 'recent-chat', kind: 'chat', project: 'RecentProj', projectId: 'p-recent', title: 'Newest Idle', writable: false, operations: ['history'], updatedAt: now - 2_000 },
            { id: 'run-proj', kind: 'project', project: 'RunningProj', projectId: 'p-run', title: 'New', writable: true, operations: ['create'] },
            { id: 'run-idle-new', kind: 'chat', project: 'RunningProj', projectId: 'p-run', title: 'Idle Newer', writable: true, operations: ['activity'], updatedAt: now - 5_000 },
            { id: 'run-active-old', kind: 'chat', project: 'RunningProj', projectId: 'p-run', title: 'Active Older', writable: true, runStatus: 'active', operations: ['activity'], updatedAt: now - 300_000 },
          ],
        }],
      }],
    });
  });

  const welcomeProjects = [...dom.document.querySelectorAll('.cx-welcome-card > span')].map(el => el.textContent);
  assert.deepEqual(welcomeProjects, ['RecentProj', 'RunningProj', 'OldProj', 'EmptyProj']);
  const projectNames = [...dom.document.querySelectorAll('.cx-project-toggle > span')].map(el => el.textContent);
  assert.deepEqual(projectNames, welcomeProjects);
  const recent = dom.document.querySelector('.cx-recent-group');
  assert.equal(recent.querySelector('h2').textContent, '最近');
  assert.equal(recent.querySelector('a').getAttribute('href'), '/codex/mac/standalone');
  const runChats = dom.document.querySelector('.cx-project-toggle[title="RunningProj"]').closest('.cx-project-group').querySelectorAll('.cx-thread-title');
  assert.deepEqual([...runChats].map(el => el.textContent), ['Active Older', 'Idle Newer']);
});

test('mobile sidebar opens both clipped and fitting titles directly without tooltip preview', async t => {
  const dom = await reactDom(t, 390);
  const workspace = createWorkspace(environment(new Socket()));
  const longTitle = '检查当前项目的浏览器兼容性'.repeat(5);
  workspace.store.setState({ devices: [{ id: 'mac', name: 'Mac', agents: [{ id: 'codex',
    items: [{ ...chat, title: longTitle }, { ...chat, id: 'short' }] }] }] });
  let navigations = 0;
  await dom.render(createElement(WorkspaceContext.Provider, { value: workspace },
    createElement(MemoryRouter, { initialEntries: ['/codex'] },
      createElement(CodexSidebar, { onNavigate: () => navigations++ }))));
  const [long, short] = dom.document.querySelectorAll('.cx-thread-title');
  // Linkedom has no layout engine, so supply the measured text and available widths.
  for (const [label, width] of [[long, 500], [short, 120]]) {
    Object.defineProperties(label, { scrollWidth: { value: width }, clientWidth: { value: 120 } });
  }
  const tap = label => dom.act(async () => {
    const click = new dom.window.Event('click', { bubbles: true, cancelable: true });
    click.button = 0;
    label.dispatchEvent(click);
  });
  await tap(long);
  assert.equal(dom.document.querySelector('[role="tooltip"]'), null);
  assert.equal(navigations, 1);
  assert.equal(long.parentElement.getAttribute('aria-current'), 'page');
  await tap(short);
  assert.equal(navigations, 2);
  assert.equal(short.parentElement.getAttribute('aria-current'), 'page');
});

test('Codex sidebar shows spinner without timestamp for running states and read-only conversation shows live thinking status', async t => {
  const dom = await reactDom(t);
  const socket = new Socket();
  socket.handler = async op => (op === 'history' ? { messages: [{ offset: 0, role: '你', text: 'Hi' }], before: null, version: 'v1', end: 10 } : {});
  const workspace = createWorkspace(environment(socket));
  const now = Date.now();
  await dom.render(
    createElement(
      WorkspaceContext.Provider,
      { value: workspace },
      createElement(
        MemoryRouter,
        { initialEntries: ['/codex/mac/c-active'] },
        createElement(Routes, null, createElement(Route, { path: '/codex/*', element: createElement(CodexPage) })),
      ),
    ),
  );
  await dom.act(async () => {
    socket.onopen();
    socket.receive({
      type: 'catalog',
      devices: [{
        id: 'mac',
        name: 'Mac',
        agents: [{
          id: 'codex',
          name: 'Codex',
          detail: '',
          items: [
            { id: 'c-active', kind: 'chat', project: 'Proj', projectId: 'p1', title: 'Active Chat', writable: false, runStatus: 'active', operations: ['history'], updatedAt: now - 10_000 },
            { id: 'c-approve', kind: 'chat', project: 'Proj', projectId: 'p1', title: 'Approval Chat', writable: true, runStatus: 'waitingOnApproval', operations: ['activity'], updatedAt: now - 20_000 },
            { id: 'c-input', kind: 'chat', project: 'Proj', projectId: 'p1', title: 'Input Chat', writable: true, runStatus: 'waitingOnUserInput', operations: ['activity'], updatedAt: now - 30_000 },
            { id: 'c-idle', kind: 'chat', project: 'Proj', projectId: 'p1', title: 'Idle Chat', writable: false, operations: ['history'], updatedAt: now - 40_000 },
          ],
        }],
      }],
    });
  });
  await dom.act(async () => {
    socket.receive({ type: 'attached', deviceId: 'mac', provider: 'codex', sessionId: 'c-active' });
  });

  const rowFor = title => [...dom.document.querySelectorAll('.cx-thread-link')].find(el => el.querySelector('.cx-thread-title')?.textContent === title);
  assert.equal(rowFor('Active Chat').querySelector('.cx-thread-spinner')?.getAttribute('aria-label'), '正在执行');
  assert.equal(rowFor('Active Chat').querySelector('.cx-thread-time'), null);
  assert.equal(rowFor('Approval Chat').querySelector('.cx-thread-spinner')?.getAttribute('aria-label'), '等待审批');
  assert.equal(rowFor('Approval Chat').querySelector('.cx-thread-time'), null);
  assert.equal(rowFor('Input Chat').querySelector('.cx-thread-spinner')?.getAttribute('aria-label'), '等待回答');
  assert.equal(rowFor('Input Chat').querySelector('.cx-thread-time'), null);
  assert.equal(rowFor('Idle Chat').querySelector('.cx-thread-spinner'), null);
  assert.ok(rowFor('Idle Chat').querySelector('.cx-thread-time'));

  // Read-only active conversation renders .cx-live-status; once idle, it disappears.
  assert.ok(dom.document.querySelector('.cx-live-status'));
  await dom.act(async () => {
    socket.receive({
      type: 'catalog',
      devices: [{
        id: 'mac',
        name: 'Mac',
        agents: [{
          id: 'codex',
          name: 'Codex',
          detail: '',
          items: [
            { id: 'c-active', kind: 'chat', project: 'Proj', projectId: 'p1', title: 'Active Chat', writable: false, operations: ['history'], updatedAt: now - 10_000 },
          ],
        }],
      }],
    });
  });
  assert.equal(dom.document.querySelector('.cx-live-status'), null);
});

test('CodexQuestionPanel supports multi-step option selection, skip, PlanImplementPanel, and slash commands', async t => {
  const multiReq = {
    id: 'req-multi',
    kind: 'input',
    title: 'Codex 需要你的回答',
    details: '',
    decisions: [],
    questions: [
      { id: 'q1', header: '方式', question: '选哪种打包方式？', options: [{ label: '本地打包（推荐）', description: '更快' }, { label: 'CI 打包', description: '远程' }], secret: false },
      { id: 'q2', header: '域名', question: '使用哪个域名？', options: [{ label: 'updates.example.org', description: 'R2 绑定' }], secret: false },
    ],
  };
  const f = await fixture(t, {
    item: { ...chat, operations: ['activity', 'message', 'steer', 'stop', 'respond', 'compact', 'mcp', 'status', 'fork', 'archive'] },
    draft: '',
    activity: {
      ...idle,
      collaborationMode: 'plan',
      messages: [
        { id: 't1:u', turnId: 't1', role: '你', kind: 'user', text: '规划自动更新' },
        { id: 't1:plan', turnId: 't1', role: '计划', kind: 'plan', text: '# 自动更新方案\n使用 R2 存储。' },
        { id: 't1:f', turnId: 't1', role: 'Codex', kind: 'assistant', phase: 'final_answer', text: '请确认方案' },
      ],
      requests: [multiReq],
    },
    handler: async op => {
      if (op === 'mcp') return { servers: [{ name: 'github', authStatus: 'connected', toolCount: 3, resourceCount: 0 }] };
      if (op === 'status') return { threadId: 'chat', model: 'gpt-5', reasoningEffort: 'high', collaborationMode: 'plan' };
      return { accepted: true };
    },
  });

  // Stepper starts at 1 of 2; clicking option 1 advances to 2 of 2; clicking option on 2 submits both.
  assert.match(f.dom.document.querySelector('.cx-q-count').textContent, /1 of 2/);
  await f.dom.click('.cx-q-option');
  assert.match(f.dom.document.querySelector('.cx-q-count').textContent, /2 of 2/);
  await f.dom.click('.cx-q-option');
  assert.deepEqual(f.calls.find(c => c.op === 'respond').args, {
    id: 'req-multi',
    answers: { q1: '本地打包（推荐）', q2: 'updates.example.org' },
  });

  // With no active request and an unconfirmed plan in plan mode, PlanImplementPanel renders.
  f.workspace.call = async (op, args = {}) => {
    f.calls.push({ op, args });
    if (op === 'activity') return {
      ...idle,
      collaborationMode: 'plan',
      messages: [
        { id: 't1:u', turnId: 't1', role: '你', kind: 'user', text: '规划自动更新' },
        { id: 't1:plan', turnId: 't1', role: '计划', kind: 'plan', text: '# 自动更新方案\n使用 R2 存储。' },
        { id: 't1:f', turnId: 't1', role: 'Codex', kind: 'assistant', phase: 'final_answer', text: '请确认方案' },
      ],
      requests: [],
    };
    if (op === 'mcp') return { servers: [{ name: 'github', authStatus: 'connected', toolCount: 3, resourceCount: 0 }] };
    if (op === 'status') return { threadId: 'chat', model: 'gpt-5', reasoningEffort: 'high', collaborationMode: 'plan' };
    return { accepted: true };
  };
  await f.render(false);
  await f.render(true);
  assert.match(f.dom.document.querySelector('.cx-plan-confirm .cx-q-title').textContent, /实施此计划\?/);
  await f.dom.click('.cx-plan-implement-opt');
  const implCall = f.calls.find(c => c.op === 'message');
  assert.equal(implCall.args.collaborationMode, 'default');

  // Slash command menu opens via "/" trigger and invokes /mcp.
  await f.dom.click('.cx-slash-trigger');
  assert.ok(f.dom.document.querySelector('.cx-slash-menu'));
  const mcpBtn = [...f.dom.document.querySelectorAll('.cx-slash-item')].find(el => el.textContent?.includes('/mcp'));
  await f.dom.act(async () => mcpBtn.dispatchEvent(new f.dom.window.Event('mousedown', { bubbles: true })));
  assert.match(f.dom.document.querySelector('.cx-command-card').textContent, /github/);
});

test('dragging the sidebar edge resizes within bounds, folds it past the threshold and pulls it back open', async t => {
  const dom = await reactDom(t);
  const socket = new Socket();
  const workspace = createWorkspace(environment(socket));
  await dom.render(
    createElement(WorkspaceContext.Provider, { value: workspace },
      createElement(MemoryRouter, { initialEntries: ['/codex'] }, createElement(CodexPage))),
  );
  await dom.act(async () => {
    socket.onopen();
    socket.receive({ type: 'catalog', devices: [] });
  });
  const shell = () => dom.document.querySelector('.cx-shell');
  const handle = dom.document.querySelector('.cx-sidebar-resizer');
  dom.document.getElementById('codex-directory').getBoundingClientRect = () => ({ width: 280 });
  const pointer = (target, type, clientX) => dom.act(async () => {
    target.dispatchEvent(Object.assign(new dom.window.Event(type, { bubbles: true }), { clientX, button: 0 }));
  });
  await pointer(handle, 'pointerdown', 300);
  assert.ok(shell().classList.contains('resizing'));
  await pointer(dom.window, 'pointermove', 360);
  assert.equal(shell().style.getPropertyValue('--cx-sidebar-w'), '340px');
  await pointer(dom.window, 'pointermove', 2000);
  assert.equal(shell().style.getPropertyValue('--cx-sidebar-w'), '480px');
  await pointer(dom.window, 'pointermove', 200);
  assert.equal(shell().style.getPropertyValue('--cx-sidebar-w'), '220px');
  await pointer(dom.window, 'pointermove', 100);
  assert.ok(shell().classList.contains('sidebar-collapsed'));
  assert.equal(dom.document.getElementById('codex-directory').hidden, true);
  // Same drag, back out past the threshold: the sidebar returns at the minimum width.
  await pointer(dom.window, 'pointermove', 250);
  assert.ok(shell().classList.contains('sidebar-open'));
  await pointer(dom.window, 'pointerup', 250);
  assert.equal(shell().classList.contains('resizing'), false);
});

test('context usage matches the App: last-turn tokens over the window, capped, rounded to whole k', () => {
  assert.deepEqual(
    (({ status, tokens }) => ({ status, tokens }))(contextUsage({ used: 134_000, limit: 475_000, total: 900_000 })),
    { status: '28% 已用（剩余 72%）', tokens: '已用 134k 标记，共 475k' },
  );
  assert.equal(contextUsage({ used: 300_000, limit: 475_000, total: 0 }).status, '63% 已满');
  assert.equal(contextUsage({ used: 600_000, limit: 475_000, total: 0 }).tokens, '已用 475k 标记，共 475k');
  assert.equal(contextUsage({ used: 10, limit: null, total: 10 }), null);
});
