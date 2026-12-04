import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineDom } from './helpers/timeline-dom.mjs';
import { mountPdf } from '../frontend/renderers/agy-pdf-preview.ts';

function pdfFixture() {
  const content = '0 0 1 rg 10 10 80 80 re f';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R /Resources << >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 5 0 R /Resources << >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
  let pdf = '%PDF-1.7\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  pdf += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

test('the bundled PDF.js parses real PDF pages and rejects a damaged document', async () => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: pdfFixture(), stopAtErrors: true });
  try {
    const doc = await task.promise;
    assert.equal(doc.numPages, 2);
    const page = await doc.getPage(2);
    assert.equal(page.getViewport({ scale: 1 }).width, 200);
    assert.ok((await page.getOperatorList()).fnArray.length > 0);
  } finally { await task.destroy(); }
  const damaged = getDocument({ data: new TextEncoder().encode('not a pdf'), stopAtErrors: true });
  try { await assert.rejects(damaged.promise, /Invalid PDF/); }
  finally { await damaged.destroy(); }
});

test('PDF preview renders one bounded page at a time and destroys the worker on close', async t => {
  const { document } = timelineDom(t), controller = new AbortController();
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag);
    if (tag === 'canvas') node.getContext = () => ({});
    return node;
  };
  const pages = [], errors = [];
  let destroyed = 0, cancelled = 0;
  const doc = { numPages: 2, async getPage(number) {
    pages.push(number);
    return { cleanup() {}, getViewport: ({ scale }) => ({ width: 10000 * scale, height: 10000 * scale }),
      render: () => ({ promise: Promise.resolve(), cancel() { cancelled++; } }) };
  } };
  const library = { GlobalWorkerOptions: {}, getDocument: options => {
    assert.equal(options.disableWorkerRendering, true);
    return { promise: Promise.resolve(doc), async destroy() { destroyed++; } };
  } };
  const body = document.createElement('div');
  body.clientWidth = 500;
  await mountPdf(body, pdfFixture(), controller.signal, message => errors.push(message), async () => library);
  assert.deepEqual(pages, [1]);
  const canvas = body.querySelector('canvas');
  assert.ok(canvas.width * canvas.height <= 8_010_000);
  const [previous, next] = body.querySelectorAll('button');
  assert.equal(previous.disabled, true);
  next.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(pages, [1, 2]);
  assert.equal(next.disabled, true);
  assert.deepEqual(errors, []);
  controller.abort();
  assert.equal(destroyed, 1);
  assert.equal(cancelled, 1);
  assert.equal(canvas.width, 0);
});
