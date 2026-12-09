import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { type BrowserAction } from '../../shared/browser.ts';
import { mirrorAction } from '../../shared/browser-mirror.ts';
import { requireId, requireString } from '../../shared/protocol.ts';
import { siteOrigin } from '../../shared/browser-site.ts';
import type { CdpConnection, CdpEvent } from './cdp.ts';
import { MIRROR_DISPATCH, mirrorExpression } from './mirror-runtime.ts';
import { MirrorFiles } from './mirror-files.ts';
import { MirrorDialog } from './mirror-dialog.ts';
import { ChromeResources } from './site-resource.ts';
import { mirrorEditCommands } from './mirror-controls.ts';

interface Context { id: number; uniqueId: string; frameId: string }
interface MirrorSite {
  viewport?: string;
  notice?: { id: string; message: string };
  dialog: MirrorDialog;
  rpc: CdpConnection; epoch: string; tabId: string; url: string; closed: boolean; documentId: string;
  sessionId?: string; frameId?: string; objectId?: string; context?: Context; contexts: Map<number, Context>;
  files?: MirrorFiles; resources?: ChromeResources; setup?: Promise<void>; queue: Promise<unknown>; inputSequence: number; queued: number;
  failure?: Error; width: number; height: number; shadowScanned: boolean;
  keys: Map<string, Extract<BrowserAction, { op: 'key' }>>; mouse?: Record<string, unknown>;
}
const require = createRequire(import.meta.url);
declare const __BROWSER_RECORDER_SOURCE__: string;
let recorder: string | undefined;
const recordSource = () => recorder ??= typeof __BROWSER_RECORDER_SOURCE__ !== 'undefined' ? __BROWSER_RECORDER_SOURCE__ : readFileSync(resolve(dirname(require.resolve('@rrweb/record')), '../umd/record.min.js'), 'utf8');
function integer(value: unknown, name: string, min = 0) {
  if (!Number.isSafeInteger(value) || Number(value) < min) throw new Error(`${name}无效`);
  return value as number;
}
function offset(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error('节点内输入位置无效');
  return value;
}

/** Chrome owns all application execution. Remote clients receive inert recorder
 * events and may invoke only validated CDP inputs against the active document. */
