import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';

function setup(t) {
  const { document, HTMLElement } = parseHTML('<html><body></body></html>');
  const previous = globalThis.document;
  globalThis.document = document;
  HTMLElement.prototype.scrollIntoView = () => {};
  t.after(() => { globalThis.document = previous; });
  const dialog = document.createElement('dialog');
  document.body.append(dialog);
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  for (const cls of ['file-path', 'file-notice', 'file-content', 'file-view-preview', 'file-view-source', 'file-view-diff', 'file-retry', 'file-close', 'file-copy']) {
    const node = document.createElement(cls.startsWith('file-view-') || ['file-retry', 'file-close', 'file-copy'].includes(cls) ? 'button' : 'div');
    node.className = cls;
    dialog.append(node);
  }
  return dialog;
}

test('the file viewer fetches on open and renders escaped real code with line numbers', async t => {
  const dialog = setup(t);
  const { fileViewer } = await import('../frontend/renderers/agy-file-viewer.ts');
  const requests = [];
  const viewer = fileViewer(dialog, async (op, args) => {
    requests.push({ op, args });
    return { path: '/project/app.ts', view: 'file', content: '<script>alert(1)</script>\nconst real = true;', line: 2, endLine: 2 };
  });
  assert.deepEqual(requests, []);
  await viewer.open({ path: 'app.ts:2', view: 'file' });
  assert.deepEqual(requests, [{ op: 'file', args: { path: 'app.ts:2', view: 'file' } }]);
  assert.equal(dialog.open, true);
  const html = dialog.querySelector('.file-content').innerHTML;
  assert.match(html, /data-line="2"/);
  assert.match(html, /file-line-selected/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /real/);
  viewer.close();
  assert.equal(dialog.open, false);
  assert.equal(dialog.querySelector('.file-content').innerHTML, '');
});

