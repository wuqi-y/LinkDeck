import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

// Import the real deployed entry with native Node and no TS loader. Replacing
// listen prevents this smoke test from starting any actual service or port.
let server;
http.Server.prototype.listen = function () { server = this; return this; };
process.env.CLIENT_TOKEN = 'c'.repeat(43);
process.env.WEB_TOKEN = 'w'.repeat(43);
process.env.PUBLIC_ORIGIN = 'https://terminal.example';
process.env.PORT = '8787';
const root = process.argv[2];
await import(pathToFileURL(join(root, 'dist/server/index.mjs')).href);
assert.ok(server);
assert.equal(server.listening, false);

async function request(url, method = 'GET', body, cookie) {
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  Object.assign(req, { url, method, headers: { host: 'terminal.example', origin: 'https://terminal.example', 'content-type': 'application/json', cookie }, socket: { remoteAddress: '127.0.0.1' } });
  const response = { headers: {}, setHeader(key, value) { this.headers[key] = value; }, writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); }, end(body) { this.body = body.toString(); } };
  for (const listener of server.listeners('request')) await listener(req, response);
  return response;
}

try {
  assert.equal((await request('/healthz')).status, 200);
  for (const path of ['/', '/agy', '/agents/mac/codex/session']) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.match(response.body, /\/workspace\/assets\/.*\.js/);
    assert.doesNotMatch(response.body, /@vite|@react-refresh|\.tsx/);
    assert.doesNotMatch(response.headers['Content-Security-Policy'], /'unsafe-inline'/);
    for (const url of response.body.matchAll(/(?:src|href)="(\/workspace\/[^"#]+)"/g)) {
      assert.equal((await request(url[1])).status, 200, url[1]);
    }
  }
  for (const path of ['/logo.svg', '/logo.png', '/console.css', '/style.css', '/agy.css', '/workspace.css', '/file-viewer.css',
    '/file-frame', '/file-frame.js', '/plugin-frame', '/plugin-frame.js', '/pdfjs/pdf.worker.min.mjs',
    '/pdfjs/standard_fonts/FoxitSerif.pfb', '/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap', '/pdfjs/wasm/openjpeg.wasm']) {
    const response = await request(path);
    assert.equal(response.status, 200, path); assert.ok(response.body.length > 0, path);
  }
  assert.match((await request('/file-frame')).headers['Content-Security-Policy'], /sandbox allow-scripts/);
  for (const path of ['/.env', '/manifest.json', '/server/index.mjs', '/workspace/.vite/manifest.json', '/workspace/@vite/client']) {
    assert.equal((await request(path)).status, 404, path);
  }
  const login = await request('/api/login', 'POST', { token: process.env.WEB_TOKEN });
  assert.equal(login.status, 200);
  const cookie = login.headers['Set-Cookie'];
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  assert.equal(JSON.parse((await request('/api/session', 'GET', undefined, cookie)).body).authenticated, true);
  await request('/api/logout', 'POST', {}, cookie);
  assert.equal(JSON.parse((await request('/api/session', 'GET', undefined, cookie)).body).authenticated, false);
  console.log('Release routes, assets, sandbox CSP and authentication passed without source files or open ports.');
} finally {
  process.emit('SIGTERM');
}
