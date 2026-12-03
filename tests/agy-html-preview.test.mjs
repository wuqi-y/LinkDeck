import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { DOMParser, parseHTML } from 'linkedom';
import { mountPreview } from '../web/agy-file-preview.mjs';

test('HTML bootstrap accepts only its parent and preserves styles while removing executable markup', async () => {
  const { document } = parseHTML('<!doctype html><html><head></head><body></body></html>');
  Object.defineProperty(document, 'URL', { value: 'https://terminal.example/file-frame' });
  const messages = [];
  const parent = { postMessage: value => messages.push(value) };
  let receive;
  const window = { addEventListener: (_type, callback) => { receive = callback; }, removeEventListener: () => {} };
  runInNewContext(await readFile(new URL('../web/file-frame.js', import.meta.url), 'utf8'), { document, parent, window, URL, DOMParser });
  const fileHtml = '<html><head><style>p {color:red}</style><meta http-equiv="refresh" content="0;url=https://example.invalid">'
    + '<script>parent.hacked=true</script><base href="https://example.invalid/"><link rel="stylesheet" href="x.css"></head>'
    + '<body onload="alert(1)"><p>Real document</p><img src="data:image/png;base64,AA==" onerror="alert(1)">'
    + '<iframe src="https://example.invalid"></iframe><object data="x"></object><form action="/api/logout"></form>'
    + '<svg><script>alert(1)</script><a href="javascript:alert(1)">link</a></svg></body></html>';
  receive({ source: {}, origin: 'https://terminal.example', data: { fileHtml } });
  receive({ source: parent, origin: 'https://evil.invalid', data: { fileHtml } });
  assert.equal(document.querySelector('p'), null);
  receive({ source: parent, origin: 'https://terminal.example', data: { fileHtml } });
  assert.equal(document.querySelector('p').textContent, 'Real document');
  assert.match(document.querySelector('style').textContent, /color:red/);
  assert.equal(document.querySelector('script, iframe, object, form, base, link, meta[http-equiv]'), null);
  assert.equal(document.querySelector('[onload], [onerror], a[href]'), null);
  assert.equal(document.querySelector('img').getAttribute('src'), 'data:image/png;base64,AA==');
  assert.deepEqual(messages.map(message => Object.keys(message)[0]), ['fileReady', 'fileRendered']);
});

test('HTML preview validates frame identity, sends content once and removes the message listener on close', async t => {
  const { document } = parseHTML('<html><body></body></html>');
  const previous = { document: globalThis.document, window: globalThis.window };
  const listeners = new Set();
  globalThis.document = document;
  globalThis.window = { addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) };
  t.after(() => Object.assign(globalThis, previous));
  const body = document.createElement('div'), control = new AbortController();
  t.after(() => control.abort());
  await mountPreview(body, { path: 'page.html', bytes: new TextEncoder().encode('<h1>Real preview</h1>') }, control.signal, assert.fail);
  const frame = body.querySelector('iframe'), sent = [];
  const child = { postMessage: value => sent.push(value) };
  Object.defineProperty(frame, 'contentWindow', { value: child });
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  assert.equal(frame.src, '/file-frame');
  const receive = [...listeners][0];
  receive({ source: {}, origin: 'null', data: { fileReady: true } });
  receive({ source: child, origin: 'https://terminal.example', data: { fileReady: true } });
  assert.deepEqual(sent, []);
  receive({ source: child, origin: 'null', data: { fileReady: true } });
  receive({ source: child, origin: 'null', data: { fileReady: true } });
  assert.deepEqual(sent, [{ fileHtml: '<h1>Real preview</h1>' }]);
  receive({ source: child, origin: 'null', data: { fileRendered: true } });
  control.abort();
  assert.equal(listeners.size, 0);
  assert.equal(frame.hasAttribute('src'), false);
});

test('Markdown renders rich text without executable HTML or image fetches', async t => {
  const { document } = parseHTML('<html><body></body></html>');
  const previous = globalThis.document;
  globalThis.document = document;
  t.after(() => { globalThis.document = previous; });
  const source = (await readFile(new URL('../web/agy-file-preview.mjs', import.meta.url), 'utf8'))
    .replaceAll("'../shared/file-types.mjs'", JSON.stringify(new URL('../shared/file-types.mjs', import.meta.url).href))
    .replaceAll("'./markdown-it.mjs'", JSON.stringify(import.meta.resolve('markdown-it/browser')));
  const preview = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const body = document.createElement('div');
  const bytes = new TextEncoder().encode('# Title\n\n**Bold**\n\n<script>alert(1)</script>\n\n![private](file:///tmp/private.png)\n\n[Web](https://example.com)');
  await preview.mountPreview(body, { path: 'readme.md', bytes }, new AbortController().signal, assert.fail);
  assert.equal(body.querySelector('h1').textContent, 'Title');
  assert.equal(body.querySelector('strong').textContent, 'Bold');
  assert.equal(body.querySelector('script, img'), null);
  assert.equal(body.querySelector('a').getAttribute('rel'), 'noopener noreferrer');
});