export class ChromeMirror {
  private sites = new Map<string, MirrorSite>();
  constructor(private current: () => { rpc: CdpConnection; epoch: string; tabs: { id: string; url: string }[] }, private invalidated: (id: string) => void = () => {}) {}
  private check(site: MirrorSite, documentId?: string) {
    const current = this.current(), tab = current.tabs.find(t => t.id === site.tabId);
    if (site.closed || current.rpc !== site.rpc || current.epoch !== site.epoch || !tab) throw new Error('Chrome 镜像会话已失效');
    siteOrigin(tab.url);
    if (documentId && documentId !== site.documentId) throw new Error('源页面文档已改变，请等待新页面');
  }
  private async rpc(site: MirrorSite, method: string, args: Record<string, unknown> = {}, documentId?: string) {
    this.check(site, documentId);
    const result = await site.rpc.call(method, args, site.sessionId, { closeOnTimeout: false });
    this.check(site, documentId); return result;
  }
  private async runtime(site: MirrorSite, op: string, args: Record<string, unknown> = {}, documentId = site.documentId) {
    this.check(site, documentId);
    if (!site.objectId) throw new Error('源页面文档正在初始化');
    const result = await this.rpc(site, 'Runtime.callFunctionOn', { objectId: site.objectId, functionDeclaration: MIRROR_DISPATCH,
      arguments: [{ value: op }, { value: args }], returnByValue: true }, documentId);
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails as { text?: string; exception?: { description?: string } };
      throw new Error((detail.exception?.description || detail.text || 'Chrome 镜像采集失败').slice(0, 700));
    }
    const value = (result.result as { value?: Record<string, unknown> })?.value;
    if (!value || typeof value !== 'object') throw new Error('Chrome 镜像响应格式无效');
    return value;
  }
  private async initialize(site: MirrorSite) {
    if (site.objectId) return;
    if (site.setup) return site.setup;
    const documentId = site.documentId;
    const run = (async () => {
      const result = await this.rpc(site, 'Page.getFrameTree', {}, documentId);
      const frame = (result.frameTree as { frame?: { id: string; url: string } })?.frame;
      if (!frame) throw new Error('Chrome 未返回页面文档');
      siteOrigin(frame.url); site.frameId = requireId(frame.id); site.url = frame.url;
      site.context = [...site.contexts.values()].find(c => c.frameId === site.frameId);
      if (!site.context) throw new Error('源页面正在导航，尚未建立主执行上下文');
      await site.resources?.close(); this.check(site, documentId);
      site.resources = new ChromeResources(site.rpc, site.sessionId!, site.frameId, site.context.uniqueId);
      const resources = await this.rpc(site, 'Page.getResourceTree', {}, documentId);
      const observe = (tree: { frame?: { id: string }; resources?: { url: string; type: string; mimeType?: string; contentSize?: number }[]; childFrames?: unknown[] }) => {
        for (const resource of tree.resources || []) site.resources!.observe(resource.url, resource.type, { frameId: tree.frame?.id || site.frameId!, mimeType: resource.mimeType, contentSize: resource.contentSize });
        for (const child of tree.childFrames || []) observe(child as typeof tree);
      };
      observe(resources.frameTree as Parameters<typeof observe>[0] || {});
      const context = site.context;
      this.check(site, documentId);
      const evaluated = await site.rpc.call('Runtime.evaluate', { expression: mirrorExpression(recordSource()), uniqueContextId: context.uniqueId, returnByValue: false }, site.sessionId, { closeOnTimeout: false });
      if (evaluated.exceptionDetails) throw new Error('Chrome DOM 采集初始化失败');
      const objectId = requireString((evaluated.result as { objectId?: string })?.objectId, '镜像采集对象', 1024);
      if (site.closed || site.documentId !== documentId) {
        // Setup may finish after revoke. Stop its late recorder before releasing
        // the session; detaching CDP alone does not remove page observers.
        if ([...site.contexts.values()].some(c => c.uniqueId === context.uniqueId)) {
          await site.rpc.call('Runtime.callFunctionOn', { objectId, functionDeclaration: MIRROR_DISPATCH, arguments: [{ value: 'close' }, { value: {} }], returnByValue: true }, site.sessionId, { closeOnTimeout: false });
        }
        this.check(site, documentId);
      }
      this.check(site, documentId); site.objectId = objectId;
      const metadata = await this.runtime(site, 'metadata', {}, documentId);
      site.width = Number(metadata.width); site.height = Number(metadata.height);
    })();
    site.setup = run;
    try { await run; } finally { if (site.setup === run) site.setup = undefined; }
  }
  async execute(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = requireId(input.siteId, '网站会话 ID');
    if (input.op === 'close') { await this.close(id); return {}; }
    if (input.op === 'open') return this.open(id, input);
    const site = this.sites.get(id); if (!site) throw new Error('Chrome 镜像会话已失效');
    this.check(site);
    if (input.op === 'history') {
      const history = await this.rpc(site, 'Page.getNavigationHistory');
      const index = Number(history.currentIndex);
      if (!Number.isInteger(index) || !Array.isArray(history.entries)) throw new Error('Chrome 未返回页面历史');
      return { back: index > 0, forward: index < history.entries.length - 1 };
    }
    if (input.op === 'dialog-answer') return site.dialog.answer(site.rpc, site.sessionId!, input);
    if (input.op === 'input') return this.input(site, input);
    if (input.op === 'poll') {
      const after = integer(input.after, '页面确认序号');
      const pending = () => ({ documentId: site.documentId, url: site.url, width: site.width, height: site.height, pending: true, dialog: site.dialog.current });
      if (site.failure) throw site.failure;
      if (site.dialog.current) return pending();
      if (input.viewport !== undefined) {
        const viewport = input.viewport as { width?: number; height?: number } | null;
        if (viewport === null) {
          if (site.viewport) await this.rpc(site, 'Emulation.clearDeviceMetricsOverride');
          site.viewport = undefined;
        } else {
          const width = integer(viewport.width, '显示宽度', 160), height = integer(viewport.height, '显示高度', 120);
          if (width > 2048 || height > 4096) throw new Error('移动视口尺寸超出范围');
          if (site.viewport !== width + 'x' + height) {
            // Keep the site's real desktop engine and identity. Only reflow the
            // selected tab to the available CSS viewport, including legacy pages.
            await this.rpc(site, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false });
            site.viewport = width + 'x' + height;
          }
        }
      }
      if (!site.objectId) {
        if (!site.setup && [...site.contexts.values()].some(c => c.frameId === site.frameId)) {
          const documentId = site.documentId;
          void this.initialize(site).catch(error => { if (!site.closed && site.documentId === documentId) site.failure = error instanceof Error ? error : new Error(String(error)); });
        }
        return pending();
      }
      const documentId = site.documentId;
      try {
        const result = await site.dialog.interrupt(this.runtime(site, 'poll', { after: input.documentId === documentId ? after : 0, batch: input.batch === true }, documentId), pending);
        site.width = Number(result.width); site.height = Number(result.height);
        return { ...result, url: site.url, documentId, notice: site.notice, fileChooser: site.files?.metadata() ?? null };
      } catch (error) {
        this.check(site);
        if (documentId !== site.documentId) return pending();
        throw error;
      }
    }
    if (input.op === 'surfaces') {
      return this.visual(site, requireId(input.documentId, '文档 ID'), async () => {
        if (!site.shadowScanned) await this.closedShadows(site);
        return { ...await this.runtime(site, 'surfaces'), documentId: site.documentId };
      });
    }
    if (input.op === 'surface') return this.visual(site, requireId(input.documentId, '文档 ID'), () => this.surface(site, input));
    if (input.op === 'audio-read' || input.op === 'audio-close') {
      const op = input.op, documentId = requireId(input.documentId, '音频文档 ID');
      return this.visual(site, documentId, async () => ({ ...await this.runtime(site, op, {}, documentId), documentId }));
    }
    if (typeof input.op === 'string' && input.op.startsWith('file-')) {
      if (!site.files) throw new Error('源页面文件选择器未就绪');
      return site.files.execute(input);
    }
    const requestId = requireId(input.id, '资源请求 ID');
    if (!site.resources) throw new Error('页面资源尚未就绪');
    if (input.op === 'resource-open') return site.resources.open(requestId, requireString(input.url, '资源地址', 16384));
    if (input.op === 'resource-headers') return site.resources.headers(requestId);
    if (input.op === 'resource-read') return site.resources.read(requestId);
    if (input.op === 'resource-cancel') { await site.resources.cancel(requestId); return {}; }
    throw new Error('不支持的镜像操作');
  }
  private async open(id: string, input: Record<string, unknown>) {
    if (this.sites.has(id) || this.sites.size >= 8) throw new Error('镜像会话重复或数量超限');
    const { rpc, epoch, tabs } = this.current(), tabId = requireId(input.tabId), tab = tabs.find(t => t.id === tabId);
    if (!tab || epoch !== input.epoch) throw new Error('Chrome 标签页已改变');
    const origin = siteOrigin(tab.url), site: MirrorSite = { rpc, epoch, tabId, url: tab.url, documentId: randomUUID(), closed: false,
      dialog: new MirrorDialog(), contexts: new Map(), queue: Promise.resolve(), inputSequence: 0, queued: 0, keys: new Map(), width: 0, height: 0, shadowScanned: false };
    this.sites.set(id, site);
    try {
      await rpc.call('Target.activateTarget', { targetId: tabId }, undefined, { closeOnTimeout: false }); this.check(site);
      const attached = await rpc.call('Target.attachToTarget', { targetId: tabId, flatten: true }, undefined, { closeOnTimeout: false });
      site.sessionId = requireId(attached.sessionId);
      if (site.closed) await rpc.call('Target.detachFromTarget', { sessionId: site.sessionId }, undefined, { closeOnTimeout: false });
      this.check(site);
      await this.rpc(site, 'Page.enable'); await this.rpc(site, 'Runtime.enable'); await this.rpc(site, 'Network.enable');
      site.files = new MirrorFiles(rpc, site.sessionId, () => site.documentId);
      await site.files.enable();
      await this.initialize(site);
      const url = new URL(site.url);
      return { mode: 'mirror', origin, path: url.pathname + url.search + url.hash, documentId: site.documentId };
    } catch (error) {
      try { await this.close(id); } catch (cleanup) { throw new AggregateError([error, cleanup], '镜像接入和清理失败', { cause: cleanup }); }
      throw error;
    }
  }
  private async input(site: MirrorSite, input: Record<string, unknown>) {
    const documentId = requireId(input.documentId, '文档 ID'), sequence = integer(input.sequence, '输入序号', 1), action = mirrorAction(input.action);
    this.check(site);
    if (sequence !== site.inputSequence + 1) throw new Error('输入序号重复或不连续');
    if (site.queued >= 24) throw new Error('浏览器输入队列已满');
    if (action.op === 'create' || action.op === 'close') throw new Error('镜像输入不能创建或关闭标签页');
    const nodeId = action.op === 'mouse' ? integer(input.nodeId, '输入节点', 1) : undefined;
    const offsetX = action.op === 'mouse' ? offset(input.offsetX) : 0, offsetY = action.op === 'mouse' ? offset(input.offsetY) : 0;
    // Reserve before awaiting the queue: pending and completed duplicates cannot
    // reach CDP. A failed/unknown write is never replayed under this sequence.
    site.inputSequence = sequence;
    const stale = () => ({ status: 'stale-document', documentId: site.documentId, sequence });
    if (documentId !== site.documentId || !site.objectId) return stale();
    const interrupted = () => ({ status: 'dialog-open', sequence, documentId });
    if (site.dialog.current) return interrupted();
    site.queued++; let dispatched = false;
    const run = site.queue.then(async () => {
      this.check(site);
      if (documentId !== site.documentId || !site.objectId) return stale();
      if (site.dialog.current) return interrupted();
      const call = async (method: string, args: Record<string, unknown> = {}) => { this.check(site, documentId); dispatched = true; return site.rpc.call(method, args, site.sessionId); };
      if (action.op === 'text') return call('Input.insertText', { text: action.text });
      if (action.op === 'form' || action.op === 'clipboard') {
        // The viewer opens a trusted clipboard dialog. Its focus change can
        // consume the physical modifier keyup, so release held source keys first.
        if (action.op === 'clipboard') await this.releaseInput(site);
        const result = await call('Runtime.callFunctionOn', { objectId: site.objectId, functionDeclaration: MIRROR_DISPATCH,
          arguments: [{ value: action.op }, { value: action }], returnByValue: true });
        if (result.exceptionDetails) throw new Error('源控件更新失败：' + String((result.exceptionDetails as { exception?: { description?: string } }).exception?.description || '控件已改变'));
        return (result.result as { value: Record<string, unknown> }).value;
      }
      if (action.op === 'key') {
        if (action.kind === 'keyDown') site.keys.set(action.code || action.key, action); else site.keys.delete(action.code || action.key);
        return call('Input.dispatchKeyEvent', { type: action.kind, key: action.key, code: action.code, modifiers: action.modifiers, windowsVirtualKeyCode: action.keyCode,
          ...mirrorEditCommands(action),
          ...(action.kind === 'keyDown' && action.key === 'Enter' && !action.modifiers ? { text: '\r', unmodifiedText: '\r' } : {}) });
      }
      if (action.op === 'mouse') {
        const point = await this.runtime(site, 'input-point', { nodeId, offsetX, offsetY }, documentId);
        if (point.status === 'stale-target') {
          // Scrolling and virtualized rows invalidate recorded targets between frames.
          if (action.kind === 'mouseReleased' && site.mouse) {
            // End the held gesture outside the page, away from any replacement control.
            await call('Input.dispatchMouseEvent', { ...site.mouse, type: 'mouseReleased', x: -1, y: -1, buttons: 0, modifiers: 0, clickCount: 0 });
            site.mouse = undefined;
          }
          return { status: 'stale-target', documentId, sequence };
        }
        const { x, y } = point;
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('源页面输入坐标无效');
        if (action.kind === 'mousePressed') site.mouse = { x, y, button: action.button }; else if (action.kind === 'mouseReleased') site.mouse = undefined;
        return call('Input.dispatchMouseEvent', { type: action.kind, x, y, button: action.button, buttons: action.buttons, clickCount: action.clickCount, modifiers: action.modifiers,
          ...(action.kind === 'mouseWheel' ? { deltaX: action.deltaX, deltaY: action.deltaY } : {}) });
      }
      if (action.op === 'reset-input') { await this.releaseInput(site); return {}; }
      if (action.op === 'navigate') { const result = await call('Page.navigate', { url: action.url }); if (result.errorText) throw new Error(String(result.errorText)); return result; }
      if (action.op === 'reload') return call('Page.reload');
      if (action.op === 'activate') return site.rpc.call('Target.activateTarget', { targetId: site.tabId });
      const history = await this.rpc(site, 'Page.getNavigationHistory', {}, documentId);
      const entry = (history.entries as { id: number }[])?.[Number(history.currentIndex) + (action.op === 'back' ? -1 : 1)];
      if (!entry) return { status: 'no-history' };
      return call('Page.navigateToHistoryEntry', { entryId: entry.id });
    });
    let handedBack = false;
    site.queue = run.catch(error => {
      // After a dialog receipt, a later CDP failure still belongs to this page.
      if (handedBack && !site.closed && documentId === site.documentId) site.failure = error instanceof Error ? error : new Error(String(error));
    });
    try { return await site.dialog.interrupt(run, () => { handedBack = true; return interrupted(); }); }
    catch (error) {
      this.check(site);
      if (!dispatched && documentId !== site.documentId) return stale();
      throw error;
    } finally { site.queued--; }
  }
  private async visual(site: MirrorSite, documentId: string, read: () => Promise<Record<string, unknown>>) {
    this.check(site);
    const pending = () => ({ documentId: site.documentId, pending: true });
    if (documentId !== site.documentId || !site.objectId || site.dialog.current) return pending();
    try { return await site.dialog.interrupt(read(), pending); }
    catch (error) {
      this.check(site);
      if (documentId !== site.documentId) return pending();
      throw error;
    }
  }
  private async closedShadows(site: MirrorSite) {
    const result = await this.rpc(site, 'DOM.getDocument', { depth: -1, pierce: true });
    type DomNode = { backendNodeId?: number; children?: DomNode[]; shadowRoots?: (DomNode & { shadowRootType?: string })[]; contentDocument?: DomNode };
    const hosts: number[] = [], visit = (node: DomNode) => {
      if (node.shadowRoots?.some(root => root.shadowRootType === 'closed') && node.backendNodeId) hosts.push(node.backendNodeId);
      for (const child of [...node.children || [], ...node.shadowRoots || [], ...node.contentDocument ? [node.contentDocument] : []]) visit(child);
    };
    if (result.root) visit(result.root as DomNode);
    for (const backendNodeId of hosts) {
      const resolved = await this.rpc(site, 'DOM.resolveNode', { backendNodeId, executionContextId: site.context!.id });
      const objectId = (resolved.object as { objectId?: string })?.objectId; if (!objectId) throw new Error('无法定位封闭 Shadow DOM');
      try { await this.rpc(site, 'Runtime.callFunctionOn', { objectId: site.objectId, functionDeclaration: 'function(node) { return this.execute("closed-shadow", {node}); }', arguments: [{ objectId }], returnByValue: true }); }
      finally { await site.rpc.call('Runtime.releaseObject', { objectId }, site.sessionId, { closeOnTimeout: false }); }
    }
    site.shadowScanned = true;
  }
  private async surface(site: MirrorSite, input: Record<string, unknown>) {
    const documentId = requireId(input.documentId, '文档 ID'), nodeId = integer(input.nodeId, '像素节点', 1); this.check(site, documentId);
    const rect = await this.runtime(site, 'rect', { nodeId, surfaceOnly: true }, documentId);
    if (rect.pending) return { documentId, pending: true };
    const metadata = await this.runtime(site, 'metadata', {}, documentId);
    const x = Math.max(0, Number(rect.x)), y = Math.max(0, Number(rect.y));
    const width = Math.min(Number(rect.x) + Number(rect.width), Number(metadata.width)) - x, height = Math.min(Number(rect.y) + Number(rect.height), Number(metadata.height)) - y;
    if (![x, y, width, height].every(Number.isFinite)) throw new Error('局部像素尺寸无效');
    if (width <= 0 || height <= 0) return { documentId, pending: true };
    const scale = Math.min(1, 640 / width, 512 / height) / Number(rect.dpr || 1);
    const result = await this.rpc(site, 'Page.captureScreenshot', { format: 'jpeg', quality: 65, captureBeyondViewport: false,
      clip: { x: x + Number(rect.pageX), y: y + Number(rect.pageY), width, height, scale } }, documentId);
    const data = requireString(result.data, '局部像素画面', 180 * 1024);
    if (!/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error('Chrome 返回的局部像素画面无效');
    return { documentId, data, width, height };
  }
  event(event: CdpEvent) {
    for (const [id, site] of this.sites) {
      if (event.method === 'Target.detachedFromTarget' && event.params.sessionId === site.sessionId) { site.closed = true; this.invalidated(id); continue; }
      if (event.sessionId !== site.sessionId || site.closed) continue;
      const p = event.params;
      if (event.method === 'Page.windowOpen') site.notice = {id: randomUUID(), message: '本机网页请求打开新窗口。可在左侧标签页列表中选择新页面。'};
      if (event.method === 'Page.downloadWillBegin') site.notice = {id: randomUUID(), message: '本机 Chrome 已开始处理下载：' + String(p.suggestedFilename ?? '').slice(0,240)};
      if (event.method === 'Page.javascriptDialogOpening') site.dialog.open(p, site.documentId);
      if (event.method === 'Page.javascriptDialogClosed') site.dialog.clear();
      if (event.method === 'Page.fileChooserOpened' && site.files) {
        const documentId = site.documentId;
        void site.files.onChooser(p, documentId).catch(error => {
          if (!site.closed && site.documentId === documentId) site.failure = error instanceof Error ? error : new Error(String(error));
        });
      }
      if (event.method === 'Runtime.executionContextCreated') {
        const c = p.context as { id: number; uniqueId: string; auxData?: { frameId?: string; isDefault?: boolean } };
        if (c?.auxData?.isDefault && typeof c.uniqueId === 'string' && c.auxData.frameId) site.contexts.set(c.id, { id: c.id, uniqueId: c.uniqueId, frameId: c.auxData.frameId });
      }
      if (event.method === 'Runtime.executionContextsCleared') { site.contexts.clear(); this.reset(site); }
      if (event.method === 'Runtime.executionContextDestroyed') {
        site.contexts.delete(Number(p.executionContextId)); if (p.executionContextId === site.context?.id) this.reset(site);
      }
      if (event.method === 'Page.frameNavigated') {
        const frame = p.frame as { id: string; parentId?: string; url: string };
        if (!frame.parentId) { site.frameId = frame.id; site.url = frame.url; this.reset(site); }
      }
      if (event.method === 'Page.navigatedWithinDocument' && p.frameId === site.frameId) site.url = String(p.url);
      if (event.method === 'Network.responseReceived') {
        const response = p.response as { url?: string; mimeType?: string };
        if (response?.url) site.resources?.observe(response.url, String(p.type), { frameId: String(p.frameId || site.frameId), requestId: String(p.requestId), mimeType: response.mimeType });
      }
      if (event.method === 'DOM.shadowRootPushed' || event.method === 'DOM.documentUpdated') site.shadowScanned = false;
      if (event.method === 'Inspector.detached' || event.method === 'Inspector.targetCrashed') { site.closed = true; this.invalidated(id); }
    }
  }
  private reset(site: MirrorSite) {
    site.notice = undefined;
    site.dialog.clear();
    site.documentId = randomUUID(); site.objectId = undefined; site.context = undefined; site.failure = undefined; site.shadowScanned = false;
    // A document replacement invalidates queued inputs immediately; release held
    // physical keys/buttons before any input to its replacement can execute.
    const filesReset = site.files?.reset();
    const release = Promise.all([site.queue, filesReset]).then(() => this.releaseInput(site));
    site.queue = release.catch(error => { site.failure = error instanceof Error ? error : new Error(String(error)); });
  }
  private async releaseInput(site: MirrorSite) {
    if (!site.sessionId) return;
    for (const key of site.keys.values()) await site.rpc.call('Input.dispatchKeyEvent', { type: 'keyUp', key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, modifiers: 0 }, site.sessionId, { closeOnTimeout: false });
    site.keys.clear();
    if (site.mouse) await site.rpc.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...site.mouse, buttons: 0, modifiers: 0, clickCount: 1 }, site.sessionId, { closeOnTimeout: false });
    site.mouse = undefined;
  }
  async close(id: string) {
    const site = this.sites.get(id); if (!site) return;
    this.sites.delete(id); site.closed = true;
    const failures: unknown[] = [];
    // A pending confirmation blocks renderer cleanup and the input that opened
    // it. End the revoked interaction with Chrome's dismissal semantics.
    if (site.dialog.current && site.sessionId) {
      try { await site.rpc.call('Page.handleJavaScriptDialog', { accept: false }, site.sessionId, { closeOnTimeout: false }); }
      catch (error) { failures.push(error); }
    }
    // The open/poll caller owns setup errors. Waiting here only ensures a late
    // recorder has cleaned itself up before its CDP session is detached.
    if (site.setup) await Promise.allSettled([site.setup]);
    for (const cleanup of [async () => { if (site.viewport) await site.rpc.call('Emulation.clearDeviceMetricsOverride', {}, site.sessionId, { closeOnTimeout: false }); },
      async () => { await site.queue; await this.releaseInput(site); }, async () => { await site.files?.close(); }, async () => { await site.resources?.close(); }, async () => {
      if (site.objectId) await site.rpc.call('Runtime.callFunctionOn', { objectId: site.objectId, functionDeclaration: MIRROR_DISPATCH, arguments: [{ value: 'close' }, { value: {} }], returnByValue: true }, site.sessionId, { closeOnTimeout: false });
    }, async () => { if (site.sessionId) await site.rpc.call('Target.detachFromTarget', { sessionId: site.sessionId }, undefined, { closeOnTimeout: false }); }]) {
      try { await cleanup(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, '关闭 Chrome 镜像失败');
  }
  async clear() {
    const results = await Promise.allSettled([...this.sites.keys()].map(id => this.close(id)));
    const failures = results.filter(r => r.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(r => r.reason), '关闭全部 Chrome 镜像失败');
  }
}
