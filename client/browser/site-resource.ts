import { SITE_CHUNK_BYTES, SITE_MAX_BODY, siteOrigin } from '../../shared/browser-site.ts';
import type { CdpConnection } from './cdp.ts';

interface ObservedResource { frameId?: string; mimeType?: string; requestId?: string; contentSize?: number }
interface Load { cancelled: boolean; result?: Record<string, unknown>; error?: unknown }
interface Bytes { value: Buffer; offset: number }
const displayType = (type: string) => /^(?:image\/|font\/|application\/(?:font|x-font)|text\/css(?:;|$))/i.test(type);
const MAX_PENDING = 24, MAX_BUFFERED = 64 * 1024 * 1024;

// Only blob: URLs which the source document currently displays are readable.
// This fixed function cannot fetch HTTP URLs or inspect storage, and its object
// stays in Chrome so large blobs cross CDP as bounded chunks rather than one JSON.
const OPEN_BLOB = String.raw`async function(value) {
  const url=new URL(value);if(url.protocol!=='blob:'||url.origin!==location.origin)throw new Error('Blob来源无效');
  const todo=[document];let visible=false,count=0;
  while(todo.length&&!visible){const root=todo.pop();for(const el of root.querySelectorAll('*')){
    if(++count>50000)throw new Error('Blob显示节点超过限制');if(el.shadowRoot)todo.push(el.shadowRoot);
    if(['img','image'].includes(el.localName)&&[el.currentSrc,el.src,el.href?.baseVal].includes(value)){visible=true;break;}
    const style=getComputedStyle(el);if([style.backgroundImage,style.maskImage,style.listStyleImage].some(v=>v&&v.includes(value))){visible=true;break;}
  }}
  if(!visible)throw new Error('Blob未用于本机页面显示');
  const response=await fetch(url.href),blob=await response.blob();
  if(!/^image\//i.test(blob.type)||blob.size>33554432)throw new Error('Blob类型或大小不支持');
  const bytes=new Uint8Array(await blob.arrayBuffer());let offset=0;
  return {headers:{'content-type':blob.type},read(size){const part=bytes.subarray(offset,offset+size);offset+=part.length;let text='';for(const byte of part)text+=String.fromCharCode(byte);return {data:btoa(text),done:offset===bytes.length};}};
}`;

/** Exact display-resource grants cannot be used as an arbitrary native fetch.
 * Prefer observed response bodies; older assets may need a native asset GET. */
