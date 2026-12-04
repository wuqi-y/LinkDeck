import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Auth } from './auth.ts';
import type { Relay } from './relay.ts';
interface Asset { body: Buffer | string; type: string }
import { errorMessage } from '../shared/errors.ts';
import { tokenMatches } from './auth.ts';
import { workspaceAssets } from './workspace-assets.ts';
import { assets, readAsset, loadStaticAssets } from './assets.ts';

export async function loadAssets(root?: URL) {
  const files = await loadStaticAssets();
  for (const [route, asset] of await workspaceAssets(root)) files.set(route, asset);
  return files;
}

export function requestOrigin(request: IncomingMessage, publicOrigin: string) {
  return publicOrigin || `${('encrypted' in request.socket && request.socket.encrypted) ? 'https' : 'http'}://${request.headers.host}`;
}

export function sameOrigin(request: IncomingMessage, publicOrigin: string) {
  return request.headers.origin === requestOrigin(request, publicOrigin);
}

export function authorizeUpgrade(request: IncomingMessage, auth: Auth, publicOrigin: string): { role: 'client' | 'web'; authId?: string; status?: never } | { status: number; role?: never; authId?: never } {
  let path;
  try { path = new URL(request.url || '/', 'http://localhost').pathname; }
  catch { return { status: 400 }; }
  if (path === '/connect/client') {
    return tokenMatches(request.headers.authorization, `Bearer ${auth.clientToken}`) ? { role: 'client' } : { status: 401 };
  }
  if (path !== '/connect/web') return { status: 404 };
  const authId = auth.read(request.headers.cookie);
  return authId && sameOrigin(request, publicOrigin) ? { role: 'web', authId } : { status: 401 };
}

export function reply(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readJson(request: IncomingMessage) {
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

export interface DevelopmentFrontend {
  middleware(request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void): void;
  renderIndex(url: string): Promise<string>;
  acceptsUpgrade(request: IncomingMessage): boolean;
}

export function createHandler({ auth, relay, files, publicOrigin = '', frontend }: { auth: Auth; relay: Relay; files: Map<string, Asset> | null; publicOrigin?: string; frontend?: DevelopmentFrontend }) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    try {
      const websocketOrigin = new URL(requestOrigin(request, publicOrigin));
      websocketOrigin.protocol = websocketOrigin.protocol === 'https:' ? 'wss:' : 'ws:';
      // Spell out the socket origin for browsers that do not map CSP 'self' to ws(s).
      const inline = frontend ? " 'unsafe-inline'" : '';
      response.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'${inline}; worker-src 'self'; style-src 'self'${inline}; connect-src 'self' ${websocketOrigin.origin}; img-src 'self' blob:; media-src blob:; font-src 'self' blob: data:; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
      const path = new URL(request.url || '/', 'http://localhost').pathname;
      if (path === '/plugin-frame') {
        response.setHeader('X-Frame-Options', 'SAMEORIGIN');
        response.setHeader('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
      }
      if (path === '/file-frame') {
        response.setHeader('X-Frame-Options', 'SAMEORIGIN');
        response.setHeader('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
      }
      if (request.method === 'GET' && path === '/healthz') return reply(response, 200, { ok: true });
      if (request.method === 'GET' && (path === '/' || path === '/agy' || path === '/codex' || path.startsWith('/codex/') || path === '/agents' || path.startsWith('/agents/') || path.startsWith('/workspace/'))) {
        const page = !path.startsWith('/workspace/');
        const key = page ? '/workspace/index.html' : path;
        if (frontend) {
          if (page || key === '/workspace/index.html') {
            const html = await frontend.renderIndex(request.url || '/');
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            return response.end(html);
          }
          // Vite prefixes absolute asset URLs in HTML with its base. Keep the
          // existing public assets available there without exposing host paths.
          const source = assets.get(path.slice('/workspace'.length));
          if (source?.[1].startsWith('image/')) {
            const asset = await readAsset(source);
            response.writeHead(200, { 'Content-Type': asset.type });
            return response.end(asset.body);
          }
          return frontend.middleware(request, response, error => {
            if (error) reply(response, 500, { error: errorMessage(error) });
            else reply(response, 404, { error: '未找到资源' });
          });
        }
        const asset = files?.get(key);
        if (!asset) return reply(response, page ? 503 : 404, { error: page ? '前端尚未构建，请执行 npm run build 后重新启动' : '未找到资源' });
        response.writeHead(200, { 'Content-Type': asset.type });
        response.end(asset.body);
        return;
      }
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
      if (request.method === 'GET' && (frontend ? assets.has(path) : files?.has(path))) {
        const asset = frontend ? await readAsset(assets.get(path)!) : files!.get(path);
        if (!asset) return reply(response, 404, { error: '未找到资源' });
        const { body, type } = asset;
        response.writeHead(200, { 'Content-Type': type });
        response.end(body);
        return;
      }
      reply(response, 404, { error: '未找到资源' });
    } catch (error) {
      reply(response, 400, { error: errorMessage(error) });
    }
  };
}
