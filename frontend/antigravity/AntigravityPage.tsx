import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useStore } from 'zustand';
import { createAntigravity, type Antigravity } from './store.ts';
import { AntigravityView, type AntigravityViewBindings } from './AntigravityView.tsx';
import { AgyQuestionPanel } from './AgyQuestionPanel.tsx';
import { ComposerQuotaBorder } from './ComposerQuotaBorder.tsx';
import { customSelect } from '../renderers/agy-select.ts';
import { modelPicker } from '../renderers/agy-models.ts';
import { projectTree } from '../renderers/agy-tree.ts';
import { queueCard } from '../renderers/agy-queue.ts';
import { fileViewer } from '../renderers/agy-file-viewer.ts';
import { selectModelQuota } from '../renderers/agy-usage.ts';
import { renderTimeline, mergeLiveRows, disposeTimeline } from '../renderers/agy-timeline.ts';
import { mountTimelineImages } from '../renderers/agy-timeline-images.ts';
import { mountPanel } from '../renderers/plugin-panel.ts';
import type { Panel } from '../renderers/types.ts';
import { useChannel } from '../ui/lifecycle.ts';
import { readPreference, replayAnimation, useMedia, useTheme, writePreference } from '../ui/preferences.ts';
import { useIsMobile } from '../ui/viewport.ts';
import { usePresence } from '../ui/presence.ts';
import { useLeftEdgeSwipe, useSwipeDismiss } from '../ui/gesture.ts';
import { errorMessage } from '../../shared/errors.ts';
import { pastedFiles } from '../ui/attachments.ts';
import { useComposerDraft } from '../ui/composer-draft.ts';
import { saveSent } from '../ui/SentHistory.tsx';
import { AttachButton, AttachmentTray } from '../components/AttachmentTray.tsx';
import { LoadingStatus } from '../components/LoadingStatus.tsx';
import { LoadOlder } from '../components/LoadOlder.tsx';
import { DeviceSwitcher } from '../devices/DeviceSwitcher.tsx';
import { useDeviceAccess } from '../devices/access.tsx';

// scrollTop can be fractional; a small upward scroll still means the user is reading.
function atBottom(list: HTMLElement) {
  return list.scrollHeight - list.scrollTop - list.clientHeight <= 1;
}

