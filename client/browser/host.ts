import { randomUUID } from 'node:crypto';
import timers from 'node:timers/promises';
import { browserAction, browserCatalog, browserFrame, browserWatches, disconnectedBrowser, MAX_BROWSER_TABS, supportedBrowserUrl, type BrowserCatalog, type BrowserFrame, type BrowserWatch } from '../../shared/browser.ts';
import { errorMessage } from '../../shared/errors.ts';
import { requireId } from '../../shared/protocol.ts';
import { ChromeCdp, type CdpConnection, type CdpEvent, type CdpFactory } from './cdp.ts';
import { discoverChrome, openChromeSetup } from './discovery.ts';
import { ChromeSites } from './site.ts';

const SETUP_POLL_MS = 1000;
const SETUP_TIMEOUT_MS = 120_000;

interface Page {
  rpc: CdpConnection;
  watch: BrowserWatch; sessionId?: string; closed: boolean; failed?: boolean; lastFrame: number; sequence: number; width: number; height: number; queue: Promise<unknown>; queued: number;
  frameTimer?: ReturnType<typeof setTimeout>; pendingFrame?: { data: unknown; width: unknown; height: unknown };
  keys: Map<string, { key: string; code: string; keyCode: number }>;
  mouse?: { x: number; y: number; button: 'left' | 'middle' | 'right' | 'none' };
}
interface HostEvents { catalog(value: BrowserCatalog): void; frame(value: BrowserFrame): void; streamError(tabId: string, streamId: string, error: string): void; siteInvalidated?(id: string): void }

