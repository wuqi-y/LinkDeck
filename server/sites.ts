import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Device, Viewer } from './relay.ts';
import { SiteTunnel } from './site-tunnel.ts';
import { proxyBase } from './origin.ts';
import { mirrorPage, mirrorCsp } from './mirror-page.ts';
import { mirrorFileCommand, MIRROR_FILE_CHUNK_BYTES } from '../shared/mirror-files.ts';
import { mirrorInput, mirrorSequence } from '../shared/browser-mirror.ts';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { SITE_MAX_BODY, SITE_PREFIX, siteChunk, siteOrigin, sitePath } from '../shared/browser-site.ts';
import { SiteQueue } from './site-queue.ts';
import { errorMessage } from '../shared/errors.ts';

export interface SiteSession {
  id: string; viewer: Viewer; device: Device; tabId: string; epoch: string;
  proxy: URL; origin: string; path: string; documentId: string; inputSequence: number;
  ticket: string; expires: number; cookie: string; valid: () => boolean;
  transfers: Set<() => void>; queue: SiteQueue;
}
const secret = () => randomBytes(32).toString('hex');
function equal(a: string, b: string) { const left = Buffer.from(a), right = Buffer.from(b); return left.length === right.length && timingSafeEqual(left, right); }
const require = createRequire(import.meta.url);
const replaySource = () => readFile(resolve(dirname(require.resolve('@rrweb/replay')), 'replay.umd.min.cjs'));
const jsonReply = (response: ServerResponse, value: unknown) => { response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); };

