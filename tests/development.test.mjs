import assert from 'node:assert/strict';
import { createServer as createHttpServer, IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { createServer, isFileServingAllowed } from 'vite';
import { createWebDevelopment } from '../scripts/dev-web.ts';
import { createDesktopDevelopment } from '../scripts/dev-desktop.ts';
import { createHandler } from '../server/http.ts';

// Exercise the real HTML/TSX transform pipeline without opening a port or
// generating release bundles. Background dependency scans are unnecessary here.
// Keep Vite's dependency cache out of node_modules/.vite: a running dev server
// reads it, and rewriting it there breaks that server's pages with 504s.
const offlineOptions = {
  cacheDir: join(tmpdir(), 'remote-ssh-vite-test'),
  server: { watch: null, preTransformRequests: false },
  optimizeDeps: { noDiscovery: true, exclude: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
};

async function memoryRequest(handler, url, headers = {}) {
  const chunks = [];
  // Use Node's actual HTTP request/response objects with an in-memory socket;
  // Vite's middleware, base rewriting, and filesystem guard run normally.
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } });
  const request = new IncomingMessage(socket);
  request.url = url; request.method = 'GET'; request.headers = { host: 'localhost:8787', ...headers };
  request.httpVersion = '1.1'; request.httpVersionMajor = 1; request.httpVersionMinor = 1;
  const response = new ServerResponse(request);
  response.assignSocket(socket);
  const done = new Promise((resolve, reject) => { response.once('finish', resolve); response.once('error', reject); });
  try {
    await handler(request, response);
    await done;
    return { status: response.statusCode, text: Buffer.concat(chunks).toString() };
  } finally { socket.destroy(); }
}

test('Web development transforms source with Fast Refresh and confines HMR and filesystem access', async t => {
  const http = createHttpServer();
  let vite;
  const frontend = await createWebDevelopment(http, '', {
    async createServer(config) {
      vite = await createServer({ ...config, ...offlineOptions, server: { ...config.server, ...offlineOptions.server } });
      return vite;
    },
  });
  t.after(() => frontend.close());
  assert.equal(http.listening, false);
  assert.equal(vite.httpServer, null);
  const html = await frontend.renderIndex('/agents/mac/codex/session');
  assert.match(html, /\/workspace\/@vite\/client/);
  assert.match(html, /\/workspace\/@react-refresh/);
  assert.match(html, /\/workspace\/main\.tsx/);
  // transformRequest receives the URL after Vite's base middleware strips
  // /workspace; browsers still receive the prefixed module URLs above.
  const transformed = await vite.transformRequest('/terminal/Screen.tsx');
  assert.match(transformed.code, /Refresh|react-refresh/);
  const client = await vite.transformRequest('/@vite/client');
  assert.match(client.code, /\/workspace\/__hmr/);
  const handler = createHandler({ files: null, frontend });
  assert.match(html, /href="\/workspace\/startup\.css"/);
  const startup = await memoryRequest(handler, '/workspace/startup.css', { accept: 'text/css,*/*;q=0.1' });
  assert.equal(startup.status, 200);
  assert.match(startup.text, /text\/css/);
  for (const rule of ['--workspace-css-ready', '#root:not([hidden])', '.ld-switcher', '#web-startup:not([hidden])']) {
    assert.ok(startup.text.includes(rule), rule);
  }
  for (const path of ['/workspace/main.tsx', '/workspace/@vite/client', '/workspace/@react-refresh']) {
    const response = await memoryRequest(handler, path);
    assert.equal(response.status, 200, response.text);
    assert.match(response.text, /javascript/);
  }
  for (const file of ['.env', '.client-data/config.json', 'client/main.ts']) {
    const response = await memoryRequest(handler, '/workspace/@fs/' + resolve(file));
    assert.ok([403, 404].includes(response.status), `${file}: ${response.status}`);
  }
  assert.equal((await memoryRequest(handler, '/workspace/file-frame')).status, 404);
  for (const protocol of ['vite-hmr', 'vite-ping']) {
    assert.equal(frontend.acceptsUpgrade({ url: '/workspace/__hmr?token=example', headers: { 'sec-websocket-protocol': protocol } }), true);
    assert.equal(frontend.acceptsUpgrade({ url: '/connect/web', headers: { 'sec-websocket-protocol': protocol } }), false);
  }
  assert.equal(frontend.acceptsUpgrade({ url: '/workspace/__hmr', headers: {} }), false);
  for (const file of ['.env', '.client-data/config.json', 'client/main.ts', 'server/auth.ts', '../outside.ts']) {
    assert.equal(isFileServingAllowed('/@fs/' + resolve(file), vite), false, file);
  }
  assert.equal(isFileServingAllowed('/@fs/' + resolve('shared/agents.ts'), vite), true);

  const plugin = vite.config.plugins.find(plugin => plugin.name === 'standalone-assets-reload');
  const sent = [];
  const server = { ws: { send: payload => sent.push(payload) } };
  for (const file of ['web/style.css', 'web/file-frame.ts', 'frontend/style.css']) {
    await plugin.handleHotUpdate({ file: resolve(file), modules: [], server });
  }
  assert.deepEqual(sent, Array.from({ length: 3 }, () => ({ type: 'full-reload' })));
  await plugin.handleHotUpdate({ file: resolve('frontend/terminal/Screen.tsx'), modules: [{}], server });
  assert.equal(sent.length, 3);
});

test('desktop dev HTML permits Fast Refresh, while the release template retains its strict policy', async t => {
  const vite = await createServer({ ...offlineOptions, mode: 'desktop', base: '/', server: { ...offlineOptions.server, middlewareMode: true, ws: false } });
  t.after(() => vite.close());
  const source = await readFile(new URL('../frontend/desktop.html', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /unsafe-inline|ws:\/\//);
  const html = await vite.transformIndexHtml('/desktop.html', source);
  assert.match(html, /@react-refresh/);
  assert.match(html, /script-src 'self' 'unsafe-inline'/);
  assert.match(html, /connect-src 'self' ws:\/\/127\.0\.0\.1:\*/);
  const transformed = await vite.transformRequest('/desktop/DesktopView.tsx');
  assert.match(transformed.code, /Refresh|react-refresh/);
});

test('desktop preparation compiles preload before serving or launching and closes after readiness', async () => {
  const events = [];
  const fake = {
    async build(options) { events.push('preload'); assert.equal(options.outfile, 'dist/dev/preload.cjs'); assert.equal(options.format, 'cjs'); assert.deepEqual(options.external, ['electron']); },
    async createServer(options) {
      events.push('server'); assert.equal(options.server.host, '127.0.0.1');
      return { async listen() { events.push('ready'); }, httpServer: { address: () => ({ port: 54321 }) }, async close() { events.push('close'); } };
    },
  };
  const dev = await createDesktopDevelopment(fake);
  assert.deepEqual(events, ['preload', 'server', 'ready']);
  assert.equal(dev.pageUrl, 'http://127.0.0.1:54321/desktop.html');
  await dev.close();
  assert.equal(events.at(-1), 'close');
});

test('desktop preparation fails explicitly and releases Vite on startup failures', async () => {
  let closed = false;
  await assert.rejects(createDesktopDevelopment({
    async build() { throw new Error('preload syntax error'); },
    async createServer() { assert.fail('must not serve after failed preload compilation'); },
  }), /preload syntax error/);
  await assert.rejects(createDesktopDevelopment({
    async build() {},
    async createServer() { return { async listen() { throw new Error('listen failed'); }, async close() { closed = true; } }; },
  }), /listen failed/);
  assert.equal(closed, true);
});
