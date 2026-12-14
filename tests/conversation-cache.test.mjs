import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router';
import { cached, remember, withFileCache } from '../frontend/state/conversation-cache.ts';
import { loadPreview } from '../frontend/renderers/agy-file-transfer.ts';
import { FILE_CHUNK_BYTES } from '../shared/file-types.ts';
import { CodexSession } from '../frontend/codex/CodexSession.tsx';
import { WorkspaceContext } from '../frontend/state/context.tsx';
import { createWorkspace } from '../frontend/state/workspace.ts';
import { createAntigravity } from '../frontend/antigravity/store.ts';
import { reactDom } from './helpers/react-dom.mjs';
import { environment, Socket } from './helpers/transport.mjs';

// Model IDB's asynchronous requests and structured cloning without sharing object references.
const entries = new Map();
const database = {
  transaction(_store, mode) {
    const transaction = {
      objectStore: () => ({
        get(key) {
          const request = {};
          queueMicrotask(() => {
            request.result = structuredClone(entries.get(JSON.stringify(key)));
            request.onsuccess();
          });
          return request;
        },
        put(value, key) { entries.set(JSON.stringify(key), structuredClone(value)); },
      }),
    };
    if (mode === 'readwrite') queueMicrotask(() => transaction.oncomplete());
    return transaction;
  },
};
const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
globalThis.indexedDB = {
  open() {
    const request = {};
    queueMicrotask(() => { request.result = database; request.onsuccess(); });
    return request;
  },
};
test.after(() => {
  if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
  else delete globalThis.indexedDB;
});
test.beforeEach(() => entries.clear());

const scope = ['codex', 'mac', 'chat'];
const chunk = { path: '/project/image.png', view: 'preview', offset: 0, size: 3,
  version: 'a'.repeat(64), mime: 'image/png', data: 'aW1n' };
const args = { path: chunk.path, view: 'preview', offset: 0 };
const offline = async () => { throw new Error('设备未连接'); };

test('file cache serves the first unversioned request after recreating the caller', async () => {
  let requests = 0;
  const first = withFileCache(async () => { requests++; return chunk; }, () => scope);
  assert.deepEqual(await first('file', args), chunk);
  const reloaded = withFileCache(offline, () => scope);
  assert.deepEqual(await reloaded('file', args), chunk);
  assert.equal(requests, 1);
});

test('file cache isolates provider, device, session, view and offset', async () => {
  await withFileCache(async () => chunk, () => scope)('file', args);
  for (const other of [['agy', 'mac', 'chat'], ['codex', 'pc', 'chat'], ['codex', 'mac', 'other']]) {
    await assert.rejects(withFileCache(offline, () => other)('file', args), /设备未连接/);
  }
  for (const other of [{ ...args, path: '/other/image.png' }, { ...args, view: 'diff' }, { ...args, offset: 3 }]) {
    await assert.rejects(withFileCache(offline, () => scope)('file', other), /设备未连接/);
  }
});

test('a different requested file version updates the stored chunk', async () => {
  await withFileCache(async () => chunk, () => scope)('file', args);
  const updated = { ...chunk, version: 'b'.repeat(64), data: 'bmV3' };
  let requests = 0;
  const call = withFileCache(async () => { requests++; return updated; }, () => scope);
  assert.deepEqual(await call('file', { ...args, version: updated.version }), updated);
  assert.deepEqual(await call('file', args), updated);
  assert.equal(requests, 1);
});

test('cached multi-chunk previews load offline with consistent bytes and versions', async () => {
  const bytes = Buffer.alloc(FILE_CHUNK_BYTES + 3, 123);
  let requests = 0;
  const call = withFileCache(async (_op, request) => {
    requests++;
    return { ...chunk, size: bytes.length, offset: request.offset,
      data: bytes.subarray(request.offset, request.offset + FILE_CHUNK_BYTES).toString('base64') };
  }, () => scope);
  await loadPreview(chunk.path, call, new AbortController().signal);
  const file = await loadPreview(chunk.path, withFileCache(offline, () => scope), new AbortController().signal);
  assert.deepEqual(Buffer.from(file.bytes), bytes);
  assert.equal(requests, 2);
});

test('source and diff entries persist independently and non-file calls still reach the device', async () => {
  let requests = 0;
  const call = withFileCache(async (op, request) => {
    requests++;
    return op === 'file' ? { ...request, content: 'saved source', diff: '+saved diff' } : 'online history';
  }, () => scope);
  const source = await call('file', { path: '/project/app.ts', view: 'file' });
  const diff = await call('file', { path: '/project/app.ts', view: 'diff' });
  const reloaded = withFileCache(offline, () => scope);
  assert.deepEqual(await reloaded('file', { path: '/project/app.ts', view: 'file' }), source);
  assert.deepEqual(await reloaded('file', { path: '/project/app.ts', view: 'diff' }), diff);
  assert.equal(await call('history'), 'online history');
  assert.equal(requests, 3);
});

test('a session switch during the IDB read cannot fetch a different session into the original cache', async () => {
  let current = scope, requests = 0;
  const call = withFileCache(async () => { requests++; return chunk; }, () => current);
  const pending = call('file', args);
  current = ['codex', 'mac', 'other'];
  await assert.rejects(pending, /已切换会话/);
  assert.equal(requests, 0);
  assert.equal(await cached([...scope, 'file', chunk.path, 'preview', '0']), undefined);
});

