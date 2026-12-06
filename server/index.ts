import type { Duplex } from 'node:stream';
import type WebSocket from 'ws';
const alive = new WeakMap<WebSocket, boolean>();
import { errorMessage } from '../shared/errors.ts';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import { AttemptGuard, ClientAuth } from './auth.ts';
import { Relay } from './relay.ts';
import { DeviceConflictError, DeviceRegistry } from './registry.ts';
import { authorizeUpgrade, createHandler, loadAssets } from './http.ts';
import { MAX_FRAME_BYTES, parseMessage, requireId } from '../shared/protocol.ts';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是 1–65535');
const publicOrigin = process.env.PUBLIC_ORIGIN || '';
if (publicOrigin && (new URL(publicOrigin).origin !== publicOrigin || !publicOrigin.startsWith('https://'))) {
  throw new Error('PUBLIC_ORIGIN 必须是 HTTPS origin，不能含路径或末尾斜杠');
}
const auth = new ClientAuth(process.env.CLIENT_TOKEN);
if (process.env.WEB_TOKEN) console.warn('WEB_TOKEN 已不再使用：Web 端改用各设备的设备 ID 和访问密码，可从 .env 删除。');
// Device ID ownership survives restarts so a reconnecting Client keeps its ID
// and another installation cannot take it over while the owner is offline.
const registry = await DeviceRegistry.open(path.resolve(process.env.SERVER_DATA_DIR || '.server-data', 'devices.json'));
const guard = new AttemptGuard();
// Behind a reverse proxy every socket comes from the proxy. Only with TRUST_PROXY=1
// is the address the proxy appended (the last X-Forwarded-For entry) used instead;
// without a proxy that header is whatever the client chose to send.
const trustProxy = process.env.TRUST_PROXY === '1';
function clientIp(request: import('node:http').IncomingMessage) {
  const direct = request.socket.remoteAddress || 'unknown';
  if (!trustProxy) return direct;
  const header = request.headers['x-forwarded-for'];
  const last = (Array.isArray(header) ? header.join(',') : header || '').split(',').map(part => part.trim()).filter(Boolean).at(-1);
  return last && last.length <= 64 && /^[\d.:a-fA-F]+$/.test(last) ? last : direct;
}
const relay = new Relay({ registry, guard });
const dev = typeof __SERVER_BUILD__ === 'undefined' && process.argv.includes('--dev');
const server = createServer();
// Guard the import directly: the bundler must remove Vite's side effects,
// rather than merely setting the runtime dev flag to false.
const frontend = typeof __SERVER_BUILD__ === 'undefined' && dev ? await (await import('../scripts/dev-web.ts')).createWebDevelopment(server, publicOrigin) : undefined;
server.on('request', createHandler({ files: dev ? null : await loadAssets(), publicOrigin, frontend }));
server.requestTimeout = 10_000;
server.headersTimeout = 10_000;
const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });

function reject(socket: Duplex, status: number, message: string) {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

server.on('upgrade', (request, socket, head) => {
  // Vite owns only its explicit HMR endpoint; relay authentication remains intact.
  if (frontend?.acceptsUpgrade(request)) return;
  if (sockets.clients.size >= 128) return reject(socket, 503, 'Unavailable');
  const authorization = authorizeUpgrade(request, auth, publicOrigin);
  if (authorization.status) return reject(socket, authorization.status, 'Rejected');
  const { role } = authorization;
  const ip = clientIp(request);
  sockets.handleUpgrade(request, socket, head, ws => {
    alive.set(ws, true);
    ws.on('pong', () => { alive.set(ws, true); });
    ws.on('error', error => console.warn('WebSocket error:', errorMessage(error)));
    let device: ReturnType<Relay['addDevice']> | null = null, viewer: ReturnType<Relay['addViewer']> | null = null;
    const helloTimer = setTimeout(() => { if (role === 'client' && !device) ws.close(1008, '需要设备信息'); }, 5000);
    try {
      if (role === 'web') viewer = relay.addViewer(ws, ip);
    } catch (error) { ws.close(1008, errorMessage(error)); }
    // A failed Web request is answered with its own result type, so the page can
    // settle the matching pending call instead of waiting for a timeout.
    const failViewer = (raw: string, error: unknown) => {
      let requestId = null, responseType = 'input-result';
      try {
        const message = parseMessage(raw);
        const responses: Record<string, string> = { input: 'input-result', scrollback: 'scrollback-result', scroll: 'scroll-result', 'agy-call': 'agy-result', 'agent-call': 'agent-result' };
        if (Object.hasOwn(responses, message.type)) {
          requestId = requireId(message.requestId);
          responseType = responses[message.type];
        }
      } catch { /* A malformed envelope cannot safely correlate an input response. */ }
      relay.send(ws, requestId ? { type: responseType, requestId, error: errorMessage(error) } : { type: 'error', error: errorMessage(error) });
    };
    ws.on('message', (raw, binary) => {
      try {
        if (binary) throw new Error('仅支持 JSON 消息');
        if (viewer) {
          const text = raw.toString();
          // Password checks are asynchronous, and so is anything queued behind one.
          relay.handleViewer(viewer, text)?.catch(error => failViewer(text, error));
        } else if (role === 'client') {
          if (!device) {
            const hello = parseMessage(raw.toString());
            if (hello.type !== 'hello') throw new Error('第一条消息必须是 hello');
            device = relay.addDevice(ws, hello);
            clearTimeout(helloTimer);
          } else relay.handleDevice(device, raw.toString());
        }
      } catch (error) {
        if (viewer) failViewer(raw.toString(), error);
        // 4009 tells the Client to generate a new device ID; the reason must stay under 123 bytes.
        else if (error instanceof DeviceConflictError) ws.close(4009, 'device id conflict');
        else ws.close(1008, errorMessage(error).slice(0, 35));
      }
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (device) relay.removeDevice(device);
      if (viewer) relay.removeViewer(viewer);
    });
  });
});

const heartbeat = setInterval(() => {
  guard.prune();
  for (const socket of sockets.clients) {
    if (!alive.get(socket)) { socket.terminate(); continue; }
    alive.set(socket, false);
    socket.ping();
  }
}, 30_000);

server.on('error', error => { console.error(errorMessage(error)); process.exit(1); });
server.listen(port, host, () => {
  console.log(`LinkDeck Server: http://${host}:${port}`);
  process.send?.('ready');
});
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(heartbeat);
  relay.close();
  await registry.flush();
  sockets.close();
  await frontend?.close();
  server.close();
  server.closeIdleConnections?.();
  setTimeout(() => { for (const socket of sockets.clients) socket.terminate(); server.closeAllConnections(); }, 1500).unref();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  shutdown().catch(error => { console.error(errorMessage(error)); process.exit(1); });
});