export class ChromeResources {
  private allowed = new Map<string, ObservedResource>();
  private loading = new Map<string, Load>();
  private bytes = new Map<string, Bytes>();
  private objects = new Map<string, string>();
  private streams = new Map<string, { handle: string; bytes: number }>();
  private closed = false;
  private buffered = 0;
  constructor(private rpc: CdpConnection, private sessionId: string, private frameId: string, private uniqueContextId?: string) {}
  observe(value: string, type: string, details: ObservedResource = {}) {
    if (!['Stylesheet', 'Image', 'Font'].includes(type)) return;
    try {
      const url = new URL(value); siteOrigin(url.href); url.hash = '';
      if (details.mimeType && !displayType(details.mimeType)) return;
      this.allowed.set(url.href, { ...details, mimeType: details.mimeType || (type === 'Stylesheet' ? 'text/css' : '') });
    } catch { /* Blob display grants are checked against the live DOM, never an origin allowlist. */ }
  }
  async open(id: string, value: string) {
    const url = new URL(value); url.hash = '';
    const active = new Set([...this.loading.keys(), ...this.bytes.keys(), ...this.objects.keys(), ...this.streams.keys()]);
    if (this.closed || active.has(id) || active.size >= MAX_PENDING) throw new Error('显示资源请求不可用或数量超限');
    if (url.protocol !== 'blob:') {
      siteOrigin(url.href);
      if (!this.allowed.has(url.href)) throw new Error('显示资源尚未经本机页面加载授权');
    } else if (!this.uniqueContextId) throw new Error('Blob显示资源上下文不可用');
    const state: Load = { cancelled: false }; this.loading.set(id, state);
    void this.load(id, url, state).then(result => {
      state.result = result; if (state.cancelled) this.loading.delete(id);
    }, error => { state.error = error; if (state.cancelled) this.loading.delete(id); });
    return { pending: true };
  }
  headers(id: string) {
    const state = this.loading.get(id);
    if (!state) throw new Error('显示资源请求已关闭');
    if (!state.result && !state.error) return { pending: true };
    this.loading.delete(id); if (state.error) throw state.error;
    return state.result!;
  }
  private async load(id: string, url: URL, state: Load) {
    if (url.protocol === 'blob:') {
      const result = await this.rpc.call('Runtime.evaluate', { expression: `(${OPEN_BLOB})(${JSON.stringify(url.href)})`, uniqueContextId: this.uniqueContextId, awaitPromise: true, returnByValue: false }, this.sessionId, { closeOnTimeout: false });
      if (result.exceptionDetails) throw new Error('本机 Blob 显示资源不可读取');
      const objectId = (result.result as { objectId?: string })?.objectId;
      if (!objectId) throw new Error('本机 Blob 显示资源无效');
      this.objects.set(id, objectId);
      if (this.closed || state.cancelled) { await this.cancel(id); throw new Error('显示资源会话已关闭'); }
      const metadata = await this.object(id, 'function(){return this.headers;}');
      return { status: 200, headers: metadata };
    }
    const observed = this.allowed.get(url.href)!;
    if (!displayType(observed.mimeType || '')) throw new Error('本机显示资源类型不支持');
    if ((observed.contentSize || 0) > SITE_MAX_BODY) throw new Error('本机显示资源超过 32 MiB');
    // Page.getResourceContent can reload the containing HTML document. It is
    // deliberately excluded: mirror assets must not initiate another page load.
    if (!observed.requestId) return this.loadStream(id, url, observed, state);
    let result: Record<string, unknown>;
    try {
      result = await this.rpc.call('Network.getResponseBody', { requestId: observed.requestId }, this.sessionId, { closeOnTimeout: false });
    } catch (error) {
      if (!(error instanceof Error) || !/No resource|No data found|evicted/i.test(error.message)) throw error;
      // Chrome may have evicted the exact asset response. Only this authorized
      // URL can be re-read; MIME validation also applies after redirects.
      return this.loadStream(id, url, observed, state);
    }
    if (this.closed || state.cancelled) throw new Error('显示资源会话已关闭');
    if (typeof result.body !== 'string') throw new Error('本机缓存未返回显示资源内容');
    const bytes = Buffer.from(result.body, result.base64Encoded ? 'base64' : 'utf8');
    if (bytes.length > SITE_MAX_BODY || this.buffered + bytes.length > MAX_BUFFERED) throw new Error('本机显示资源缓存超过大小限制');
    this.buffered += bytes.length; this.bytes.set(id, { value: bytes, offset: 0 });
    const type = result.base64Encoded ? observed.mimeType : observed.mimeType!.split(';')[0] + '; charset=utf-8';
    return { status: 200, headers: { 'content-type': type } };
  }
  private async loadStream(id: string, url: URL, observed: ObservedResource, state: Load) {
    if (this.closed || state.cancelled) throw new Error('显示资源会话已关闭');
    const { resource } = await this.rpc.call('Network.loadNetworkResource', { frameId: observed.frameId || this.frameId, url: url.href,
      options: { disableCache: false, includeCredentials: true } }, this.sessionId, { closeOnTimeout: false, timeoutMs: 120_000 });
    const result = resource as { success?: boolean; httpStatusCode?: number; stream?: string; headers?: Record<string, string> };
    const type = Object.entries(result.headers || {}).find(([key]) => key.toLowerCase() === 'content-type')?.[1] || '';
    if (this.closed || state.cancelled || !result.success || !result.stream || !displayType(type)) {
      if (result.stream) await this.rpc.call('IO.close', { handle: result.stream }, this.sessionId, { closeOnTimeout: false });
      throw new Error(this.closed || state.cancelled ? '显示资源会话已关闭' : '本机显示资源读取失败或类型不支持');
    }
    this.streams.set(id, { handle: result.stream, bytes: 0 });
    return { status: result.httpStatusCode || 200, headers: { 'content-type': type } };
  }
  private async object(id: string, functionDeclaration: string) {
    const objectId = this.objects.get(id); if (!objectId) throw new Error('显示资源流已关闭');
    const result = await this.rpc.call('Runtime.callFunctionOn', { objectId, functionDeclaration, returnByValue: true }, this.sessionId, { closeOnTimeout: false });
    if (result.exceptionDetails) throw new Error('本机 Blob 读取失败');
    return (result.result as { value?: Record<string, unknown> })?.value || {};
  }
  async read(id: string) {
    const stream = this.streams.get(id);
    if (stream) {
      const part = await this.rpc.call('IO.read', { handle: stream.handle, size: SITE_CHUNK_BYTES }, this.sessionId, { closeOnTimeout: false });
      const bytes = Buffer.from(String(part.data), part.base64Encoded ? 'base64' : 'utf8'); stream.bytes += bytes.length;
      if (stream.bytes > SITE_MAX_BODY) { await this.cancel(id); throw new Error('本机显示资源超过 32 MiB'); }
      if (part.eof) await this.cancel(id);
      return { data: bytes.toString('base64'), done: Boolean(part.eof) };
    }
    const bytes = this.bytes.get(id);
    if (bytes) {
      const part = bytes.value.subarray(bytes.offset, bytes.offset + SITE_CHUNK_BYTES); bytes.offset += part.length;
      const done = bytes.offset === bytes.value.length;
      if (done) await this.cancel(id);
      return { data: part.toString('base64'), done };
    }
    const part = await this.object(id, `function(){return this.read(${SITE_CHUNK_BYTES});}`);
    if (part.done) await this.cancel(id);
    return part;
  }
  async cancel(id: string) {
    const loading = this.loading.get(id);
    // Keep pending calls counted until they settle; cancelling a promise cannot
    // cancel Chrome's cache read or make another request slot safe to reuse.
    if (loading) { loading.cancelled = true; if (loading.result || loading.error) this.loading.delete(id); }
    const bytes = this.bytes.get(id); if (bytes) { this.buffered -= bytes.value.length; this.bytes.delete(id); }
    const stream = this.streams.get(id);
    if (stream) { this.streams.delete(id); await this.rpc.call('IO.close', { handle: stream.handle }, this.sessionId, { closeOnTimeout: false }); }
    const objectId = this.objects.get(id); if (!objectId) return;
    this.objects.delete(id);
    await this.rpc.call('Runtime.releaseObject', { objectId }, this.sessionId, { closeOnTimeout: false });
  }
  async close() {
    this.closed = true;
    const ids = new Set([...this.loading.keys(), ...this.bytes.keys(), ...this.objects.keys(), ...this.streams.keys()]);
    const results = await Promise.allSettled([...ids].map(id => this.cancel(id)));
    const errors = results.filter(r => r.status === 'rejected');
    if (errors.length) throw new AggregateError(errors.map(r => r.reason), '关闭本机显示资源失败');
  }
}
