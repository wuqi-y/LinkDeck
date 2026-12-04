import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { Auth } from '../server/auth.ts';
import { createHandler, loadAssets } from '../server/http.ts';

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

async function builtFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'remote-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'index.html'), '<!doctype html><html><head><title>React fixture</title></head><body><div id="root"></div><script src="/workspace/app.js"></script></body></html>');
  return pathToFileURL(dir + '/');
}

test('only enumerated assets resolve and arbitrary host files are inaccessible', async t => {
  const files = await loadAssets(await builtFixture(t));
  const handler = createHandler({ auth: new Auth({ clientToken: 'c'.repeat(43), webToken }), relay: { viewers: new Set() }, files });
  for (const url of ['/', '/agy', '/codex', '/agents', '/agy.css', '/style.css', '/console.css', '/workspace.css', '/codex.css', '/file-viewer.css']) {
    const response = await request(handler, url);
    assert.equal(response.status, 200);
    assert.ok(response.body.length > 100);
    assert.match(response.headers['Content-Security-Policy'], /frame-ancestors 'none'/);
  }
  for (const url of ['/.env', '/../client/main.ts', '/../client/main.mjs', '/node_modules/ws/package.json']) assert.equal((await request(handler, url)).status, 404);
  for (const [url, mime] of [['/logo.svg', 'image/svg+xml'], ['/logo.png', 'image/png']]) {
    const response = await request(handler, url);
    assert.equal(response.status, 200);
    assert.equal(response.headers['Content-Type'], mime);
  }
  for (const url of ['/pdfjs/pdf.worker.min.mjs', '/pdfjs/standard_fonts/FoxitSerif.pfb', '/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap',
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

test('development serves source pages and middleware without a build; production remains isolated', async () => {
  const calls = [];
  const frontend = {
    async renderIndex(url) { calls.push(url); return '<script type="module" src="/workspace/@vite/client"></script><div id="root"></div>'; },
    middleware(req, res, next) {
      if (req.url === '/workspace/main.tsx') { res.writeHead(200); res.end('transformed source'); }
      else if (req.url === '/workspace/broken.tsx') next(new Error('transform failed'));
      else next();
    },
  };
  const normal = createHandler({ files: new Map() });
  const dev = createHandler({ files: null, frontend });
  for (const route of ['/__dev/version', '/__dev/reload.js']) {
    assert.equal((await request(normal, route)).status, 404);
    assert.equal((await request(dev, route)).status, 404);
  }
  for (const url of ['/', '/agy?device=mac', '/codex/mac/chat', '/agents/mac/codex/chat', '/workspace/index.html']) {
    const response = await request(dev, url);
    assert.equal(response.status, 200);
    assert.match(response.body, /@vite\/client/);
    assert.match(response.headers['Content-Security-Policy'], /script-src [^;]*'unsafe-inline'/);
  }
  assert.deepEqual(calls, ['/', '/agy?device=mac', '/codex/mac/chat', '/agents/mac/codex/chat', '/workspace/index.html']);
  assert.equal((await request(dev, '/workspace/main.tsx')).body, 'transformed source');
  assert.equal((await request(dev, '/workspace/broken.tsx')).status, 500);
  assert.equal((await request(dev, '/workspace/missing.tsx')).status, 404);
  assert.equal((await request(dev, '/style.css')).status, 200);
  assert.equal((await request(dev, '/workspace/logo.svg')).status, 200);
  assert.equal((await request(normal, '/workspace/main.tsx')).status, 404);
  assert.doesNotMatch((await request(normal, '/')).headers['Content-Security-Policy'], /'unsafe-inline'/);
  assert.equal((await request(dev, '/file-frame')).headers['Content-Security-Policy'], (await request(createHandler({ files: await loadAssets() }), '/file-frame')).headers['Content-Security-Policy']);
  assert.equal((await request(dev, '/.env')).status, 404);
});

test('React routes serve the same entry on deep links and report missing builds explicitly', async () => {
  const missing = createHandler({ files: new Map() });
  for (const path of ['/', '/agy', '/codex', '/codex/mac/chat', '/agents', '/agents/mac/codex/chat']) assert.equal((await request(missing, path)).status, 503);
  const unavailable = await request(missing, '/agents');
  assert.equal(unavailable.status, 503);
  assert.match(unavailable.body, /npm run build/);
  const files = new Map([
    ['/workspace/index.html', { type: 'text/html; charset=utf-8', body: Buffer.from('<div id="root"></div>') }],
    ['/workspace/assets/app.js', { type: 'text/javascript', body: Buffer.from('export const ready = true;') }],
  ]);
  const handler = createHandler({ files });
  assert.equal((await request(handler, '/codex/mac/chat')).body, '<div id="root"></div>');
  assert.equal((await request(handler, '/agents/mac/codex/chat')).body, '<div id="root"></div>');
  assert.equal((await request(handler, '/workspace/assets/app.js')).status, 200);
  for (const path of ['/workspace/../.env', '/workspace/.vite/manifest.json', '/workspace/assets/missing.js']) assert.equal((await request(handler, path)).status, 404);
  assert.doesNotMatch((await request(handler, '/agents')).headers['Content-Security-Policy'], /'unsafe-inline'|'unsafe-eval'/);
});
