import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UploadStore } from '../client/files/upload.ts';
import { validateAgentOperation } from '../shared/agent-policy.ts';
import { codexInput } from '../client/codex/input.ts';

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 7)]);
const id = '11111111-2222-4333-8444-555555555555';

async function store(t) {
  const root = join(await mkdtemp(join(tmpdir(), 'upload-test-')), 'uploads');
  t.after(() => rm(join(root, '..'), { recursive: true, force: true }));
  return new UploadStore(root);
}

test('uploads are written in order to a private directory and resolved by ID only when complete', async t => {
  const uploads = await store(t);
  const first = png.subarray(0, 100), rest = png.subarray(100);
  const base = { uploadId: id, name: 'shot.png', mime: 'image/png', size: png.length };
  assert.deepEqual(await uploads.chunk({ ...base, offset: 0, data: first.toString('base64') }), { uploadId: id, received: 100, complete: false });
  assert.throws(() => uploads.resolve([{ uploadId: id }]), /尚未上传完成/);
  // A retried chunk is acknowledged without duplicating bytes.
  assert.equal((await uploads.chunk({ ...base, offset: 0, data: first.toString('base64') })).received, 100);
  await assert.rejects(uploads.chunk({ ...base, offset: 150, data: rest.toString('base64') }), /顺序/);
  assert.equal((await uploads.chunk({ ...base, offset: 100, data: rest.toString('base64') })).complete, true);
  const [file] = uploads.resolve([{ uploadId: id }]);
  assert.equal(file.image, true);
  assert.deepEqual(await readFile(file.path), png);
  assert.equal((await stat(uploads.root)).mode & 0o777, 0o700);
  assert.equal((await stat(file.path)).mode & 0o777, 0o600);
  assert.throws(() => uploads.resolve([{ uploadId: '99999999-2222-4333-8444-555555555555' }]), /已失效/);
});

test('finished uploads stay on disk and never count toward the in-flight limit', async t => {
  const uploads = await store(t);
  const uuid = n => `${String(n).padStart(8, '0')}-2222-4333-8444-555555555555`;
  const files = [];
  for (let n = 0; n < 70; n++) {
    await uploads.chunk({ uploadId: uuid(n), name: 'a.png', mime: 'image/png', size: png.length, offset: 0, data: png.toString('base64') });
    files.push(...uploads.resolve([{ uploadId: uuid(n) }]));
  }
  for (const file of files.slice(0, 3)) assert.deepEqual(await readFile(file.path), png);
  for (let n = 100; n < 164; n++) await uploads.chunk({ uploadId: uuid(n), name: 'b.png', mime: 'image/png', size: png.length, offset: 0, data: png.subarray(0, 10).toString('base64') });
  await assert.rejects(uploads.chunk({ uploadId: uuid(200), name: 'c.png', mime: 'image/png', size: png.length, offset: 0, data: png.subarray(0, 10).toString('base64') }), /正在上传的附件过多/);
});

test('declared image types must match the bytes, and names cannot escape the upload folder', async t => {
  const uploads = await store(t);
  const text = Buffer.from('not an image');
  await uploads.chunk({ uploadId: id, name: 'fake.png', mime: 'image/png', size: text.length, offset: 0, data: text.toString('base64') });
  assert.equal(uploads.resolve([{ uploadId: id }])[0].image, false);
  for (const name of ['../x', 'a/b', '..']) {
    await assert.rejects(uploads.chunk({ uploadId: '21111111-2222-4333-8444-555555555555', name, mime: '', size: 1, offset: 0, data: 'YQ==' }), /附件名无效/);
  }
});