// Each DOM renderer owns only its empty content slot. React owns the page,
// lifecycle and controls; the Zustand store owns all transport/business state.
export function AntigravityPage({ client: supplied }: { client?: Antigravity }) {
  const location = useLocation();
  const [client] = useState(() => supplied || createAntigravity(undefined, Object.fromEntries(new URLSearchParams(location.search))));
  const state = useStore(client.store), navigate = useNavigate();
  const current = state.selected;
  useEffect(() => {
    // Keep the requested session in the URL until the device catalog arrives.
    if (!current || !state.attached) return;
    const params = new URLSearchParams(location.search);
    if (state.browsing) {
      params.delete('device');
      params.delete('session');
    } else {
      params.set('device', current.deviceId);
      params.set('session', current.id);
    }
    if (params.toString() !== location.search.slice(1)) {
      navigate({ search: params.toString(), hash: location.hash }, { replace: true });
    }
  }, [current?.deviceId, current?.id, state.attached, state.browsing, location.search, location.hash, navigate]);
  const connection = useStore(client.channel.store, s => s.connection);
  const mobile = useIsMobile(799), desktop = !mobile, wide = useMedia('(min-width: 1100px)');
  const portraitSheet = useMedia('(max-width: 799px)');
  const { theme, toggle } = useTheme('#f0f1f5', '#20222a');
  const selected = state.selected?.kind === 'plugin' ? null : state.selected;
  const files = useComposerDraft({ provider: 'agy', deviceId: selected?.deviceId ?? '', sessionId: selected?.id ?? '',
    text: state.draft, setText: draft => client.store.setState({ draft }), call: client.call,
    canUpload: Boolean(state.attached && selected?.writable && !state.busy) });
  const [sidebar, setSidebar] = useState(() => readPreference('remote-ssh-agy-sidebar') !== 'collapsed');
  const [overview, setOverview] = useState(wide), [pinned, setPinned] = useState(wide);
  const [searchOpen, setSearchOpen] = useState(false), [query, setQuery] = useState(''), [alt, setAlt] = useState(false);
  const [scrollBottom, setScrollBottom] = useState(false), [pluginStatus, setPluginStatus] = useState('');
  const [panel, setPanel] = useState<Panel | null>(null), [args, setArgs] = useState('{}');
  const root = useRef<HTMLDivElement>(null), compose = useRef<HTMLFormElement>(null), prompt = useRef<HTMLTextAreaElement>(null), search = useRef<HTMLInputElement>(null);
  const messages = useRef<HTMLDivElement>(null), overviewRef = useRef<HTMLElement>(null);
  const lastToast = useRef('');
  if (state.toast) lastToast.current = state.toast;
  const adapters = useRef<ReturnType<typeof mountAdapters> | null>(null);
  const unmountPanel = useRef<(() => void) | undefined>(undefined);
  const lastDraw = useRef({ selected: '', older: 0 });
  const identity = JSON.stringify([state.deviceId, state.selected?.id]);
  const report = (failure: unknown) => client.store.setState({ error: errorMessage(failure) });
  const toast = (text: string) => client.store.setState({ toast: text });
  const find = <T extends HTMLElement>(id: string) => root.current!.querySelector<T>('#' + id)!;
  useChannel(client.channel);
  useDeviceAccess(client.channel);
  useEffect(() => { setOverview(wide); setPinned(wide); }, [wide]);
  useEffect(() => { if (!state.toast) return; const timer = setTimeout(() => toast(''), 2000); return () => clearTimeout(timer); }, [state.toast]);
  useLayoutEffect(() => {
    const size = () => { const box = prompt.current; if (box) { box.style.height = 'auto'; box.style.height = box.scrollHeight + 'px'; } };
    size();
    window.addEventListener('resize', size);
    window.addEventListener('orientationchange', size);
    return () => { window.removeEventListener('resize', size); window.removeEventListener('orientationchange', size); };
  }, [state.draft]);
  function mountAdapters() {
    const device = customSelect(find('device'), find('device-menu'), client.selectDevice);
    const target = customSelect(find('target'), find('target-menu'), id => client.choose(client.store.getState().catalog.find(i => i.id === id) || null, true));
    const model = modelPicker(find('model'), find('model-menu'), find('model-label'), () => void client.loadModels(), client.selectModel, refresh => client.readUsage(refresh));
    const tree = projectTree(find('tree'), item => client.choose(item));
    const queue = queueCard(find('queue'), find('queue-list'), find('queue-count'), find('queue-toggle'), (item, action) => {
      void client.queueAction(item, action).then(() => { if (action === 'edit') prompt.current?.focus(); });
    });
    const file = fileViewer(find('file-viewer'), client.call, toast);
    const images = mountTimelineImages(find('timeline'), messages.current!, client.call);
    return { device, target, model, tree, queue, file, images, dispose() { device.dispose(); target.dispose(); model.dispose(); queue.dispose(); file.dispose(); images.dispose(); disposeTimeline(find('timeline'), find('progress')); } };
  }
  useLayoutEffect(() => { const value = mountAdapters(); adapters.current = value; return () => { value.dispose(); adapters.current = null; }; }, [client]);
  useLayoutEffect(() => {
    if (state.attached) adapters.current!.images.sync(true);
  }, [state.attached]);
  const plugin = state.selected?.kind === 'plugin', draft = state.selected?.kind === 'project', chat = state.selected?.kind === 'chat';
  const overviewOpen = chat && overview;
  const overviewPresence = usePresence(overviewOpen, 210);
  const toastPresence = usePresence(Boolean(state.toast), 180);
  useLeftEdgeSwipe({ enabled: mobile && !state.browsing && !overviewOpen, onSwipe: client.back });
  useSwipeDismiss({
    target: overviewRef,
    enabled: mobile && overviewOpen,
    direction: portraitSheet ? 'down' : 'right',
    onDismiss: () => setOverview(false),
  });
  const running = chat && (state.selected?.runStatus === 'CASCADE_RUN_STATUS_RUNNING' || state.sending || !!state.optimistic);
  const locked = files.loading || !state.attached || !state.selected?.writable || state.busy || state.sending || state.forking || state.queueWorking || !!state.nextChat;
  const targets = state.catalog.filter(i => i.kind === 'project');
  const canAttach = !plugin && !locked && Boolean(state.selected);
  const hasInput = Boolean(state.draft.trim()) || files.refs.length > 0;
  const filesBlocked = files.uploading || files.failed;
  const send = (now: boolean) => {
    if (locked || filesBlocked || !selected) return;
    void client.submit(now, null, files.refs, async id => {
      await saveSent(JSON.stringify(['agy', selected.deviceId, id]), state.draft, files.items)
        .catch(err => client.store.setState({ error: '已提交，本地记录保存失败：' + String(err) }));
      if (draft) await files.finish();
      const current = client.store.getState().selected;
      if (current?.deviceId === selected.deviceId && current.id === selected.id) files.clear();
    });
  };
  const device = state.devices.find(d => d.id === state.deviceId);
  function syncScroll() {
    const list = find('messages'), rail = find('turn-rail'), timeline = find('timeline');
    setScrollBottom(chat && !atBottom(list));
    const anchor = list.scrollTop + Math.min(160, list.clientHeight * .35);
    let key = (timeline.firstElementChild as HTMLElement | null)?.dataset.turnKey;
    for (const node of timeline.children) { if ((node as HTMLElement).offsetTop <= anchor) key = (node as HTMLElement).dataset.turnKey; else break; }
    for (const node of rail.children) node.classList.toggle('active', (node as HTMLElement).dataset.turnKey === key);
  }
  useLayoutEffect(() => {
    const view = adapters.current!;
    view.device.setOptions(state.devices.length ? state.devices.map(d => ({ value: d.id, label: d.name })) : [{ value: '', label: '无在线设备' }], state.deviceId);
    view.target.setOptions(targets.map(i => ({ value: i.id, label: i.project })), state.target);
    find('empty').hidden = view.tree(state.catalog, query, state.selected?.id || '');
    view.queue.show(state.queue);
    for (const item of state.queue) if (item.sent) view.queue.markSent(item.id);
    view.queue.lock(locked);
  }, [state.devices, state.catalog, state.deviceId, state.target, state.selected?.id, state.queue, locked, query]);
  useLayoutEffect(() => {
    const picker = adapters.current!.model;
    if (state.models) picker.update(state.models, state.model);
    else if (state.modelError) picker.unavailable();
    else picker.reset(state.modelLoading);
    picker.lock(locked, state.attached && (chat || draft));
    find('model').setAttribute('aria-label', '选择模型，' + find('model-label').textContent);
  }, [state.models, state.model, state.modelLoading, state.modelError, locked, state.attached, chat, draft]);
  useLayoutEffect(() => {
    const list = find('messages'), timeline = find('timeline'), progress = find('progress'), rail = find('turn-rail');
    const changed = lastDraw.current.selected !== identity;
    if (changed) { adapters.current!.file.close(); timeline.replaceChildren(); progress.replaceChildren(); rail.replaceChildren(); delete progress.dataset.sig; delete rail.dataset.sig; }
    const { scrollTop: top, scrollHeight: height } = list;
    const follow = changed || atBottom(list);
    renderTimeline(timeline, progress, mergeLiveRows(state.rows, state.live), state.selected?.runStatus || '', report, {
      optimistic: state.optimistic, plugins: state.catalog.filter(i => i.kind === 'plugin'), turnRail: rail,
      onFork: state.selected?.writable && state.selected.operations?.includes('fork') ? client.fork : undefined,
      forkDisabled: locked,
      onSelectPlugin: i => client.choose(i), onToast: toast, onOpenFile: ref => adapters.current!.file.open(ref),
    });
    adapters.current!.images.sync();
    if (follow) list.scrollTop = list.scrollHeight;
    else if (lastDraw.current.older !== state.olderRevision) list.scrollTop = top + list.scrollHeight - height;
    lastDraw.current = { selected: identity, older: state.olderRevision };
    syncScroll();
  }, [identity, state.rows, state.live, state.optimistic, state.revision, state.olderRevision, state.selected, state.catalog, locked]);
  useEffect(() => {
    let active = true;
    setPanel(null); setPluginStatus(plugin ? '打开本机插件面板后可操作' : '');
    if (plugin && state.owned && state.attached) {
      setPluginStatus('正在读取本机插件页面…');
      void (async () => {
        try {
          const page = await client.call<Panel>('panel');
          if (!active) return;
          while (page.html.length < page.length) {
            const chunk = await client.call<Panel>('panel', { offset: page.html.length, version: page.version });
            if (!active) return;
            if (!chunk.html) throw new Error('插件页面分片为空');
            page.html += chunk.html;
          }
          if (page.tool.inputSchema.required?.length) { setPanel(page); setArgs('{}'); setPluginStatus('填写插件声明的必填参数后打开'); }
          else { setPluginStatus(''); unmountPanel.current = mountPanel(find('plugin'), page, {}, client.call, report); }
        } catch (failure) { if (active) { setPluginStatus(''); report(failure); } }
      })();
    }
    return () => { active = false; unmountPanel.current?.(); unmountPanel.current = undefined; };
  }, [client, plugin, state.selected?.id, state.deviceId, state.owned, state.attached]);
  function toggleSidebar() {
    if (!desktop) { if (state.browsing && state.selected) client.store.setState({ browsing: false }); else client.back(); return; }
    setSidebar(!sidebar); writePreference('remote-ssh-agy-sidebar', sidebar ? 'collapsed' : 'open');
  }
  function toggleSearch(open = !searchOpen) {
    if (!desktop && !state.browsing) client.back();
    if (desktop) setSidebar(true);
    setSearchOpen(open);
    if (!open) setQuery(''); else requestAnimationFrame(() => { search.current?.focus(); search.current?.select(); });
  }
  useEffect(() => {
    const blur = () => setAlt(false);
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key === '\\') { event.preventDefault(); toggleSidebar(); }
      else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); toggleSearch(true); }
      else if (event.key === 'Escape') { if (overview && !desktop) setOverview(false); else if (document.activeElement === search.current) setQuery(''); }
    };
    window.addEventListener('blur', blur); document.addEventListener('keydown', key);
    return () => { window.removeEventListener('blur', blur); document.removeEventListener('keydown', key); };
  });
  const selectedModel = state.models?.models.find(m => m.id === state.model) || null;
  const quota = plugin ? null : selectModelQuota(state.usage, selectedModel);
  const status = plugin ? pluginStatus : state.selected && !state.selected.writable ? device?.chatDetail || '在电脑上的 LinkDeck 客户端的「连接配置」中打开「允许手机新建和续聊」'
    : state.busy ? '另一页面正在操作此会话' : state.forking ? '正在分叉聊天…' : state.sending ? draft ? '正在创建会话…' : '正在发送…' : state.nextChat ? '会话已创建，正在同步…' : '';
  const sessionWait = !state.error && state.selected && (
    !state.attached ? '正在打开共享入口…' : chat && !state.historyReady ? '正在读取会话记录…' : '');
  const bindings: AntigravityViewBindings = {
    'sidebar-toggle': { onClick: toggleSidebar, 'aria-expanded': sidebar }, 'nav-back': { disabled: state.navIndex <= 0, onClick: () => client.jump(-1) },
    'nav-forward': { disabled: state.navIndex < 0 || state.navIndex >= state.nav.length - 1, onClick: () => client.jump(1) },
    back: { onClick: client.back }, 'search-toggle': { onClick: () => toggleSearch(), 'aria-expanded': searchOpen }, 'search-wrap': { hidden: !searchOpen },
    search: { ref: search, value: query, onChange: e => setQuery(e.target.value) }, 'search-clear': { hidden: !query, onClick: () => { setQuery(''); search.current?.focus(); } },
    control: { hidden: !plugin && !state.owned, disabled: !state.attached || state.busy || !state.selected?.writable, onClick: client.toggleControl },
    refresh: { onClick: () => { try { client.channel.send({ type: 'list' }); } catch (failure) { report(failure); } void client.loadModels(); void client.syncUsage(); void client.refresh(false, true); } },
    'new-chat': { disabled: !targets.length, onClick: () => { client.choose(targets.find(i => i.projectId === state.selected?.projectId) || targets.find(i => i.id === state.target) || null); prompt.current?.focus(); } },
    empty: { role: connection === 'connecting' ? undefined : 'status' },
    dot: { className: 'dot' + (device ? ' online' : '') }, device: { title: device ? device.name + ' · 设备在线' : '没有在线的客户端' },
    'theme-toggle': { title: theme === 'light' ? '切换为深色' : '切换为浅色', onClick: event => { replayAnimation(event.currentTarget, 'theme-spin'); toggle(); } }, 'theme-icon': { href: theme === 'light' ? '#i-moon' : '#i-sun' },
    chat: { hidden: !chat }, messages: { ref: messages, onScroll: syncScroll },
    'scroll-bottom': { hidden: !scrollBottom, onClick: () => find('messages').scrollTo({ top: find('messages').scrollHeight, behavior: 'smooth' }) },
    overview: { ref: overviewRef, hidden: !overviewPresence.mounted, 'data-state': overviewPresence.state, inert: !overviewOpen } as AntigravityViewBindings['overview'],
    'overview-backdrop': { hidden: !overviewPresence.mounted || desktop, 'data-state': overviewPresence.state, onClick: () => setOverview(false) } as AntigravityViewBindings['overview-backdrop'],
    'progress-toggle': { hidden: !chat, 'aria-expanded': overviewOpen, onClick: () => setOverview(!overview) },
    'close-overview': { onClick: () => { setOverview(false); find('progress-toggle').focus(); } }, 'pin-overview': { 'aria-pressed': pinned, onClick: () => setPinned(!pinned) },
    'entry-form': { hidden: !panel, onSubmit: e => { e.preventDefault(); try { const value = JSON.parse(args); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请填写 JSON 对象'); if (panel && state.owned) { unmountPanel.current?.(); unmountPanel.current = mountPanel(find('plugin'), panel, value, client.call, report); setPanel(null); setPluginStatus(''); } } catch (failure) { report(failure); } } },
    'entry-args': { defaultValue: undefined, value: args, onChange: e => setArgs(e.target.value) },
    compose: { ref: compose, hidden: plugin, className: [running && 'is-running', files.items.length && 'has-attachments', quota && 'has-quota-ring'].filter(Boolean).join(' '), onSubmit: e => { e.preventDefault(); send(false); },
      onFocus: e => { if (!e.currentTarget.contains(e.relatedTarget)) void client.syncUsage(true); },
      onDragOver: e => { if (canAttach && e.dataTransfer.types.includes('Files')) e.preventDefault(); },
      onDrop: e => { if (!canAttach || !e.dataTransfer.files.length) return; e.preventDefault(); files.add([...e.dataTransfer.files]); } },
    attachments: { hidden: !files.items.length },
    prompt: { ref: prompt, value: state.draft, disabled: locked, placeholder: draft ? '输入消息，开始新会话…' : running ? '输入消息…  Enter 排队 · Alt+Enter 立即发送' : '输入消息…',
      onChange: e => client.store.setState({ draft: e.target.value }), onKeyDown: e => { if (e.key === 'Alt') setAlt(true); if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && (desktop || e.ctrlKey || e.metaKey)) { e.preventDefault(); send(e.altKey); } }, onKeyUp: e => { if (e.key === 'Alt') setAlt(false); },
      onPaste: e => { if (!canAttach) return; const pasted = pastedFiles(e); if (!pasted.length) return; e.preventDefault(); files.add(pasted); } },
    destination: { hidden: !draft }, 'model-picker': { hidden: !state.selected || plugin }, 'run-pill': { hidden: !running },
    send: { disabled: locked || !state.model || !hasInput || filesBlocked, title: running ? alt ? '立即发送：打断当前执行' : '排队：当前执行结束后发送' : '发送消息', 'aria-label': running ? alt ? '立即发送：打断当前执行' : '排队：当前执行结束后发送' : '发送消息' },
    stop: { hidden: !running || !state.selected?.writable || state.busy, disabled: !state.attached || state.stopping, onClick: () => void client.stop() },
    'send-now': { hidden: !running || desktop, disabled: locked || !state.model || !hasInput || filesBlocked, onClick: () => send(true) },
    toast: { hidden: !toastPresence.mounted, 'data-state': toastPresence.state } as AntigravityViewBindings['toast'],
  };
  // These data attributes drive the original responsive CSS without changing its DOM.
  useLayoutEffect(() => {
    root.current!.querySelector<HTMLElement>('.shell')!.dataset.sidebar = sidebar ? 'open' : 'collapsed';
    root.current!.querySelector<HTMLElement>('.shell')!.dataset.view = state.browsing ? 'browse' : 'active';
    root.current!.querySelector<HTMLElement>('.workspace')!.dataset.overviewPinned = String(chat && overview && pinned);
  }, [sidebar, state.browsing, chat, overview, pinned]);
  const pendingQuestion = chat
    ? (state.live?.rows || []).findLast(row => row.waitingInteraction && row.questions?.length && Number.isInteger(row.index))
    : undefined;
  const questionPanel = pendingQuestion ? (
    <AgyQuestionPanel
      stepIndex={pendingQuestion.index!}
      questions={pendingQuestion.questions!}
      disabled={!state.attached || !state.selected?.writable || state.busy || state.answering}
      onSubmit={(responses, cancelled) => client.answerQuestion(pendingQuestion.index!, responses, Boolean(cancelled))}
    />
  ) : undefined;
  return <div ref={root} style={{ display: 'contents' }}><AntigravityView questionPanel={questionPanel}
    sessionStatus={sessionWait && <div className="agy-session-wait"><LoadingStatus variant="stage" message={sessionWait} /></div>}
    olderHistory={chat && state.attached && state.before !== null && <LoadOlder key={identity} className="agy-load-older" scrollRoot={messages} load={() => client.refresh(true)} loading={state.loadingOlder} />}
    composeOverlay={quota ? <ComposerQuotaBorder containerRef={compose} quota={quota} /> : undefined} bindings={bindings} content={{
    title: state.selected?.title || '新建会话', project: state.selected?.project || '', control: state.owned ? '释放操作' : state.busy ? '其他页面正在操作' : '打开面板',
    'device-switcher': <DeviceSwitcher channel={client.channel} onSwitch={() => { client.choose(null); navigate('/agy', { replace: true }); }} />,
    empty: connection === 'connecting' ? <LoadingStatus message="正在连接中转服务…" />
      : connection === 'offline' ? '中转服务未连接' : !device ? '等待客户端上线…'
        : query ? '没有匹配的项目或会话' : device.chatDetail || '这台设备尚未上报共享项目或插件',
    status, error: state.error || files.notice || files.items.find(f => f.status === 'error')?.error || '',
    attachments: <AttachmentTray items={files.items} onRemove={files.remove} onPreview={item => void adapters.current?.file.openLocal(item.file, item.name)} disabled={state.sending} />,
    attach: canAttach || files.items.length ? <AttachButton className="compose-action" onFiles={files.add} disabled={!canAttach} /> : null,
    'send-now': <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" /></svg>,
    'entry-schema': panel ? JSON.stringify(panel.tool.inputSchema, null, 2) : '', 'run-label': running && alt ? '立即发送' : '执行中', toast: state.toast || lastToast.current,
  }} /></div>;
}