/** A per-share origin serves only the trusted mirror UI. The original application runs in Chrome. */
export class BrowserSites {
  readonly base: URL | null;
  readonly tunnel: SiteTunnel;
  private sessions = new Map<string, SiteSession>();
  constructor(origin: string, private control: string, private closed: (viewer: Viewer, reason: string, siteId: string) => void,
    private report: (message: string) => void = message => console.warn(message)) {
    this.base = proxyBase(origin, control);
    if (this.base && !control) throw new Error('配置原生网页代理时必须设置 PUBLIC_ORIGIN');
    if (this.base?.protocol === 'http:') {
      const parent = this.base.hostname.split('.').slice(-2).join('.'), consoleUrl = new URL(control);
      // Lax cookies require a shared site. WebKit recognizes .test, but treats
      // unknown .localhost suffixes as separate sites; Chromium supports both.
      if (parent === 'localhost' || consoleUrl.protocol !== 'http:' || !consoleUrl.hostname.endsWith('.' + parent)) throw new Error('本机 HTTP 控制台和网站代理必须使用同一 linkdeck.test 或 *.名称.localhost 下的不同子域名');
    }
    this.tunnel = new SiteTunnel(owner => this.revokeDevice(owner as Device, '本机网站隧道已断开'), (owner, id) => {
      const site = this.sessions.get(id);
      if (site?.device === owner) this.revoke(site, '本机页面已跳转或调试上下文失效，请重新打开');
    });
  }
  get frameOrigin() { return this.base ? `${this.base.protocol}//*.${this.base.host}` : ''; }
  controls(device: Device, tabId: string) { return [...this.sessions.values()].some(site => site.device === device && site.tabId === tabId); }
  matches(request: IncomingMessage) {
    const host = request.headers.host?.toLowerCase();
    return Boolean(this.base && host && (host === this.base.host || host.endsWith('.' + this.base.host)));
  }
  private active(site: SiteSession) {
    if (this.sessions.get(site.id) !== site || !site.valid()) throw new Error('网站授权已撤销，请回到控制台重新打开');
  }
  async open(viewer: Viewer, device: Device, tabId: string, valid: () => boolean) {
    if (!this.base) throw new Error('Server 尚未配置独立网站域名 BROWSER_PROXY_ORIGIN');
    if (!this.tunnel.ready(device)) throw new Error('本机网站隧道尚未就绪，请稍后重试');
    if (this.sessions.size >= 32) throw new Error('原生网站会话数已达上限');
    if ([...this.sessions.values()].some(site => site.device === device && site.tabId === tabId && site.viewer !== viewer)) throw new Error('另一个页面正在控制此标签页，请先停止原会话');
    this.revokeViewer(viewer, '已切换网站');
    const tab = device.chrome?.tabs.find(t => t.id === tabId);
    if (!tab || !device.chrome?.epoch) throw new Error('本机标签页不可用');
    const id = randomBytes(16).toString('hex'), proxy = new URL(this.base);
    proxy.hostname = `${id}.${proxy.hostname}`;
    const site: SiteSession = { id, viewer, device, tabId, epoch: device.chrome.epoch, proxy, origin: siteOrigin(tab.url), path: '/',
      documentId: '', inputSequence: 0, ticket: '', expires: 0, cookie: secret(), valid, transfers: new Set(), queue: new SiteQueue() };
    this.sessions.set(id, site);
    try {
      const opened = await this.call(site, { op: 'open', tabId, epoch: site.epoch });
      if (opened.origin !== site.origin || opened.mode !== 'mirror' || typeof opened.documentId !== 'string') throw new Error('本机镜像版本不匹配，请更新 Client');
      site.path = sitePath(opened.path);
      site.documentId = opened.documentId;
      this.active(site);
      // Chrome setup is not part of the viewer's single-use entry window.
      site.ticket = secret(); site.expires = Date.now() + 30_000;
      return { siteId: id, url: proxy.origin + SITE_PREFIX + 'enter', token: site.ticket, origin: site.origin };
    } catch (error) { this.revoke(site, errorMessage(error)); throw error; }
  }
  async call(site: SiteSession, command: Record<string, unknown>) {
    this.active(site);
    const result = await this.tunnel.call(site.device, { ...command, siteId: site.id });
    this.active(site); return result;
  }
  private cookieName(site: SiteSession) { return site.proxy.protocol === 'https:' ? '__Host-linkdeck-site' : 'linkdeck-site'; }
  authorize(request: IncomingMessage) {
    const host = request.headers.host?.toLowerCase();
    const site = [...this.sessions.values()].find(s => s.proxy.host === host);
    if (!site) throw new Error('网站会话不存在或已关闭');
    this.active(site);
    const cookies = (request.headers.cookie || '').split(';').map(v => v.trim());
    if (!cookies.some(v => v.startsWith(this.cookieName(site) + '=') && equal(v.slice(this.cookieName(site).length + 1), site.cookie))) {
      // UA only selects an explanation; it must never relax cookie or origin authorization.
      const ua = request.headers['user-agent'] || '';
      if (site.proxy.protocol === 'http:' && site.proxy.hostname.endsWith('.localhost') && /Version\/[\d.]+.*Safari\//.test(ua)) {
        throw new Error('Safari 无法在当前 .localhost 跨站框架中建立授权；请将控制台和代理改为同一 linkdeck.test 下的不同子域并解析到本机，或使用 HTTPS 同站域名。无需关闭隐私保护。');
      }
      throw new Error('网站授权未建立或已失效，请重新打开；浏览器需要允许此站点 Cookie');
    }
    // Cross-site fetches cannot use a share as a credentialed network oracle.
    if (request.headers.origin && request.headers.origin !== site.proxy.origin) throw new Error('网站请求来源不匹配');
    const fetchSite = request.headers['sec-fetch-site'];
    if (fetchSite === 'cross-site' || fetchSite === 'same-site') throw new Error('网站请求必须来自本会话页面');
    return site;
  }
  async handle(request: IncomingMessage, response: ServerResponse) {
    // Native form POSTs also need their Origin preserved for authorize().
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('Referrer-Policy', 'strict-origin');
    response.setHeader('X-Content-Type-Options', 'nosniff'); response.setHeader('X-DNS-Prefetch-Control', 'off');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), publickey-credentials-get=()');
    response.setHeader('Content-Security-Policy', mirrorCsp(this.control));
    try {
      const path = sitePath(request.url || '/');
      if (path === SITE_PREFIX + 'enter') {
        const site = [...this.sessions.values()].find(s => s.proxy.host === request.headers.host?.toLowerCase());
        if (!site || request.method !== 'POST' || request.headers.origin !== this.control) throw new Error('网站入口授权无效');
        this.active(site);
        const body = await this.body(request, 1024), token = new URLSearchParams(body.toString()).get('token') || '';
        this.active(site);
        if (!site.ticket || site.expires < Date.now() || !equal(token, site.ticket)) throw new Error('网站入口已过期，请重新打开');
        site.ticket = '';
        const secure = site.proxy.protocol === 'https:' ? '; Secure; SameSite=None; Partitioned' : '; SameSite=Lax';
        response.setHeader('Set-Cookie', `${this.cookieName(site)}=${site.cookie}; HttpOnly; Path=/${secure}`);
        // Commit a proxy-origin document before navigating. An HTTP redirect would retain
        // the control page's cross-site Fetch Metadata through the entire redirect chain.
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(mirrorPage(this.control)); return;
      }
      const site = this.authorize(request);
      const url = new URL(path, site.proxy);
      if (request.method === 'POST' && url.pathname === SITE_PREFIX + 'dialog') {
        const { documentId, dialogId, accept, promptText } = JSON.parse((await this.body(request, 32 * 1024)).toString());
        jsonReply(response, await this.call(site, { op: 'dialog-answer', documentId, dialogId, accept, promptText })); return;
      }
      if (request.method === 'GET' && url.pathname === SITE_PREFIX + 'replay.js') {
        const source = await replaySource();
        response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); response.end(source); return;
      }
      if (request.method === 'GET' && url.pathname === SITE_PREFIX + 'history') {
        jsonReply(response, await this.call(site, { op: 'history' })); return;
      }
      if (request.method === 'GET' && url.pathname === SITE_PREFIX + 'poll') {
        const after = mirrorSequence(Number(url.searchParams.get('after') || 0), true);
        const documentId = url.searchParams.get('documentId') || undefined;
        const viewport = url.searchParams.has('width') ? {width: Number(url.searchParams.get('width')), height: Number(url.searchParams.get('height'))} : null;
        const result = await this.call(site, { op: 'poll', after, ...(url.searchParams.get('batch') === '1' && { batch: true }), ...(documentId && { documentId }), viewport });
        if (typeof result.documentId !== 'string') throw new Error('本机镜像文档无效');
        site.documentId = result.documentId;
        jsonReply(response, result); return;
      }
      if (request.method === 'POST' && url.pathname === SITE_PREFIX + 'files') {
        // Bound the encoded chunk before parsing. Chrome checks the live chooser again at commit.
        const body = await this.body(request, MIRROR_FILE_CHUNK_BYTES * 4 / 3 + 8192);
        const command = mirrorFileCommand(JSON.parse(body.toString()));
        jsonReply(response, await this.call(site, { ...command })); return;
      }
      if (request.method === 'POST' && url.pathname === SITE_PREFIX + 'input') {
        const input = mirrorInput(JSON.parse((await this.body(request, 32 * 1024)).toString()));
        if (input.sequence !== site.inputSequence + 1) throw new Error('页面操作重复或顺序错误；未重放');
        // Reserve before awaiting Chrome. An unknown outcome is never retried.
        site.inputSequence = input.sequence;
        jsonReply(response, await this.call(site, { op: 'input', ...input })); return;
      }
      if (request.method === 'GET' && url.pathname === SITE_PREFIX + 'surfaces') {
        jsonReply(response, await this.call(site, { op: 'surfaces', documentId: site.documentId })); return;
      }
      if (['GET', 'DELETE'].includes(request.method || '') && url.pathname === SITE_PREFIX + 'audio') {
        const documentId = url.searchParams.get('documentId');
        if (documentId !== site.documentId) { response.writeHead(409); response.end('页面声音已换代'); return; }
        const result = await this.call(site, { op: request.method === 'DELETE' ? 'audio-close' : 'audio-read', documentId });
        if (result.documentId && result.documentId !== site.documentId) { response.writeHead(409); response.end('页面声音已换代'); return; }
        jsonReply(response, { ...result, documentId }); return;
      }
      if (request.method === 'GET' && url.pathname === SITE_PREFIX + 'surface') {
        const documentId = url.searchParams.get('documentId'), nodeId = mirrorSequence(Number(url.searchParams.get('nodeId')));
        if (documentId !== site.documentId) { response.writeHead(409); response.end('页面画面已换代'); return; }
        const result = await this.call(site, { op: 'surface', documentId, nodeId });
        if (result.pending) { response.writeHead(409); response.end('页面画面正在切换'); return; }
        const data = result.data;
        if (typeof data !== 'string' || data.length > 240 * 1024 || data.length % 4 || !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error('局部画面格式或大小无效');
        const bytes = Buffer.from(data, 'base64');
        response.writeHead(200, { 'Content-Type': 'image/jpeg' }); response.end(bytes); return;
      }
      if (request.method === 'GET' && url.pathname === SITE_PREFIX + 'resource') {
        await this.resource(site, request, response, url.searchParams.get('url') || ''); return;
      }
      throw new Error('镜像只允许显示和输入操作，原站请求由本机执行');
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) { response.destroy(new Error(errorMessage(error))); return; }
      response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('原生网页中转失败：' + errorMessage(error));
    }
  }
  private async body(request: IncomingMessage, limit: number) {
    let size = 0; const chunks: Buffer[] = [];
    for await (const chunk of request) { const bytes = Buffer.from(chunk); size += bytes.length; if (size > limit) throw new Error('请求正文超过上限'); chunks.push(bytes); }
    return Buffer.concat(chunks);
  }
  private async resource(site: SiteSession, request: IncomingMessage, response: ServerResponse, value: string) {
    const source = new URL(value); if (source.protocol !== 'blob:') siteOrigin(value);
    const id = randomUUID(), abort = new AbortController(); let release: (() => void) | undefined, ended = false;
    const cancel = () => { abort.abort(); if (!response.writableEnded) response.destroy(); };
    site.transfers.add(cancel); response.once('close', cancel);
    const call = (op: string, args: Record<string, unknown> = {}) => {
      abort.signal.throwIfAborted(); return this.call(site, { op, id, ...args });
    };
    try {
      release = await site.queue.acquire(abort.signal);
      let result = await call('resource-open', { url: source.href });
      const deadline = Date.now() + 120_000;
      while (result.pending) {
        if (Date.now() > deadline) throw new Error('等待本机显示资源超时');
        await delay(50); result = await call('resource-headers');
      }
      const headers = result.headers as Record<string, string>, type = String(headers?.['content-type'] || '');
      if (!/^(image\/|font\/|application\/(?:font|x-font)|text\/css)/i.test(type)) throw new Error('镜像资源仅允许图片、字体和样式');
      const parts: Buffer[] = []; let size = 0;
      for (;;) {
        const part = await call('resource-read');
        if (part.pending) { await delay(50); continue; }
        const bytes = Buffer.from(siteChunk(part.data), 'base64'); size += bytes.length;
        if (size > SITE_MAX_BODY) throw new Error('显示资源超过 32 MiB');
        parts.push(bytes); if (part.done) { ended = true; break; }
      }
      let bytes = Buffer.concat(parts);
      if (/^text\/css/i.test(type)) {
        // Stylesheets are display data. Every nested URL stays on the authorized mirror route.
        const { siteUrls } = await import('./site-urls.ts');
        const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] || 'utf-8';
        bytes = Buffer.from(siteUrls.css(new TextDecoder(charset, { fatal: true }).decode(bytes), item => {
          const url = new URL(item, source); return url.protocol === 'data:' ? url.href : SITE_PREFIX + 'resource?url=' + encodeURIComponent(url.href);
        }));
      }
      // SVG is inert even when someone navigates directly to the resource URL.
      response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
      response.writeHead(200, { 'Content-Type': /^text\/css/i.test(type) ? 'text/css; charset=utf-8' : type }); response.end(bytes);
    } finally {
      response.off('close', cancel); site.transfers.delete(cancel); release?.();
      // Revoking the whole share closes its ChromeResources collection. An
      // individual cancel after that point can only address a removed session.
      if (!ended && this.sessions.get(site.id) === site && this.tunnel.ready(site.device)) {
        try { await this.tunnel.call(site.device, { op: 'resource-cancel', siteId: site.id, id }); }
        catch (error) { this.report('停止显示资源失败：' + errorMessage(error)); }
      }
    }
  }
  revokeViewer(viewer: Viewer, reason: string) { for (const site of this.sessions.values()) if (site.viewer === viewer) this.revoke(site, reason); }
  revokeDevice(device: Device, reason: string) { for (const site of this.sessions.values()) if (site.device === device) this.revoke(site, reason); }
  catalog(device: Device) {
    for (const site of this.sessions.values()) {
      if (site.device !== device) continue;
      const tab = device.chrome?.tabs.find(t => t.id === site.tabId);
      try {
        if (site.epoch !== device.chrome?.epoch || !tab) this.revoke(site, '本机标签页已改变，请重新打开');
        else siteOrigin(tab.url); // HTTP(S) navigation is handled by the source document generation.
      } catch (error) { this.revoke(site, '本机标签页已不可用：' + errorMessage(error)); }
    }
  }
  private revoke(site: SiteSession, reason: string) {
    if (!this.sessions.delete(site.id)) return;
    site.queue.close();
    site.ticket = site.cookie = ''; site.documentId = '';
    for (const cancel of site.transfers) cancel(); site.transfers.clear();
    this.closed(site.viewer, reason, site.id);
    if (this.tunnel.ready(site.device)) void this.tunnel.call(site.device, { op: 'close', siteId: site.id }).catch(error => this.report('关闭本机网站会话失败：' + errorMessage(error)));
  }
  close() { for (const site of this.sessions.values()) this.revoke(site, 'Server 已关闭'); this.tunnel.close(); }
}