test('Codex renders a cached historical image before the device connects', async t => {
  const dom = await reactDom(t);
  const workspace = createWorkspace(environment(new Socket()));
  await remember([...scope, 'activity'], [{ id: 'image', role: '你', kind: 'user', text: '', images: [{ path: chunk.path }] }]);
  await withFileCache(async () => chunk, () => scope)('file', args);
  let requests = 0;
  workspace.call = async () => { requests++; throw new Error('设备未连接'); };
  await dom.render(createElement(WorkspaceContext.Provider, { value: workspace },
    createElement(MemoryRouter, null, createElement(CodexSession, { attached: false, deviceId: 'mac', sessionId: 'chat' }))));
  assert.match(dom.document.querySelector('.cx-user-image img')?.getAttribute('src') ?? '', /^blob:/);
  assert.equal(requests, 0);
});

test('a missing cached historical image exposes the offline error', async t => {
  const dom = await reactDom(t);
  const workspace = createWorkspace(environment(new Socket()));
  await remember([...scope, 'activity'], [{ id: 'image', role: '你', kind: 'user', text: '', images: [{ path: chunk.path }] }]);
  workspace.call = offline;
  await dom.render(createElement(WorkspaceContext.Provider, { value: workspace },
    createElement(MemoryRouter, null, createElement(CodexSession, { attached: false, deviceId: 'mac', sessionId: 'chat' }))));
  const image = dom.document.querySelector('.cx-user-image');
  assert.match(image.textContent, /图片无法加载/);
  assert.equal(image.title, '设备未连接');
});

test('the offline Codex history exposes cached image and inspector diff entries', async t => {
  const { Route, Routes } = await import('react-router');
  const { CodexConversation } = await import('../frontend/codex/CodexConversation.tsx');
  const dom = await reactDom(t);
  dom.window.HTMLElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLElement.prototype.close = function () { this.open = false; };
  const workspace = createWorkspace(environment(new Socket()));
  const image = { offset: 0, role: '你', text: '', images: [{ path: chunk.path }] };
  const change = { offset: 1, role: 'Codex', kind: 'fileChange', text: '', changes: [{ path: '/project/app.ts', additions: 1, deletions: 0 }] };
  await remember([...scope, 'history'], { messages: [image, change], version: '1', before: null, end: 2 });
  await withFileCache(async () => chunk, () => scope)('file', args);
  await withFileCache(async () => ({ path: '/project/app.ts', view: 'diff', diff: '+cached change' }), () => scope)(
    'file', { path: '/project/app.ts', view: 'diff' });
  let requests = 0;
  workspace.call = async () => { requests++; throw new Error('设备未连接'); };
  await dom.render(createElement(WorkspaceContext.Provider, { value: workspace }, createElement(MemoryRouter,
    { initialEntries: ['/codex/mac/chat'] }, createElement(Routes, null,
      createElement(Route, { path: '/codex/:deviceId/:sessionId', element: createElement(CodexConversation) })))));
  assert.match(dom.document.querySelector('.cx-user-image img')?.getAttribute('src') ?? '', /^blob:/);
  const diff = dom.document.querySelector('.cx-inspector-file');
  assert.equal(diff.disabled, false);
  await dom.act(async () => diff.click());
  assert.match(dom.document.querySelector('.file-content').textContent, /cached change/);
  assert.equal(requests, 0);
});

test('Codex retries an uncached image when its connection becomes available', async t => {
  const dom = await reactDom(t);
  const workspace = createWorkspace(environment(new Socket()));
  await remember([...scope, 'activity'], [{ id: 'image', role: '你', kind: 'user', text: '', images: [{ path: chunk.path }] }]);
  let online = false;
  workspace.call = async () => { if (!online) throw new Error('设备未连接'); return chunk; };
  const render = attached => dom.render(createElement(WorkspaceContext.Provider, { value: workspace },
    createElement(MemoryRouter, null, createElement(CodexSession, { attached, deviceId: 'mac', sessionId: 'chat' }))));
  await render(false);
  assert.match(dom.document.querySelector('.cx-user-image').textContent, /图片无法加载/);
  online = true;
  await render(true);
  assert.match(dom.document.querySelector('.cx-user-image img')?.getAttribute('src') ?? '', /^blob:/);
});

test('AGY reconnect retries failed thumbnails while keeping successful thumbnails mounted', async t => {
  const { mountTimelineImages } = await import('../frontend/renderers/agy-timeline-images.ts');
  const dom = await reactDom(t);
  const timeline = dom.document.createElement('main');
  dom.document.body.append(timeline);
  timeline.innerHTML = '<button class="agy-user-image" data-path="/project/image.png"><span>image.png</span></button>';
  let online = false, requests = 0;
  const images = mountTimelineImages(timeline, timeline, withFileCache(async () => {
    requests++;
    if (!online) throw new Error('设备未连接');
    return chunk;
  }, () => ['agy', 'mac', 'chat']));
  t.after(() => images.dispose());
  const settle = async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); };
  images.sync();
  await settle();
  assert.match(timeline.textContent, /图片无法加载/);
  online = true;
  images.sync(true);
  await settle();
  const image = timeline.querySelector('img');
  assert.match(image?.getAttribute('src') ?? '', /^blob:/);
  images.sync(true);
  await settle();
  assert.equal(timeline.querySelector('img'), image);
  assert.equal(requests, 2);
});

test('AGY historical files can be read while detached and a missing entry reports the connection error', async () => {
  const client = createAntigravity(environment(new Socket()));
  client.store.setState({ deviceId: 'mac', selected: { id: 'chat', deviceId: 'mac', kind: 'chat' } });
  await withFileCache(async () => chunk, () => ['agy', 'mac', 'chat'])('file', args);
  assert.deepEqual(await client.call('file', args), chunk);
  await assert.rejects(client.call('file', { ...args, path: 'missing.png' }), /请先连接共享入口/);
  client.choose(null);
  await assert.rejects(client.call('file', args), /请先连接共享入口/);
});