/** Owned by Electron, independently of the relay. Losing the network releases subscriptions, not Chrome consent. */
export class BrowserHost {
  state = disconnectedBrowser();
  private rpc?: CdpConnection;
  private revision = 0;
  private pages = new Map<string, Page>();
  private desired = new Map<string, BrowserWatch>();
  private reconciling: Promise<void> = Promise.resolve();
  private stopping?: Promise<void>;
  private connecting?: AbortController;
  readonly sites: ChromeSites;
  constructor(private events: HostEvents, private factory: CdpFactory = (url, events) => new ChromeCdp(url, events), private discover = discoverChrome, private openSetup = openChromeSetup) {
    this.sites = new ChromeSites(() => {
      if (!this.rpc || this.state.status !== 'ready' || !this.state.epoch) throw new Error('Chrome 尚未就绪');
      return { rpc: this.rpc, epoch: this.state.epoch, tabs: this.state.tabs };
    }, id => this.events.siteInvalidated?.(id));
  }
  private publish(value: BrowserCatalog) { this.state = browserCatalog(value); this.events.catalog(this.state); }
  private async endpoint(signal: AbortSignal) {
    let found = await this.discover();
    signal.throwIfAborted();
    if (found.endpoint) return found.endpoint;
    if (!found.installed) throw new Error('未检测到 Google Chrome，请先安装稳定版 Chrome 144 或更新版本');
    this.publish({ status: 'connecting', detail: '请在 Chrome 中开启「远程调试」，开启后会自动继续连接，无需返回重试。', epoch: null, tabs: [] });
    await this.openSetup();
    signal.throwIfAborted();
    // Poll only discovery after this local click. Opening a socket repeatedly would repeat consent prompts.
    for (let elapsed = 0; elapsed < SETUP_TIMEOUT_MS; elapsed += SETUP_POLL_MS) {
      await timers.setTimeout(SETUP_POLL_MS, undefined, { signal });
      found = await this.discover();
      signal.throwIfAborted();
      if (found.endpoint) return found.endpoint;
    }
    throw new Error('等待开启远程调试超时，请在 Chrome 设置中开启后重新点击「一键开启」');
  }
  async connect() {
    if (this.stopping) throw new Error('正在断开 Chrome，请稍后重新连接');
    if (this.state.status === 'ready') return this.state;
    if (this.state.status === 'connecting') throw new Error('正在开启 Chrome 接入，请在 Chrome 中完成设置或取消');
    const revision = ++this.revision;
    const attempt = new AbortController();
    this.connecting = attempt;
    this.publish({ status: 'connecting', detail: '正在检测本机 Chrome…', epoch: null, tabs: [] });
    try {
      const endpoint = await this.endpoint(attempt.signal);
      attempt.signal.throwIfAborted();
      this.publish({ status: 'connecting', detail: '正在连接 Chrome；如出现授权弹窗，请点击「允许」，随后会自动完成接入。', epoch: null, tabs: [] });
      const rpc = this.factory(endpoint, {
        event: event => { if (revision === this.revision) this.event(event); },
        closed: error => { if (revision === this.revision) this.failed(error); },
      });
      this.rpc = rpc;
      await rpc.connect();
      attempt.signal.throwIfAborted();
      const version = await rpc.call('Browser.getVersion');
      attempt.signal.throwIfAborted();
      if (typeof version.product !== 'string' || !/^Chrome\//.test(version.product)) throw new Error('调试入口不是 Google Chrome');
      await rpc.call('Target.setDiscoverTargets', { discover: true });
      attempt.signal.throwIfAborted();
      const result = await rpc.call('Target.getTargets');
      if (revision !== this.revision) throw new Error('Chrome 接入已取消');
      if (!Array.isArray(result.targetInfos)) throw new Error('Chrome 未返回标签页目录');
      const tabs = result.targetInfos.filter(t => t.type === 'page').map(t => this.tab(t));
      this.publish({ status: 'ready', detail: 'Chrome 已连接；远程网站请求使用本机账号与网络', epoch: randomUUID(), tabs });
      return this.state;
    } catch (error) {
      const failure = attempt.signal.aborted ? attempt.signal.reason : error;
      if (revision === this.revision) this.failed(failure);
      throw failure;
    } finally { if (this.connecting === attempt) this.connecting = undefined; }
  }
  private failed(error: Error) {
    ++this.revision;
    this.connecting?.abort(error);
    const rpc = this.rpc; this.rpc = undefined;
    this.desired.clear(); for (const p of this.pages.values()) { p.closed = true; clearTimeout(p.frameTimer); }
    this.pages.clear(); rpc?.close();
    this.publish({ status: 'error', detail: errorMessage(error).slice(0, 800), epoch: null, tabs: [] });
  }
  disconnect(): Promise<void> {
    if (this.stopping) return this.stopping;
    ++this.revision;
    this.connecting?.abort(new Error('Chrome 接入已取消'));
    const rpc = this.rpc, pages = [...this.pages.values()]; this.rpc = undefined;
    this.desired.clear(); for (const p of pages) { p.closed = true; clearTimeout(p.frameTimer); }
    this.pages.clear();
    this.publish(disconnectedBrowser());
    if (!pages.length) { rpc?.close(); return Promise.resolve(); }
    const stop = Promise.all(pages.map(page => this.disposePage(page))).then(() => {}).finally(() => { rpc?.close(); this.stopping = undefined; });
    this.stopping = stop;
    return stop;
  }
  private tab(info: Record<string, unknown>) {
    const url = String(info.url ?? '').slice(0, 4096);
    return { id: requireId(info.targetId), title: String(info.title ?? '').slice(0, 300), url, supported: supportedBrowserUrl(url) };
  }
  private event(event: CdpEvent) {
    this.sites.event(event);
    const { method, params, sessionId } = event;
    if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged' || method === 'Target.targetDestroyed') {
      if (this.state.status !== 'ready') return;
      const info = params.targetInfo as Record<string, unknown> | undefined;
      if (info && info.type !== 'page') return;
      const id = requireId(info?.targetId ?? params.targetId);
      const existing = this.state.tabs.some(t => t.id === id);
      const tabs = !info ? this.state.tabs.filter(t => t.id !== id)
        : existing ? this.state.tabs.map(t => t.id === id ? this.tab(info) : t) : [...this.state.tabs, this.tab(info)];
      if (tabs.length > MAX_BROWSER_TABS) { this.failed(new Error(`Chrome 标签页超过 ${MAX_BROWSER_TABS} 个，请减少标签页后重连`)); return; }
      this.publish({ ...this.state, tabs });
      if (!info || !supportedBrowserUrl(String(info.url))) {
        this.desired.delete(id);
        const page = this.pages.get(id);
        if (page) {
          page.closed = true; clearTimeout(page.frameTimer); this.pages.delete(id);
          // A destroyed target already lost its session; only navigation to a restricted page needs detaching.
          if (info) void this.disposePage(page);
        }
      }
      return;
    }
    if (method === 'Target.detachedFromTarget') {
      const detached = [...this.pages.values()].find(p => p.sessionId === params.sessionId);
      if (detached && !detached.closed && !detached.failed) {
        this.streamError(detached, new Error('标签页调试被 Chrome 断开，请重新打开此标签页'));
        detached.closed = true; clearTimeout(detached.frameTimer);
        detached.sessionId = undefined;
      }
      return;
    }
    const page = [...this.pages.values()].find(p => p.sessionId === sessionId);
    if (!page || page.closed || page.failed) return;
    if (method === 'Page.screencastFrame') {
      // Acknowledge Chrome promptly and drop excess frames; never queue video behind user commands.
      void this.rpc?.call('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId).catch(error => this.streamError(page, error));
      const metadata = params.metadata as Record<string, number>;
      page.pendingFrame = { data: params.data, width: metadata?.deviceWidth, height: metadata?.deviceHeight };
      if (!page.frameTimer) page.frameTimer = setTimeout(() => {
        page.frameTimer = undefined;
        const latest = page.pendingFrame; page.pendingFrame = undefined;
        if (latest) this.frame(page, latest.data, latest.width, latest.height);
      }, Math.max(0, 100 - (Date.now() - page.lastFrame)));
    } else if (method === 'Inspector.detached' || method === 'Inspector.targetCrashed') this.streamError(page, new Error('标签页调试已断开或页面崩溃，请重新打开此标签页'));
    else if (method === 'Page.javascriptDialogOpening') this.events.streamError(page.watch.tabId, page.watch.streamId, '网页弹出对话框，请在本机处理后继续');
  }
  private frame(page: Page, data: unknown, width: unknown, height: unknown) {
    if (page.closed || page.failed || this.pages.get(page.watch.tabId) !== page) return;
    try {
      const frame = browserFrame({ type: 'browser-frame', ...page.watch, sequence: ++page.sequence, data, width, height });
      page.width = frame.width; page.height = frame.height; page.lastFrame = Date.now();
      this.events.frame(frame);
    } catch (error) { this.streamError(page, error); }
  }
  private streamError(page: Page, error: unknown) {
    if (page.closed) return;
    this.events.streamError(page.watch.tabId, page.watch.streamId, errorMessage(error).slice(0, 700));
  }
  watch(input: unknown) {
    const watches = browserWatches(input);
    this.desired = new Map(watches.map(w => [w.tabId, w]));
    // Update leases synchronously so queued commands lose permission immediately.
    for (const [id, page] of this.pages) {
      const next = this.desired.get(id);
      if (next?.leaseId !== page.watch.leaseId && page.watch.leaseId) {
        // Release held keys/buttons after in-flight input, before a new controller can send anything.
        const reset = page.queue.then(() => this.releaseInput(page));
        page.queue = reset.catch(error => this.streamError(page, error));
      }
      if (next?.streamId === page.watch.streamId) page.watch = next;
      else { page.closed = true; clearTimeout(page.frameTimer); }
    }
    const revision = this.revision;
    const run = this.reconciling.then(() => { if (revision === this.revision) return this.reconcile(revision); });
    this.reconciling = run.catch(error => { if (revision === this.revision && this.state.status === 'ready') this.failed(error as Error); });
    return run;
  }
  private async disposePage(page: Page) {
    const sessionId = page.sessionId;
    if (!sessionId) return;
    // Revoke this session before awaiting cleanup, so stale frames and concurrent cleanup cannot reuse it.
    page.sessionId = undefined;
    try { await page.queue; await this.releaseInput(page, sessionId); await page.rpc.call('Target.detachFromTarget', { sessionId }, undefined, { closeOnTimeout: false }); }
    catch (error) {
      // Cleanup failure is observable locally even after the remote subscription was revoked.
      const detail = `停止页面调试失败：${errorMessage(error).slice(0, 500)}`;
      if (!this.rpc || this.rpc === page.rpc) this.publish({ ...this.state, detail });
    }
  }
  private async releaseInput(page: Page, sessionId = page.sessionId) {
    const rpc = page.rpc;
    if (!sessionId) return;
    for (const key of page.keys.values()) await rpc.call('Input.dispatchKeyEvent', { type: 'keyUp', key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, modifiers: 0 }, sessionId);
    page.keys.clear();
    if (page.mouse) await rpc.call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...page.mouse, buttons: 0, modifiers: 0, clickCount: 1 }, sessionId);
    page.mouse = undefined;
  }
  private async reconcile(revision: number) {
    for (const [id, page] of this.pages) if (page.closed || !this.desired.has(id)) { this.pages.delete(id); await this.disposePage(page); }
    const rpc = this.rpc;
    if (!rpc || this.state.status !== 'ready' || revision !== this.revision) return;
    for (const watch of this.desired.values()) {
      if (revision !== this.revision) return;
      if (this.pages.has(watch.tabId)) continue;
      if (!this.state.tabs.some(t => t.id === watch.tabId && t.supported)) continue;
      const page: Page = { rpc, watch, closed: false, lastFrame: 0, sequence: 0, width: 0, height: 0, queue: Promise.resolve(), queued: 0, keys: new Map() };
      this.pages.set(watch.tabId, page);
      try {
        // Remote selection must wake Chrome's inactive tab before renderer-side Page commands can reply.
        await rpc.call('Target.activateTarget', { targetId: watch.tabId });
        if (page.closed || this.rpc !== rpc) continue;
        const result = await rpc.call('Target.attachToTarget', { targetId: watch.tabId, flatten: true });
        page.sessionId = requireId(result.sessionId);
        if (page.closed || this.rpc !== rpc) { await this.disposePage(page); continue; }
        await rpc.call('Page.enable', {}, page.sessionId, { closeOnTimeout: false });
        if (page.closed || this.rpc !== rpc) { await this.disposePage(page); continue; }
        await rpc.call('Page.startScreencast', { format: 'jpeg', quality: 65, maxWidth: 1440, maxHeight: 1000, everyNthFrame: 1 }, page.sessionId, { closeOnTimeout: false });
        if (page.closed || this.rpc !== rpc) await this.disposePage(page);
      } catch (error) {
        this.streamError(page, new Error(`标签页画面接入失败，可点击「重新连接页面」重试：${errorMessage(error)}`));
        // Keep the failed subscription until an explicit reselect gives it a new stream; lease updates must not retry it.
        page.failed = true; clearTimeout(page.frameTimer); page.pendingFrame = undefined;
        await this.disposePage(page);
      }
    }
  }
  async command(input: Record<string, unknown>) {
    const action = browserAction(input.action);
    if (!this.rpc || this.state.status !== 'ready' || input.epoch !== this.state.epoch) throw new Error('Chrome 连接已改变，请重新打开浏览器');
    if (action.op === 'create') {
      if (this.state.tabs.length >= MAX_BROWSER_TABS) throw new Error('标签页数量已达上限');
      return this.rpc.call('Target.createTarget', { url: action.url });
    }
    const rpc = this.rpc;
    await this.reconciling;
    if (this.rpc !== rpc) throw new Error('Chrome 接入已改变');
    const page = this.pages.get(requireId(input.sessionId));
    const leaseId = requireId(input.leaseId);
    const check = () => {
      if (this.rpc !== rpc || page?.closed || page?.failed || !page?.sessionId || page.watch.leaseId !== leaseId || input.streamId !== page.watch.streamId || !this.state.tabs.some(t => t.id === input.sessionId && t.supported)) throw new Error('标签页未就绪或控制权已失效');
    };
    check();
    if (page!.queued >= 24) throw new Error('浏览器操作过快，请稍后重试');
    page!.queued++;
    const run = page!.queue.then(async () => {
      check();
      const call = (method: string, params: Record<string, unknown> = {}) => rpc.call(method, params, page!.sessionId);
      switch (action.op) {
        case 'reset-input': await this.releaseInput(page!); return {};
        case 'navigate': {
          const result = await call('Page.navigate', { url: action.url });
          if (result.errorText) throw new Error(String(result.errorText));
          return result;
        }
        case 'reload': return call('Page.reload');
        case 'activate': return rpc.call('Target.activateTarget', { targetId: input.sessionId });
        case 'close': {
          const result = await rpc.call('Target.closeTarget', { targetId: input.sessionId });
          if (result.success !== true) throw new Error('Chrome 未关闭标签页');
          return result;
        }
        case 'back': case 'forward': {
          const history = await call('Page.getNavigationHistory');
          const entries = history.entries as { id: number }[];
          const entry = entries?.[Number(history.currentIndex) + (action.op === 'back' ? -1 : 1)];
          if (!entry) throw new Error(action.op === 'back' ? '没有上一页' : '没有下一页');
          check(); return call('Page.navigateToHistoryEntry', { entryId: entry.id });
        }
        case 'text': return call('Input.insertText', { text: action.text });
        case 'key': {
          if (action.kind === 'keyDown') page!.keys.set(action.code || action.key, action);
          else page!.keys.delete(action.code || action.key);
          return call('Input.dispatchKeyEvent', { type: action.kind, key: action.key, code: action.code, modifiers: action.modifiers, windowsVirtualKeyCode: action.keyCode,
            ...(action.kind === 'keyDown' && action.key === 'Enter' && !action.modifiers && { text: '\r', unmodifiedText: '\r' }) });
        }
        case 'mouse': {
          if (!page!.width || action.x > page!.width || action.y > page!.height) throw new Error('页面尺寸已改变，请等待新画面');
          // Screencast device dimensions are DIPs; Input expects CSS pixels and applies Chrome/pinch zoom itself.
          // Read current metrics here because Chrome can change zoom without changing the screencast dimensions.
          const metrics = await rpc.call('Page.getLayoutMetrics', {}, page!.sessionId, { closeOnTimeout: false });
          check();
          const viewport = metrics.cssVisualViewport as { zoom?: number; scale?: number } | undefined;
          const zoom = viewport?.zoom;
          if (typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom <= 0 || typeof viewport?.scale !== 'number' || !Number.isFinite(viewport.scale) || viewport.scale <= 0) throw new Error('无法读取页面缩放比例，请重新连接页面');
          const scale = zoom * viewport.scale, x = action.x / scale, y = action.y / scale;
          if (action.kind === 'mousePressed') page!.mouse = { x, y, button: action.button };
          else if (action.kind === 'mouseReleased') page!.mouse = undefined;
          return call('Input.dispatchMouseEvent', { type: action.kind, x, y, button: action.button, buttons: action.buttons, modifiers: action.modifiers, clickCount: action.clickCount,
            ...(action.kind === 'mouseWheel' && { deltaX: action.deltaX, deltaY: action.deltaY }) });
        }
      }
    });
    page!.queue = run.catch(() => { /* The caller receives the failure; only the queue tail is recovered. */ });
    try { return await run; } finally { page!.queued--; }
  }
}
