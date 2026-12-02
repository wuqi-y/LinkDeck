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
  for (const url of ['/', '/app.js', '/style.css', '/console.css', '/keyboard.mjs', '/scrollback.mjs']) {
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
  assert.match((await request(dev, '/__dev/reload.js')).body, /location\.reload/);
  assert.equal((await request(dev, '/.env')).status, 404);
});