test('late or closed file requests cannot overwrite the current preview and failures are visible', async t => {
  const dialog = setup(t);
  const { fileViewer } = await import('../frontend/renderers/agy-file-viewer.ts');
  const pending = [];
  const viewer = fileViewer(dialog, () => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  const first = viewer.open({ path: 'old.ts' });
  const second = viewer.open({ path: 'new.ts', view: 'diff' });
  pending[1].resolve({ path: 'new.ts', view: 'diff', content: 'new', diff: '@@ -1 +1 @@\n-old\n+new' });
  await second;
  pending[0].resolve({ path: 'old.ts', view: 'file', content: 'stale' });
  await first;
  assert.equal(dialog.querySelector('.file-path').textContent, 'new.ts');
  assert.match(dialog.querySelector('.file-content').innerHTML, /diff-added/);
  const failed = viewer.open({ path: 'missing.ts' });
  pending[2].reject(new Error('文件不存在'));
  await failed;
  assert.match(dialog.querySelector('.file-notice').textContent, /文件不存在/);
  assert.equal(dialog.querySelector('.file-retry').hidden, false);
  assert.equal(dialog.querySelector('.file-content').innerHTML, '');
  const closed = viewer.open({ path: 'closed.ts' });
  viewer.close();
  pending[3].resolve({ path: 'closed.ts', view: 'file', content: 'late' });
  await closed;
  assert.equal(dialog.querySelector('.file-content').innerHTML, '');
});

test('previewable links open actual bytes and dispose media when switching to code', async t => {
  const dialog = setup(t);
  const { fileViewer } = await import('../frontend/renderers/agy-file-viewer.ts');
  const requests = [], revoked = [];
  t.mock.method(URL, 'createObjectURL', () => 'blob:image');
  t.mock.method(URL, 'revokeObjectURL', value => revoked.push(value));
  const viewer = fileViewer(dialog, async (op, args) => {
    requests.push({ op, args });
    if (args.path === 'image.png') return { path: '/project/image.png', view: 'preview', size: 3, offset: 0,
      version: 'a'.repeat(64), mime: 'image/png', data: 'AP8B' };
    return { path: 'app.ts', view: 'file', content: 'real code' };
  });
  assert.deepEqual(requests, []);
  await viewer.open({ path: 'image.png', view: 'file' });
  assert.equal(requests[0].args.view, 'preview');
  assert.equal(dialog.querySelector('img').src, 'blob:image');
  assert.equal(dialog.querySelector('.file-view-source').hidden, true);
  assert.equal(dialog.querySelector('.file-view-preview').getAttribute('aria-pressed'), 'true');
  await viewer.open({ path: 'app.ts' });
  assert.deepEqual(revoked, ['blob:image']);
  assert.equal(dialog.querySelector('img'), null);
  assert.match(dialog.querySelector('.file-content').innerHTML, /real code/);
  assert.equal(dialog.querySelector('.file-view-preview').hidden, true);
  assert.equal(dialog.querySelector('.file-view-source').hidden, false);
});

test('closing a preview during its first chunk does not request or display the remaining file', async t => {
  const dialog = setup(t);
  const { fileViewer } = await import('../frontend/renderers/agy-file-viewer.ts');
  const { FILE_CHUNK_BYTES } = await import('../shared/file-types.ts');
  let resolve, requests = 0;
  const viewer = fileViewer(dialog, () => { requests++; return new Promise(done => { resolve = done; }); });
  const loading = viewer.open({ path: 'large.png' });
  viewer.close();
  resolve({ path: 'large.png', view: 'preview', size: FILE_CHUNK_BYTES * 2, offset: 0,
    version: 'a'.repeat(64), mime: 'image/png', data: Buffer.alloc(FILE_CHUNK_BYTES).toString('base64') });
  await loading;
  assert.equal(requests, 1);
  assert.equal(dialog.querySelector('img'), null);
  assert.equal(dialog.open, false);
});

test('text artifacts can switch from preview to complete escaped source', async t => {
  const dialog = setup(t);
  const { fileViewer } = await import('../frontend/renderers/agy-file-viewer.ts');
  const text = '<svg xmlns="http://www.w3.org/2000/svg">\n<text>real source</text></svg>';
  t.mock.method(URL, 'createObjectURL', () => 'blob:svg');
  t.mock.method(URL, 'revokeObjectURL', () => {});
  const calls = [];
  const viewer = fileViewer(dialog, async (_, args) => {
    calls.push(args);
    return { path: '/project/a.svg', view: 'preview', size: Buffer.byteLength(text), offset: 0,
      version: 'a'.repeat(64), mime: 'image/svg+xml', data: Buffer.from(text).toString('base64'), line: 2, endLine: 2 };
  });
  await viewer.open({ path: 'a.svg:2' });
  dialog.querySelector('.file-view-source').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(dialog.querySelector('img'), null);
  const html = dialog.querySelector('.file-content').innerHTML;
  assert.match(html, /file-line-selected/);
  assert.match(html, /real source/);
  assert.doesNotMatch(html, /<svg/);
  assert.equal(dialog.querySelector('.file-copy').disabled, false);
  viewer.close();
});

test('a composer attachment previews from this browser without any host request', async t => {
  const dialog = setup(t);
  const { fileViewer } = await import('../frontend/renderers/agy-file-viewer.ts');
  const requests = [];
  const viewer = fileViewer(dialog, async (op, args) => { requests.push({ op, args }); return null; });
  await viewer.openLocal(new Blob(['<b>x</b>\nsecond']), 'notes.txt');
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector('.file-path').textContent, 'notes.txt');
  assert.match(dialog.querySelector('.file-notice').textContent, /尚未发送/);
  assert.match(dialog.querySelector('.file-content').innerHTML, /data-line="2"/);
  assert.doesNotMatch(dialog.querySelector('.file-content').innerHTML, /<b>/);
  assert.equal(dialog.querySelector('.file-view-diff').hidden, true);
  assert.equal(dialog.querySelector('.file-copy').disabled, false);
  await viewer.openLocal(new Blob([new Uint8Array([0, 1, 2])]), 'blob.bin');
  assert.match(dialog.querySelector('.file-notice').textContent, /不是 UTF-8 文本/);
  assert.deepEqual(requests, []);
  // A later host file shows the Diff tab again.
  await viewer.open({ path: 'app.ts', view: 'file' });
  assert.equal(dialog.querySelector('.file-view-diff').hidden, false);
  viewer.close();
});
