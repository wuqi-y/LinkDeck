import test from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { mountPreview } from '../frontend/renderers/agy-file-preview.ts';

test('HTML bootstrap hands the original interactive document to the parser only for its parent', async () => {
  const fileHtml = '<!doctype html><script src="https://example.org/animation.js"></script><button onclick="play()">Play</button>';
  const writes = [], messages = [];
  const document = { URL: 'https://terminal.example/file-frame', open: () => writes.push('open'),
    write: html => writes.push(html), close: () => writes.push('close') };
  const parent = { postMessage: value => messages.push(value) };
  let receive;
  const window = { addEventListener: (_, callback) => { receive = callback; }, removeEventListener: () => {} };
  runInNewContext(stripTypeScriptTypes(await readFile(new URL('../web/file-frame.ts', import.meta.url), 'utf8'), { mode: 'strip' }), { document, parent, window, URL });
  receive({ source: {}, origin: 'https://terminal.example', data: { fileHtml } });
  receive({ source: parent, origin: 'https://other.example', data: { fileHtml } });
  assert.deepEqual(writes, []);
  receive({ source: parent, origin: 'https://terminal.example', data: { fileHtml } });
  assert.deepEqual(writes, ['open', fileHtml, 'close']);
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
  const body = document.createElement('div');
  const bytes = new TextEncoder().encode('# Title\n\n**Bold**\n\n<script>alert(1)</script>\n\n![private](file:///tmp/private.png)\n\n[Web](https://example.com)');
  await mountPreview(body, { path: 'readme.md', bytes }, new AbortController().signal, assert.fail);
  assert.equal(body.querySelector('h1').textContent, 'Title');
  assert.equal(body.querySelector('strong').textContent, 'Bold');
  assert.equal(body.querySelector('script, img'), null);
  assert.equal(body.querySelector('a').getAttribute('rel'), 'noopener noreferrer');
});