test('message policy accepts attachment-only sends and rejects malformed references', () => {
  const chat = { kind: 'chat', writable: true };
  assert.equal(validateAgentOperation(chat, 'message', { text: '', attachments: [{ uploadId: id }] }), true);
  assert.throws(() => validateAgentOperation(chat, 'message', { text: '' }));
  assert.throws(() => validateAgentOperation(chat, 'message', { text: 'x', attachments: [{ uploadId: '../etc' }] }), /附件引用无效/);
  assert.throws(() => validateAgentOperation(chat, 'message', { text: 'x', attachments: [{ uploadId: id }, { uploadId: id }] }), /重复/);
  assert.equal(validateAgentOperation({ kind: 'project', writable: true }, 'upload', { uploadId: id, name: 'a.txt', mime: 'text/plain', size: 1, offset: 0, data: 'YQ==' }), true);
  assert.throws(() => validateAgentOperation({ kind: 'chat', writable: false }, 'upload', { uploadId: id, name: 'a.txt', mime: '', size: 1, offset: 0, data: 'YQ==' }), /无法上传/);
});

test('Codex input sends images as local images and lists other files ahead of the request', () => {
  const items = codexInput('看看这个', [
    { uploadId: id, name: 'shot.png', mime: 'image/png', size: 1, path: '/tmp/u/shot.png', image: true },
    { uploadId: id, name: 'notes.txt', mime: 'text/plain', size: 1, path: '/tmp/u/notes.txt', image: false },
  ]);
  assert.deepEqual(items[1], { type: 'localImage', path: '/tmp/u/shot.png' });
  assert.equal(items[0].type, 'text');
  assert.match(items[0].text, /^# Files mentioned by the user:\n\n## notes\.txt: \/tmp\/u\/notes\.txt\n\n## My request:\n看看这个$/);
  assert.deepEqual(codexInput('hi'), [{ type: 'text', text: 'hi', text_elements: [] }]);
});

test('attachments still upload after the StrictMode mount/unmount/mount cycle', async t => {
  const { createElement, StrictMode } = await import('react');
  const { reactDom } = await import('./helpers/react-dom.mjs');
  const { useAttachments } = await import('../frontend/ui/attachments.ts');
  const dom = await reactDom(t);
  const created = globalThis.URL.createObjectURL, revoked = globalThis.URL.revokeObjectURL;
  globalThis.URL.createObjectURL = () => 'blob:preview';
  globalThis.URL.revokeObjectURL = () => {};
  t.after(() => { globalThis.URL.createObjectURL = created; globalThis.URL.revokeObjectURL = revoked; });
  const calls = [];
  let state;
  const call = async (op, args) => { calls.push(op); return { uploadId: args.uploadId, received: args.size, complete: true }; };
  function View() { state = useAttachments(call); return null; }
  await dom.render(createElement(StrictMode, null, createElement(View)));
  const png = new File([Buffer.from('89504e470d0a1a0a', 'hex')], 'shot.png', { type: 'image/png' });
  await dom.act(async () => { state.add([png]); });
  await dom.act(() => new Promise(resolve => setTimeout(resolve, 20)));
  assert.deepEqual(calls, ['upload']);
  assert.equal(state.items[0].status, 'ready');
  assert.equal(state.uploading, false);
  assert.equal(state.refs.length, 1);
});

test('clicking a composer attachment opens its local preview', async t => {
  const { createElement } = await import('react');
  const { reactDom } = await import('./helpers/react-dom.mjs');
  const { AttachmentTray } = await import('../frontend/components/AttachmentTray.tsx');
  const dom = await reactDom(t);
  const file = new File(['a'], 'a.txt', { type: 'text/plain' });
  const items = [
    { localId: 'i', uploadId: 'u1', name: 'shot.png', mime: 'image/png', size: 1, image: true, previewUrl: 'blob:x', file, sent: 1, status: 'ready' },
    { localId: 'f', uploadId: 'u2', name: 'a.txt', mime: 'text/plain', size: 1, image: false, file, sent: 0, status: 'uploading' },
  ];
  const previewed = [];
  await dom.render(createElement(AttachmentTray, { items, onRemove() {}, onPreview: item => previewed.push(item.localId) }));
  const buttons = [...dom.document.querySelectorAll('.att-open')];
  assert.deepEqual(buttons.map(b => b.getAttribute('aria-label')), ['预览 shot.png', '预览 a.txt']);
  for (const button of buttons) await dom.act(async () => button.click());
  assert.deepEqual(previewed, ['i', 'f']);
});
