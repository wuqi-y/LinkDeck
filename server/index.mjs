import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { Auth } from './auth.mjs';
import { Relay } from './relay.mjs';
import { authorizeUpgrade, createHandler, loadAssets } from './http.mjs';
import { MAX_FRAME_BYTES, parseMessage, requireId } from '../shared/protocol.mjs';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是 1–65535');
const publicOrigin = process.env.PUBLIC_ORIGIN || '';
if (publicOrigin && (new URL(publicOrigin).origin !== publicOrigin || !publicOrigin.startsWith('https://'))) {
  throw new Error('PUBLIC_ORIGIN 必须是 HTTPS origin，不能含路径或末尾斜杠');
}
const auth = new Auth({ clientToken: process.env.CLIENT_TOKEN, webToken: process.env.WEB_TOKEN });
const relay = new Relay();
const dev = process.argv.includes('--dev');
const server = createServer(createHandler({ auth, relay, files: dev ? null : await loadAssets(), publicOrigin, dev }));
server.requestTimeout = 10_000;
server.headersTimeout = 10_000;
const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });

function reject(socket, status, message) {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

server.on('upgrade', (request, socket, head) => {
  if (sockets.clients.size >= 64) return reject(socket, 503, 'Unavailable');
  const authorization = authorizeUpgrade(request, auth, publicOrigin);
  if (authorization.status) return reject(socket, authorization.status, 'Rejected');
  const { role, authId } = authorization;
  sockets.handleUpgrade(request, socket, head, ws => {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', error => console.warn('WebSocket error:', error.message));
    let device = null, viewer = null;
    const helloTimer = setTimeout(() => { if (role === 'client' && !device) ws.close(1008, '需要设备信息'); }, 5000);
    try {
      if (role === 'web') viewer = relay.addViewer(ws, authId);
    } catch (error) { ws.close(1008, error.message); }
    ws.on('message', (raw, binary) => {
      try {
        if (binary) throw new Error('仅支持 JSON 消息');
        if (viewer) {
          if (!auth.valid(authId)) { ws.close(4001, '登录已过期'); return; }
          relay.handleViewer(viewer, raw.toString());
        } else if (role === 'client') {
          if (!device) {
            const hello = parseMessage(raw.toString());
            if (hello.type !== 'hello') throw new Error('第一条消息必须是 hello');
            device = relay.addDevice(ws, hello);
            clearTimeout(helloTimer);
          } else relay.handleDevice(device, raw.toString());
        }
      } catch (error) {
        if (viewer) {
          let requestId = null, responseType = 'input-result';
          try {
            const message = parseMessage(raw.toString());
            if (['input', 'agy-call'].includes(message.type)) {
              requestId = requireId(message.requestId);
              if (message.type === 'agy-call') responseType = 'agy-result';
            }
          } catch { /* A malformed envelope cannot safely correlate an input response. */ }
          relay.send(ws, requestId ? { type: responseType, requestId, error: error.message } : { type: 'error', error: error.message });
        }
        else ws.close(1008, error.message.slice(0, 35));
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
  auth.prune();
  for (const viewer of relay.viewers) if (!auth.valid(viewer.authId)) viewer.socket.close(4001, '登录已过期');
  for (const socket of sockets.clients) {
    if (!socket.alive) { socket.terminate(); continue; }
    socket.alive = false;
    socket.ping();
  }
}, 30_000);

server.on('error', error => { console.error(error.message); process.exit(1); });
server.listen(port, host, () => {
  console.log(`Remote SSH Server: http://${host}:${port}`);
  process.send?.('ready');
});
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(heartbeat);
  relay.close();
  sockets.close();
  server.close();
  server.closeIdleConnections?.();
  setTimeout(() => { for (const socket of sockets.clients) socket.terminate(); server.closeAllConnections(); }, 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
