import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ClientAuth } from './auth.ts';
interface Asset { body: Buffer | string; type: string }
import { errorMessage } from '../shared/errors.ts';
import { workspaceAssets } from './workspace-assets.ts';
import { assets, readAsset, loadStaticAssets } from './assets.ts';
import type { BrowserSites } from './sites.ts';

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

/**
 * Clients prove CLIENT_TOKEN. A Web socket only has to come from this origin:
 * it starts with access to no device and proves each device password in-band.
 */
export function authorizeUpgrade(request: IncomingMessage, auth: ClientAuth, publicOrigin: string): { role: 'client' | 'web' | 'browser-client' | 'browser-web' | 'site-client'; status?: never } | { status: number; role?: never } {
  let path;
  try { path = new URL(request.url || '/', 'http://localhost').pathname; }
  catch { return { status: 400 }; }
  if (path === '/connect/client') return auth.matches(request.headers.authorization) ? { role: 'client' } : { status: 401 };
  if (path === '/connect/browser-client') return auth.matches(request.headers.authorization) ? { role: 'browser-client' } : { status: 401 };
  if (path === '/connect/site-client') return auth.matches(request.headers.authorization) ? { role: 'site-client' } : { status: 401 };
  if (path === '/connect/browser-web') return sameOrigin(request, publicOrigin) ? { role: 'browser-web' } : { status: 403 };
  if (path !== '/connect/web') return { status: 404 };
  return sameOrigin(request, publicOrigin) ? { role: 'web' } : { status: 403 };
}

export function reply(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

export interface DevelopmentFrontend {
  middleware(request: IncomingMessage, response: ServerResponse, next: (error?: unknown) => void): void;
  renderIndex(url: string): Promise<string>;
  acceptsUpgrade(request: IncomingMessage): boolean;
}

/** Pages the React router owns; `/` is the device list, the rest need a chosen device. */
export function isPagePath(path: string) {
  return path === '/' || path === '/browser' || path === '/terminal' || path === '/agy' || path === '/codex' || path.startsWith('/codex/') || path === '/agents' || path.startsWith('/agents/');
}

export function createHandler({ files, publicOrigin = '', frontend, sites }: { files: Map<string, Asset> | null; publicOrigin?: string; frontend?: DevelopmentFrontend; sites?: BrowserSites }) {
  return async (request: IncomingMessage, response: ServerResponse) => {
    if (sites?.matches(request)) return sites.handle(request, response);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    // no-referrer also turns a cross-origin form POST's Origin into "null".
    // Keep the control origin for the site-entry check, without disclosing paths or query strings.
    response.setHeader('Referrer-Policy', sites?.frameOrigin ? 'strict-origin' : 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    try {
      const websocketOrigin = new URL(requestOrigin(request, publicOrigin));
      websocketOrigin.protocol = websocketOrigin.protocol === 'https:' ? 'wss:' : 'ws:';
      // Spell out the socket origin for browsers that do not map CSP 'self' to ws(s).
      const inline = frontend ? " 'unsafe-inline'" : '';
      const siteOrigin = sites?.frameOrigin ? ' ' + sites.frameOrigin : '';
      response.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'${inline}; worker-src 'self'; style-src 'self'${inline}; connect-src 'self' ${websocketOrigin.origin}; img-src 'self' blob:; media-src blob:; font-src 'self' blob: data:; frame-src 'self'${siteOrigin}; base-uri 'none'; form-action 'self'${siteOrigin}; frame-ancestors 'none'`);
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
      if (request.method === 'GET' && (isPagePath(path) || path.startsWith('/workspace/'))) {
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
        if (!asset) return reply(response, page ? 503 : 404, { error: page ? '前端尚未构建，请执行 pnpm run build 后重新启动' : '未找到资源' });
        response.writeHead(200, { 'Content-Type': asset.type });
        response.end(asset.body);
        return;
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
