import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Auth } from '../server/auth.mjs';
import { createHandler, loadAssets } from '../server/http.mjs';

const webToken = 'w'.repeat(43);
async function request(handler, url, { method = 'GET', body, origin = 'https://terminal.example', cookie } = {}) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  Object.assign(req, { url, method, headers: { origin, host: 'localhost', 'content-type': 'application/json', cookie }, socket: { remoteAddress: '127.0.0.1' } });
  const response = { headers: {}, setHeader(key, value) { this.headers[key] = value; }, writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); }, end(body) { this.body = body.toString(); } };
  await handler(req, response);
  return response;
}

test('HTTP login uses secure HttpOnly cookies and invalidates active sockets on logout', async () => {
  const auth = new Auth({ clientToken: 'c'.repeat(43), webToken });
  const viewers = new Set();
  const handler = createHandler({ auth, relay: { viewers }, files: new Map(), publicOrigin: 'https://terminal.example' });
  const login = await request(handler, '/api/login', { method: 'POST', body: JSON.stringify({ token: webToken }) });
  assert.equal(login.status, 200);
  assert.match(login.headers['Content-Security-Policy'], /connect-src 'self' wss:\/\/terminal.example/);
  const cookie = login.headers['Set-Cookie'];
  for (const flag of ['HttpOnly', 'SameSite=Strict', 'Secure']) assert.ok(cookie.includes(flag));
  assert.ok(!login.body.includes(webToken));
  const session = await request(handler, '/api/session', { cookie });
  assert.equal(JSON.parse(session.body).authenticated, true);
  let closed = false;
  viewers.add({ authId: auth.read(cookie), socket: { close() { closed = true; } } });
  await request(handler, '/api/logout', { method: 'POST', cookie });
  assert.equal(closed, true);
  assert.equal(auth.read(cookie), null);
});

test('cross-origin login, malformed JSON and oversized requests fail explicitly', async () => {
  const handler = createHandler({ auth: new Auth({ clientToken: 'c'.repeat(43), webToken }), relay: { viewers: new Set() }, files: new Map(), publicOrigin: 'https://terminal.example' });
  assert.equal((await request(handler, '/api/login', { method: 'POST', origin: 'https://evil.example', body: '{}' })).status, 403);
  assert.equal((await request(handler, '/api/login', { method: 'POST', body: '{bad}' })).status, 400);
  assert.equal((await request(handler, '/api/login', { method: 'POST', body: 'x'.repeat(5000) })).status, 400);
});

test('all web assets resolve without build and arbitrary files are inaccessible', async () => {
  const files = await loadAssets();
  const handler = createHandler({ auth: new Auth({ clientToken: 'c'.repeat(43), webToken }), relay: { viewers: new Set() }, files });
  for (const url of ['/', '/agy', '/agy.js', '/agy-tree.mjs', '/agy-timeline.mjs', '/agy-file-viewer.mjs', '/agy-highlight.mjs', '/agy-models.mjs', '/agy-usage.mjs', '/agy-select.mjs', '/agy-queue.mjs', '/markdown-it.mjs', '/agy.css', '/app.js', '/style.css', '/console.css', '/keyboard.mjs', '/scrollback.mjs']) {
    const response = await request(handler, url);
    assert.equal(response.status, 200);
    assert.ok(response.body.length > 100);
    assert.match(response.headers['Content-Security-Policy'], /frame-ancestors 'none'/);
  }
  for (const url of ['/.env', '/../client/main.cjs', '/node_modules/ws/package.json']) assert.equal((await request(handler, url)).status, 404);
  for (const [url, mime] of [['/logo.svg', 'image/svg+xml'], ['/logo.png', 'image/png']]) {
    const response = await request(handler, url);
    assert.equal(response.status, 200);
    assert.equal(response.headers['Content-Type'], mime);
  }
  for (const url of ['/agy-file-transfer.mjs', '/agy-file-preview.mjs', '/agy-pdf-preview.mjs', '/shared/file-types.mjs',
    '/pdfjs/pdf.min.mjs', '/pdfjs/pdf.worker.min.mjs', '/pdfjs/standard_fonts/FoxitSerif.pfb', '/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap',
    '/pdfjs/wasm/openjpeg.wasm', '/pdfjs/wasm/openjpeg_nowasm_fallback.js', '/pdfjs/iccs/CGATS001Compat-v2-micro.icc']) {
    const response = await request(handler, url);
    assert.equal(response.status, 200, url);
    assert.ok(response.body.length > 100, url);
  }
  assert.equal((await request(handler, '/pdfjs/package.json')).status, 404);
  assert.equal((await request(handler, '/pdfjs/../.env')).status, 404);
  const csp = (await request(handler, '/agy')).headers['Content-Security-Policy'];
  assert.match(csp, /img-src 'self' blob:/);
  assert.match(csp, /worker-src 'self'/);
  assert.doesNotMatch(csp, /'unsafe-inline'|'unsafe-eval'/);
  const frame = await request(handler, '/file-frame');
  assert.equal(frame.status, 200);
  assert.match(frame.body, /file-frame\.js/);
  const frameCsp = frame.headers['Content-Security-Policy'];
  assert.match(frameCsp, /sandbox allow-scripts; default-src 'none'; script-src 'self'/);
  assert.match(frameCsp, /style-src 'unsafe-inline'/);
  assert.doesNotMatch(frameCsp, /allow-same-origin|connect-src|frame-src|https:/);
  assert.equal((await request(handler, '/file-frame.js')).status, 200);
});

test('live reload is available only on development pages and uses their asset version', async () => {
  const options = { files: await loadAssets() };
  const normal = createHandler(options);
  const dev = createHandler({ ...options, dev: true });
  for (const route of ['/__dev/version', '/__dev/reload.js']) {
    assert.equal((await request(normal, route)).status, 404);
  }
  assert.doesNotMatch((await request(normal, '/')).body, /__dev/);
  const version = (await request(dev, '/__dev/version')).body;
  assert.match(version, /^[a-f0-9]{64}$/);
  assert.ok((await request(dev, '/')).body.includes(`data-version="${version}"`));
  assert.ok((await request(dev, '/agy')).body.includes(`data-version="${version}"`));
  assert.doesNotMatch((await request(normal, '/agy')).body, /__dev/);
  assert.match((await request(dev, '/__dev/reload.js')).body, /location\.reload/);
  assert.equal((await request(dev, '/.env')).status, 404);
});
