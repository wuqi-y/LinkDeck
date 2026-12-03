import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tokenMatches } from './auth.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/agy', ['agy.html', 'text/html; charset=utf-8']],
  ['/agy.js', ['agy.js', 'text/javascript; charset=utf-8']],
  ['/agy-tree.mjs', ['agy-tree.mjs', 'text/javascript; charset=utf-8']],
  ['/agy-timeline.mjs', ['agy-timeline.mjs', 'text/javascript; charset=utf-8']],
  ['/agy-file-viewer.mjs', ['agy-file-viewer.mjs', 'text/javascript; charset=utf-8']],
  ['/agy-file-transfer.mjs', ['agy-file-transfer.mjs', 'text/javascript; charset=utf-8']],
  ['/agy-file-preview.mjs', ['agy-file-preview.mjs', 'text/javascript; charset=utf-8']],
  ['/agy-pdf-preview.mjs', ['agy-pdf-preview.mjs', 'text/javascript; charset=utf-8']],
  ['/shared/file-types.mjs', ['../shared/file-types.mjs', 'text/javascript; charset=utf-8']],
  ['/file-frame', ['file-frame.html', 'text/html; charset=utf-8']],
  ['/file-frame.js', ['file-frame.js', 'text/javascript; charset=utf-8']],
  ['/pdfjs/pdf.min.mjs', [import.meta.resolve('pdfjs-dist/legacy/build/pdf.min.mjs'), 'text/javascript; charset=utf-8']],
  ['/pdfjs/pdf.worker.min.mjs', [import.meta.resolve('pdfjs-dist/legacy/build/pdf.worker.min.mjs'), 'text/javascript; charset=utf-8']],
  ['/agy-highlight.mjs', ['agy-highlight.mjs', 'text/javascript; charset=utf-8']],
  ['/agy-models.mjs', ['agy-models.mjs', 'text/javascript; charset=utf-8']],
  ['/agy-usage.mjs', ['agy-usage.mjs', 'text/javascript; charset=utf-8']],
  ['/agy-select.mjs', ['agy-select.mjs', 'text/javascript; charset=utf-8']],
  ['/agy-queue.mjs', ['agy-queue.mjs', 'text/javascript; charset=utf-8']],
  ['/markdown-it.mjs', [import.meta.resolve('markdown-it/browser'), 'text/javascript; charset=utf-8']],
  ['/agy.css', ['agy.css', 'text/css; charset=utf-8']],
  ['/plugin-panel.mjs', ['plugin-panel.mjs', 'text/javascript; charset=utf-8']],
  ['/plugin-frame', ['plugin-frame.html', 'text/html; charset=utf-8']],
  ['/logo.svg', ['logo.svg', 'image/svg+xml']],
  ['/logo.png', ['logo.png', 'image/png']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/keyboard.mjs', ['keyboard.mjs', 'text/javascript; charset=utf-8']],
  ['/scrollback.mjs', ['scrollback.mjs', 'text/javascript; charset=utf-8']],
  ['/console.css', ['console.css', 'text/css; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
]);

// Only packaged PDF assets are exposed. Never map arbitrary request paths to
// node_modules or host files; all routes are enumerated at startup.
const pdfRoot = new URL('../', import.meta.resolve('pdfjs-dist/build/pdf.min.mjs'));
for (const directory of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  const base = new URL(directory + '/', pdfRoot);
  for (const entry of await readdir(base, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:bcmap|pfb|ttf|wasm|icc)$/.test(entry.name) && !['openjpeg_nowasm_fallback.js', 'jbig2_nowasm_fallback.js'].includes(entry.name)) continue;
    assets.set(`/pdfjs/${directory}/${entry.name}`, [new URL(entry.name, base).href,
      entry.name.endsWith('.js') ? 'text/javascript; charset=utf-8' : entry.name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream']);
  }
}

async function readAsset([file, type]) {
  return { type, body: await readFile(new URL(file, new URL('../web/', import.meta.url))) };
}

export async function loadAssets() {
  return new Map(await Promise.all([...assets].map(async ([route, asset]) => [route, await readAsset(asset)])));
}

export function requestOrigin(request, publicOrigin) {
  return publicOrigin || `${request.socket.encrypted ? 'https' : 'http'}://${request.headers.host}`;
}

export function sameOrigin(request, publicOrigin) {
  return request.headers.origin === requestOrigin(request, publicOrigin);
}

export function authorizeUpgrade(request, auth, publicOrigin) {
  let path;
  try { path = new URL(request.url, 'http://localhost').pathname; }
  catch { return { status: 400 }; }
  if (path === '/connect/client') {
    return tokenMatches(request.headers.authorization, `Bearer ${auth.clientToken}`) ? { role: 'client' } : { status: 401 };
  }
  if (path !== '/connect/web') return { status: 404 };
  const authId = auth.read(request.headers.cookie);
  return authId && sameOrigin(request, publicOrigin) ? { role: 'web', authId } : { status: 401 };
}

export function reply(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('需要 JSON 请求');
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) throw new Error('请求过大');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('JSON 格式无效');
  return body;
}

// Hash the same asset snapshot served with the page so a save during initial load is detected.
async function developmentAsset(path) {
  if (!['/', '/agy', '/__dev/version'].includes(path)) return readAsset(assets.get(path));
  // Dependency fonts/workers are immutable during editing. Do not reread the
  // whole PDF distribution for every development resource/version request.
  const editable = [...assets].filter(([route]) => !route.startsWith('/pdfjs/'));
  const files = new Map(await Promise.all(editable.map(async ([route, asset]) => [route, await readAsset(asset)])));
  const hash = createHash('sha256');
  for (const { body } of files.values()) hash.update(body).update('\0');
  const version = hash.digest('hex');
  if (path === '/__dev/version') return { type: 'text/plain', body: version };
  const { type, body } = files.get(path);
  const script = `<script defer src="/__dev/reload.js" data-version="${version}"></script>`;
  return { type, body: body.toString().replace('</head>', script + '</head>') };
}

export function createHandler({ auth, relay, files, publicOrigin = '', dev = false }) {
  return async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    try {
      const websocketOrigin = new URL(requestOrigin(request, publicOrigin));
      websocketOrigin.protocol = websocketOrigin.protocol === 'https:' ? 'wss:' : 'ws:';
      // Spell out the socket origin for browsers that do not map CSP 'self' to ws(s).
      response.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; connect-src 'self' ${websocketOrigin.origin}; img-src 'self' blob:; media-src blob:; font-src 'self' blob: data:; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
      const path = new URL(request.url, 'http://localhost').pathname;
      if (path === '/plugin-frame') {
        response.setHeader('X-Frame-Options', 'SAMEORIGIN');
        response.setHeader('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
      }
      if (path === '/file-frame') {
        response.setHeader('X-Frame-Options', 'SAMEORIGIN');
        response.setHeader('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
      }
      if (request.method === 'GET' && path === '/healthz') return reply(response, 200, { ok: true });
      if (request.method === 'GET' && path === '/api/session') {
        return reply(response, 200, { authenticated: Boolean(auth.read(request.headers.cookie)) });
      }
      if (request.method === 'POST' && ['/api/login', '/api/logout'].includes(path)) {
        if (!sameOrigin(request, publicOrigin)) return reply(response, 403, { error: '来源不允许' });
        const secure = requestOrigin(request, publicOrigin).startsWith('https:') ? '; Secure' : '';
        if (path === '/api/login') {
          const { token } = await readJson(request);
          const result = auth.login(token, request.socket.remoteAddress || 'unknown');
          if (result.error) return reply(response, result.status, { error: result.error });
          response.setHeader('Set-Cookie', `remote_session=${result.id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(auth.ttl / 1000)}${secure}`);
          return reply(response, 200, { ok: true });
        }
        const id = auth.read(request.headers.cookie);
        if (id) {
          auth.logout(id);
          for (const viewer of relay.viewers) if (viewer.authId === id) viewer.socket.close(4001, '已退出登录');
        }
        response.setHeader('Set-Cookie', `remote_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
        return reply(response, 200, { ok: true });
      }
      if (dev && request.method === 'GET' && path === '/__dev/reload.js') {
        const body = await readFile(new URL('../scripts/web-reload.js', import.meta.url));
        response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        return response.end(body);
      }
      if (request.method === 'GET' && (dev ? assets.has(path) || path === '/__dev/version' : files.has(path))) {
        const { body, type } = dev ? await developmentAsset(path) : files.get(path);
        response.writeHead(200, { 'Content-Type': type });
        response.end(body);
        return;
      }
      reply(response, 404, { error: '未找到资源' });
    } catch (error) {
      reply(response, 400, { error: error.message });
    }
  };
}
