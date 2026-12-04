import test from 'node:test';
import assert from 'node:assert/strict';
import { FILE_CHUNK_BYTES, MAX_PREVIEW_BYTES, previewFormat } from '../shared/file-types.ts';
import { timelineDom } from './helpers/timeline-dom.mjs';

test('preview formats cover images, PDF, HTML, Markdown, tables and browser media', () => {
  for (const [name, kind] of [['IMAGE.PNG', 'image'], ['file:///tmp/a.svg#L2', 'image'], ['report.pdf', 'pdf'], ['page.htm', 'html'],
    ['readme.md', 'markdown'], ['a.csv', 'table'], ['a.tsv', 'table'], ['a.mp4', 'video'], ['a.mp3', 'audio']]) {
    assert.equal(previewFormat(name).kind, kind);
  }
  assert.equal(previewFormat('src/app.ts'), null);
});

function chunk(bytes, offset = 0) {
  return { path: '/project/a.png', view: 'preview', mime: 'image/png', version: 'a'.repeat(64), size: bytes.length,
    offset, data: bytes.subarray(offset, offset + FILE_CHUNK_BYTES).toString('base64') };
}

test('preview transfer assembles bytes only on request and stops requesting on close', async () => {
  const { loadPreview } = await import('../frontend/renderers/agy-file-transfer.ts');
  const bytes = Buffer.alloc(FILE_CHUNK_BYTES + 10, 231), requests = [];
  const value = await loadPreview('a.png', async (_, args) => {
    requests.push(args);
    return chunk(bytes, args.offset);
  }, new AbortController().signal);
  assert.deepEqual(Buffer.from(value.bytes), bytes);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].path, '/project/a.png');
  assert.equal(requests[1].version, 'a'.repeat(64));
  const controller = new AbortController();
  let count = 0;
  await assert.rejects(loadPreview('a.png', async () => {
    count++;
    controller.abort();
    return chunk(bytes);
  }, controller.signal), { name: 'AbortError' });
  assert.equal(count, 1);
});

test('preview transfer rejects malformed, oversized or inconsistent responses', async () => {
  const { loadPreview } = await import('../frontend/renderers/agy-file-transfer.ts');
  for (const patch of [{ size: MAX_PREVIEW_BYTES + 1 }, { offset: 1 }, { data: '??' }, { data: '' }, { mime: 'text/html' }, { version: '' }]) {
    await assert.rejects(loadPreview('a.png', async () => ({ ...chunk(Buffer.from([0, 255])), ...patch }), new AbortController().signal), /无效/);
  }
  let count = 0;
  await assert.rejects(loadPreview('a.png', async () => ({ ...chunk(Buffer.alloc(FILE_CHUNK_BYTES + 1), count ? FILE_CHUNK_BYTES : 0),
    version: (++count === 1 ? 'a' : 'b').repeat(64) }), new AbortController().signal), /变化|无效/);
});

test('image preview uses a MIME blob, exposes decode errors and releases object URLs', async t => {
  const { document } = timelineDom(t);
  const { mountPreview } = await import('../frontend/renderers/agy-file-preview.ts');
  const urls = [], revoked = [];
  t.mock.method(URL, 'createObjectURL', blob => { urls.push(blob); return 'blob:test'; });
  t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
  const body = document.createElement('div'), control = new AbortController();
  const errors = [];
  await mountPreview(body, { path: 'a.svg', bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>') }, control.signal, error => errors.push(error));
  assert.equal(urls[0].type, 'image/svg+xml');
  const img = body.querySelector('img');
  assert.equal(img.src, 'blob:test');
  img.dispatch('error');
  assert.match(errors[0], /无法|失败/);
  control.abort();
  assert.deepEqual(revoked, ['blob:test']);
  assert.equal(img.getAttribute('src'), null);
});

test('delimited previews preserve quoted commas and newlines and reject broken quoting', async () => {
  const { parseTable } = await import('../frontend/renderers/agy-file-preview.ts');
  assert.deepEqual(parseTable('name,note\r\n"a,b","line 1\nline 2"\r\n"q""q",x\r\n', ','),
    [['name', 'note'], ['a,b', 'line 1\nline 2'], ['q"q', 'x']]);
  assert.deepEqual(parseTable('a\tb\n1\t2', '\t'), [['a', 'b'], ['1', '2']]);
  assert.throws(() => parseTable('a,"unterminated', ','), /引号/);
});
