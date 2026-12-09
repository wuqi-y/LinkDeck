// 远程浏览器为实验性功能，因交互体验不佳，暂不开放入口。
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useStore } from 'zustand';
import { browserUrl, type BrowserTab } from '../../shared/browser.ts';
import { browserEnvironment } from '../state/channel.ts';
import { DeviceSwitcher } from '../devices/DeviceSwitcher.tsx';
import { useDeviceAccess } from '../devices/access.tsx';
import { Icon } from '../components/Icon.tsx';
import { useTheme } from '../ui/preferences.ts';
import { canMirror, createBrowserWorkspace, type BrowserWorkspace } from './store.ts';

type Site = NonNullable<ReturnType<BrowserWorkspace['store']['getState']>['site']>;
type Navigation = 'back' | 'forward' | 'navigate' | 'reload';

const matches = (tab: BrowserTab, value: string) =>
  (tab.title + ' ' + tab.url).toLowerCase().includes(value.trim().toLowerCase());

function SiteSurface({ site, model, frame }: { site: Site; model: BrowserWorkspace; frame: RefObject<HTMLIFrameElement | null> }) {
  const form = useRef<HTMLFormElement>(null), submitted = useRef(false);
  useEffect(() => {
    if (submitted.current) return;
    // Keep the single-use grant out of URLs and avoid resubmission in StrictMode.
    submitted.current = true;
    try { form.current!.submit(); } catch (error) { model.close(); model.report(error); }
  }, [site, model]);
  return <div className="br-surface">
    <iframe ref={frame} name={'site-' + site.siteId} title="本机网页镜像" className="br-native-frame"
      sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />
    <form ref={form} action={site.url} method="post" target={'site-' + site.siteId} hidden><input name="token" type="hidden" value={site.token} readOnly /></form>
  </div>;
}

function TabEntry({ tab }: { tab: BrowserTab }) {
  return <><span className="br-site-icon"><Icon name="globe" size={17} /></span>
    <span className="br-entry-text"><strong>{tab.title || tab.url}</strong><small>{tab.url}</small></span></>;
}

function StartPage({ model }: { model: BrowserWorkspace }) {
  const { chrome } = useStore(model.store);
  const [query, setQuery] = useState('');
  const tabs = chrome.tabs.filter(tab => matches(tab, query));
  return <div className="br-start"><div className="br-start-inner">
    <h1><img src="/logo.svg" alt="" />LinkDeck</h1>
    <label className="br-search"><Icon name="search" /><input type="search" value={query} placeholder="搜索本机标签页" aria-label="搜索本机标签页"
      onChange={e => setQuery(e.target.value)} onKeyDown={e => {
        const first = tabs.find(canMirror);
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && first) void model.select(first.id);
      }} /></label>
    <h2>本机 Chrome 标签页 <span>{tabs.length}</span></h2>
    <div className="br-catalog">{tabs.map(tab => <button type="button" key={tab.id} disabled={!canMirror(tab)}
      title={canMirror(tab) ? tab.url : '仅支持 HTTP/HTTPS 网页'} onClick={() => void model.select(tab.id)}><TabEntry tab={tab} /></button>)}</div>
    {!tabs.length && <p className="br-empty">{chrome.status !== 'ready' ? chrome.detail : query ? '没有匹配的标签页' : '在地址栏输入网址，打开第一个标签页。'}</p>}
  </div></div>;
}

