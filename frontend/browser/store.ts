import { createStore } from 'zustand/vanilla';
import { browserCatalog, disconnectedBrowser, type BrowserCatalog, type BrowserTab } from '../../shared/browser.ts';
import { errorMessage } from '../../shared/errors.ts';
import { createChannel, type ChannelEnvironment } from '../state/channel.ts';

export function canMirror(tab: BrowserTab) { return tab.supported && /^https?:\/\//i.test(tab.url); }

interface SiteGrant { siteId: string; url: string; token: string; origin: string }
interface BrowserState {
  deviceId: string; name: string; chrome: BrowserCatalog; selected: string | null;
  opened: string[]; creating: boolean; site: SiteGrant | null; opening: boolean; error: string;
}
export function createBrowserWorkspace(env: ChannelEnvironment) {
  const store = createStore<BrowserState>(() => ({ deviceId: '', name: '', chrome: disconnectedBrowser(), selected: null, opened: [], creating: false, site: null, opening: false, error: '' }));
  const channel = createChannel(env);
  let generation = 0, unsubscribe: (() => void) | undefined, unsubscribeChannel: (() => void) | undefined;
  let createdTab: string | undefined, catalogTimer: ReturnType<typeof setTimeout> | undefined;
  const report = (error: unknown) => store.setState({ error: errorMessage(error) });
  const clear = () => {
    ++generation; createdTab = undefined; clearTimeout(catalogTimer);
    channel.failPending('网站选择已改变；未确认的请求不会重发');
    store.setState({ selected: null, creating: false, site: null, opening: false });
  };
  const close = () => {
    clear();
    if (channel.store.getState().connection === 'online') {
      try { channel.send({ type: 'browser-site-close' }); } catch (error) { report(error); }
    }
  };
  const select = async (id: string) => {
    const s = store.getState();
    if (!s.chrome.tabs.some(t => t.id === id && canMirror(t))) { report(new Error('请选择本机已打开的 HTTP/HTTPS 网页')); return; }
    clear(); const current = generation;
    store.setState({ selected: id, opened: s.opened.includes(id) ? s.opened : [...s.opened, id], opening: true, error: '' });
    try {
      const site = await channel.call<SiteGrant>('browser-site-open', { deviceId: s.deviceId, tabId: id, epoch: s.chrome.epoch }, 'browser-site-result', 40_000);
      if (current !== generation) return;
      const url = new URL(site.url);
      if (!['https:', 'http:'].includes(url.protocol) || url.pathname !== '/__linkdeck/enter' || url.search || url.hash || !/^[a-f0-9]{64}$/.test(site.token) || url.hostname === (typeof location === 'undefined' ? '' : location.hostname)) throw new Error('Server 返回的网站入口无效');
      store.setState({ site, opening: false });
    } catch (error) {
      if (current !== generation) return;
      // Also cancel a timed-out open: its late result must not leave an unused live grant.
      close(); store.setState({ selected: id, error: errorMessage(error) });
    }
  };
  // Chrome can publish the target before or after acknowledging creation. Only
  // attach once the catalog confirms an HTTP(S) page in this device generation.
  const selectCreated = () => {
    const tab = store.getState().chrome.tabs.find(t => t.id === createdTab && canMirror(t));
    if (tab) void select(tab.id);
  };
  const create = async (url: string) => {
    const { chrome, deviceId, creating } = store.getState();
    if (creating) return;
    const current = generation;
    store.setState({ creating: true, error: '' });
    try {
      if (chrome.status !== 'ready') throw new Error('请先在本机客户端连接 Chrome');
      const result = await channel.call<{ targetId: string }>('browser-call', { deviceId, epoch: chrome.epoch, action: { op: 'create', url } }, 'browser-result', 20_000);
      if (current !== generation) return;
      if (!result?.targetId) throw new Error('Chrome 未返回新标签页');
      createdTab = result.targetId;
      catalogTimer = setTimeout(() => {
        createdTab = undefined;
        store.setState({ creating: false, error: 'Chrome 已创建标签页，但尚未提供可访问的网页。请从本机标签页列表重新选择。' });
      }, 15_000);
      selectCreated();
    } catch (error) {
      if (current === generation) { store.setState({ creating: false }); report(error); }
    }
  };
  const closeTab = (id: string) => {
    const { opened, selected } = store.getState(), index = opened.indexOf(id);
    const remaining = opened.filter(tab => tab !== id);
    store.setState({ opened: remaining });
    if (id !== selected) return;
    const next = remaining[Math.min(index, remaining.length - 1)];
    if (next) void select(next); else close();
  };
  return {
    create, closeTab, store, channel, select, close, report,
    switchDevice() { close(); store.setState({ deviceId: '', name: '', chrome: disconnectedBrowser(), opened: [] }); },
    start() {
      if (unsubscribe) return;
      unsubscribe = channel.subscribe(message => {
        const s = store.getState();
        if (message.type === 'catalog') {
          const id = env.credentials()[0]?.deviceId ?? '';
          const device = (message.devices as { id: string; name: string; chrome?: unknown }[]).find(d => d.id === id);
          const chrome = device?.chrome ? browserCatalog(device.chrome) : disconnectedBrowser();
          const changed = id !== s.deviceId || chrome.epoch !== s.chrome.epoch;
          const available = new Set(chrome.tabs.filter(canMirror).map(t => t.id));
          if (changed || (s.selected && !available.has(s.selected))) clear();
          store.setState({ deviceId: id, name: device?.name ?? '', chrome, opened: changed ? [] : s.opened.filter(t => available.has(t)) });
          selectCreated();
        } else if (message.type === 'browser-site-closed') {
          // An old session closes while its replacement is opening; the new open has its own correlation ID.
          if (!s.opening && (!message.siteId || message.siteId === s.site?.siteId)) { store.setState({ site: null }); report(message.reason); }
        } else if (message.type === 'detached') { clear(); report(message.reason); }
        else if (message.type === 'error') report(message.error);
      });
      unsubscribeChannel = channel.store.subscribe((s, previous) => {
        if (s.connection !== 'online' && previous.connection === 'online') { clear(); store.setState({ chrome: disconnectedBrowser(), opened: [] }); }
      });
      channel.start();
    },
    stop() { close(); channel.stop(); unsubscribe?.(); unsubscribeChannel?.(); unsubscribe = unsubscribeChannel = undefined; },
  };
}
export type BrowserWorkspace = ReturnType<typeof createBrowserWorkspace>;