function addressUrl(text: string) {
  const value = text.trim();
  // Accept intranet hosts and host:port while keeping explicit non-web schemes out.
  const hostPort = /^[\w.-]+:\d+(?:[/?#]|$)/.test(value);
  const hasScheme = /^[a-z][\w+.-]*:/i.test(value);
  if (!value || /\s/.test(value) || (hasScheme && !hostPort && !/^https?:\/\//i.test(value))) throw new Error('请输入 HTTP 或 HTTPS 网址');
  return browserUrl(hasScheme && !hostPort ? value : 'https://' + value);
}

function BrowserWindow({ model }: { model: BrowserWorkspace }) {
  const s = useStore(model.store), connection = useStore(model.channel.store);
  const { theme, toggle } = useTheme('#dce5f3', '#282a2d');
  const tab = s.chrome.tabs.find(t => t.id === s.selected);
  const [draft, setDraft] = useState<string | null>(null), [highlight, setHighlight] = useState(-1);
  const [controls, setControls] = useState<{ id: string; ready: boolean; back: boolean; forward: boolean }>();
  const input = useRef<HTMLInputElement>(null), frame = useRef<HTMLIFrameElement>(null);
  const menu = useRef<HTMLDetailsElement>(null), strip = useRef<HTMLDivElement>(null);
  const available = !!s.site && controls?.id === s.site.siteId && controls.ready;
  const url = tab?.url ?? '', suggestions = draft === null ? [] : s.chrome.tabs.filter(t => canMirror(t) && matches(t, draft === url ? '' : draft)).slice(0, 7);
  const select = (id: string) => { setDraft(null); if (id !== s.selected || !s.site) void model.select(id); };
  const navigate = (op: Navigation, address?: string) => {
    if (!available || !s.site) return;
    frame.current?.contentWindow?.postMessage({ type: 'linkdeck-navigate', op, url: address }, new URL(s.site.url).origin);
  };
  const newTab = () => {
    if (s.selected || s.creating) model.close();
    input.current?.focus(); input.current?.select();
    setDraft(''); setHighlight(-1);
  };
  const dismiss = () => { setDraft(null); setHighlight(-1); };
  const submit = () => {
    if (draft === null) return;
    const match = suggestions[highlight] ?? (draft.trim() && !/[.:/]/.test(draft) ? suggestions[0] : undefined);
    if (match) { select(match.id); input.current?.blur(); return; }
    try {
      const address = addressUrl(draft);
      if (s.selected) {
        if (!available) throw new Error('请先重新连接当前页面');
        navigate('navigate', address);
      } else void model.create(address);
      dismiss(); input.current?.blur();
    } catch (error) { model.report(error); }
  };
  useEffect(() => {
    const site = s.site;
    if (!site) return;
    const origin = new URL(site.url).origin;
    const receive = (e: MessageEvent) => {
      if (e.origin !== origin || e.source !== frame.current?.contentWindow || e.data?.type !== 'linkdeck-toolbar') return;
      setControls({ id: site.siteId, ready: e.data.ready === true, back: e.data.back === true, forward: e.data.forward === true });
      if (typeof e.data.error === 'string') model.report(e.data.error);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [s.site, model]);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [s.selected]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault(); input.current?.focus(); input.current?.select();
      }
      if (e.key === 'Escape' && menu.current?.open) {
        menu.current.open = false; menu.current.querySelector('summary')?.focus();
      }
    };
    const outside = (e: PointerEvent) => { if (menu.current?.open && !menu.current.contains(e.target as Node)) menu.current.open = false; };
    const blur = () => { if (menu.current) menu.current.open = false; };
    document.addEventListener('keydown', key); document.addEventListener('pointerdown', outside); window.addEventListener('blur', blur);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', outside); window.removeEventListener('blur', blur); };
  }, []);
  const opened = s.opened.map(id => s.chrome.tabs.find(t => t.id === id)).filter((t): t is BrowserTab => !!t);
  const status = s.chrome.status === 'ready' ? '本机 Chrome 已连接' : connection.connection === 'online' ? s.chrome.detail : '正在连接设备…';
  return <main className="br-app">
    <header className="br-header">
      <a href="/" className="br-home" title="LinkDeck 首页" aria-label="LinkDeck 首页"><img src="/logo.svg" alt="" /></a>
      <div className="br-strip" ref={strip} aria-label="工作区标签页" role="navigation" onKeyDown={e => {
        const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.br-tab-select'));
        const i = tabs.indexOf(e.target as HTMLButtonElement);
        if (i < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + tabs.length + (e.key === 'ArrowRight' ? 1 : -1)) % tabs.length;
        tabs[next].focus(); tabs[next].click();
      }}>
        {opened.map(t => <div className={'br-tab' + (t.id === s.selected ? ' active' : '')} key={t.id}>
          <button type="button" className="br-tab-select" aria-current={t.id === s.selected ? 'page' : undefined} title={t.title + '\n' + t.url} onClick={() => select(t.id)}>
            <Icon name="globe" size={15} /><span>{t.title || t.url}</span></button>
          <button type="button" className="br-tab-close" title="关闭工作区标签页" aria-label={'关闭工作区标签页 ' + (t.title || t.url)} onClick={() => { dismiss(); model.closeTab(t.id); }}><Icon name="close" size={13} /></button>
        </div>)}
        {!s.selected && <div className="br-tab active"><button type="button" className="br-tab-select" aria-current="page" onClick={newTab}><Icon name="globe" size={15} /><span>新标签页</span></button></div>}
      </div>
      <button className="br-icon br-add" type="button" title="新标签页" aria-label="新标签页" onClick={newTab}><Icon name="plus" size={17} /></button>
    </header>
    <div className="br-toolbar">
      <button type="button" className="br-icon" title="后退" aria-label="后退" disabled={!available || !controls?.back} onClick={() => navigate('back')}><Icon name="back" size={18} /></button>
      <button type="button" className="br-icon br-forward" title="前进" aria-label="前进" disabled={!available || !controls?.forward} onClick={() => navigate('forward')}><Icon name="back" size={18} /></button>
      <button type="button" className="br-icon" title={available ? '刷新网页' : '重新连接当前页面'} aria-label={available ? '刷新网页' : '重新连接当前页面'} disabled={!tab || s.opening}
        onClick={() => { if (available) navigate('reload'); else if (tab) void model.select(tab.id); }}><Icon name="reload" size={17} /></button>
      <div className="br-omni" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) dismiss(); }}>
        <Icon name={draft === null && tab ? 'globe' : 'search'} size={16} />
        <input ref={input} type="text" inputMode="url" spellCheck={false} autoComplete="off" autoCapitalize="none" role="combobox"
          aria-label="本机网站地址" aria-autocomplete="list" aria-expanded={suggestions.length > 0} aria-controls={suggestions.length ? "br-suggestions" : undefined}
          aria-activedescendant={highlight >= 0 && suggestions[highlight] ? 'br-option-' + highlight : undefined}
          value={draft ?? url} placeholder="输入网址或搜索已打开的标签页" disabled={s.creating}
          onFocus={e => { setDraft(url); setHighlight(-1); e.target.select(); }}
          onChange={e => { setDraft(e.target.value); setHighlight(-1); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') { dismiss(); e.currentTarget.blur(); }
            if (e.key === 'Enter') { e.preventDefault(); submit(); }
            if (suggestions.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
              e.preventDefault(); setHighlight(i => e.key === 'ArrowDown' ? (i + 1) % suggestions.length : (i <= 0 ? suggestions.length - 1 : i - 1));
            }
          }} />
        {suggestions.length > 0 && <div id="br-suggestions" className="br-suggestions" role="listbox" aria-label="匹配的本机标签页">
          {suggestions.map((t, i) => <button type="button" key={t.id} id={'br-option-' + i} role="option" aria-selected={highlight === i}
            onMouseDown={e => e.preventDefault()} onClick={() => { select(t.id); input.current?.blur(); }}><TabEntry tab={t} /></button>)}
        </div>}
      </div>
      <DeviceSwitcher channel={model.channel} onSwitch={model.switchDevice} />
      <details ref={menu} className="br-menu"><summary className="br-icon" title="浏览器菜单" aria-label="浏览器菜单"><Icon name="more" size={20} /></summary>
        <div className="br-menu-panel" onClick={() => { if (menu.current) menu.current.open = false; }}>
          <button disabled={!tab} onClick={() => tab && void model.select(tab.id)}><Icon name="reload" size={16} />重新连接镜像</button>
          <button disabled={!s.selected && !s.creating} onClick={() => model.close()}><Icon name="close" size={16} />停止访问</button>
          <button onClick={toggle}><Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} />{theme === 'dark' ? '切换浅色外观' : '切换深色外观'}</button>
          <nav aria-label="切换工作区"><a href="/terminal"><Icon name="terminal" size={16} />终端</a><a href="/codex"><Icon name="codex" size={16} />Codex</a><a href="/agy"><Icon name="antigravity" size={16} />Antigravity</a></nav>
        </div></details>
    </div>
    {(s.error || connection.error) && <div className="br-error" role="alert"><span>{s.error || connection.error}</span><button className="br-icon" type="button" aria-label="关闭提示" onClick={() => { model.store.setState({ error: '' }); model.channel.store.setState({ error: '' }); }}><Icon name="close" size={16} /></button></div>}
    {s.site ? <SiteSurface key={s.site.siteId} site={s.site} model={model} frame={frame} /> :
      s.selected || s.creating ? <div className="br-wait" role="status"><Icon name="globe" size={32} /><strong>{s.creating ? '正在本机创建标签页…' : s.opening ? '正在连接本机网页…' : '镜像连接已结束'}</strong>
        {!s.opening && tab && <button onClick={() => void model.select(tab.id)}>重新连接</button>}</div> : <StartPage model={model} />}
    <footer className="br-status"><span><i data-ready={s.chrome.status === 'ready'} />{status}</span><span>网页操作使用本机账号权限</span></footer>
  </main>;
}

export function BrowserPage({ workspace }: { workspace?: BrowserWorkspace }) {
  const [model] = useState(() => workspace ?? createBrowserWorkspace(browserEnvironment));
  const scope = useStore(model.store, s => JSON.stringify([s.deviceId, s.chrome.epoch]));
  useDeviceAccess(model.channel);
  useEffect(() => {
    model.start();
    const hide = () => model.stop(), show = (e: PageTransitionEvent) => { if (e.persisted) model.start(); }, online = () => model.channel.reconnect();
    window.addEventListener('pagehide', hide); window.addEventListener('pageshow', show); window.addEventListener('online', online);
    return () => { window.removeEventListener('pagehide', hide); window.removeEventListener('pageshow', show); window.removeEventListener('online', online); model.stop(); };
  }, [model]);
  return <BrowserWindow key={scope} model={model} />;
}
