import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { createTerminal, terminalName, type Terminal, type TerminalDevice } from './store.ts';
import { isHostedTerminal, type TerminalSession } from '../../shared/terminal.ts';
import { TerminalView, type TerminalViewBindings, type TerminalViewContent } from './TerminalView.tsx';
import { TerminalDirectory, directoryRows } from './Directory.tsx';
import { DirectoryPicker } from './DirectoryPicker.tsx';
import { ScreenLines, ScrollbackLines } from './Screen.tsx';
import { useTerminalDisplay } from './render-scheduler.ts';
import { terminalKey, ctrlSequence, QUICK_SEQUENCES } from './keyboard.ts';
import { useChannel } from '../ui/lifecycle.ts';
import { readPreference, replayAnimation, useTheme, writePreference } from '../ui/preferences.ts';
import { useIsMobile } from '../ui/viewport.ts';
import { usePresence } from '../ui/presence.ts';
import { useLeftEdgeSwipe, useSwipeDismiss } from '../ui/gesture.ts';
import { ConfirmModal } from '../components/Modal.tsx';
import { errorMessage } from '../../shared/errors.ts';
import { vault } from '../state/devices.ts';
import { DeviceSwitcher } from '../devices/DeviceSwitcher.tsx';
import { LoadingStatus } from '../components/LoadingStatus.tsx';
import { useDeviceAccess } from '../devices/access.tsx';

const clamp = (n: number) => Math.min(22, Math.max(8, Math.round(n * 2) / 2));
const glyphWidths = new Map<string, number>();
/** Width of one monospace cell, for turning a pointer position into a terminal column. */
function cellWidth(element: Element) {
  const font = getComputedStyle(element).font;
  if (!font) return 0;
  if (!glyphWidths.has(font)) {
    const context = document.createElement('canvas').getContext?.('2d');
    if (!context) return 0;
    context.font = font;
    glyphWidths.set(font, context.measureText('0').width);
  }
  return glyphWidths.get(font) || 0;
}
export function TerminalPage({ terminal: supplied }: { terminal?: Terminal }) {
  const [terminal] = useState(() => supplied || createTerminal());
  const state = useStore(terminal.store, useShallow(s => ({
    devices: s.devices, selected: s.selected, attached: s.attached, owned: s.owned, busy: s.busy,
    draft: s.draft, commands: s.commands, historyIndex: s.historyIndex,
    error: s.error, feedback: s.feedback, inputStatus: s.inputStatus,
  })));
  const connection = useStore(terminal.channel.store, useShallow(s => ({ connection: s.connection, auth: s.auth, authenticated: s.authenticated })));
  const mobile = useIsMobile(820);
  const active = useStore(vault.store, s => s.active), device = useStore(vault.store, s => s.devices.find(d => d.id === s.active));
  const [params, setParams] = useSearchParams();
  const requestedITerm2 = params.get('source') === 'iterm2';
  const selectionKey = requestedITerm2 ? 'remote-selection-iterm2' : 'remote-selection';
  const restored = useRef('');
  const { theme, toggle: toggleTheme } = useTheme('#f7f9fb', '#0b0e13');
  const [query, setQuery] = useState('');
  const [picker, setPicker] = useState<TerminalDevice | null>(null);
  const closePicker = useCallback(() => setPicker(null), []);
  const [drawer, setDrawer] = useState(false), [collapsed, setCollapsed] = useState(() => readPreference('remote-ssh-sidebar-collapsed') === '1');
  const [enter, setEnter] = useState(() => readPreference('remote-ssh-enter-mode') === 'enter');
  const [more, setMore] = useState(() => readPreference('remote-ssh-more-keys') === '1'), [sticky, setSticky] = useState(false);
  const [font, setFont] = useState(() => clamp(Number(readPreference('remote-ssh-font-size')) || (mobile ? 11.5 : 13.5)));
  const shortcutsClose = useRef<HTMLButtonElement>(null), shortcutsOpenBtn = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const [shortcuts, setShortcuts] = useState(false), [confirmClose, setConfirmClose] = useState(false), [copied, setCopied] = useState(false);
  const shortcutsPresence = usePresence(shortcuts, 175);
  const backdropPresence = usePresence(mobile && drawer, 200);
  const [toast, updateToast] = useState({ message: '', tone: 'info' }), [leaving, setLeaving] = useState(false);
  const setToast = (message: string, tone = 'info') => { setLeaving(false); updateToast({ message, tone }); };
  const screen = useRef<HTMLElement>(null), composer = useRef<HTMLTextAreaElement>(null), search = useRef<HTMLInputElement>(null);
  const repeat = useRef<{ delay?: ReturnType<typeof setTimeout>; interval?: ReturnType<typeof setInterval>; repeated: boolean }>({ repeated: false });
  const { display, showBottom, viewport, scrollRemote, toBottom } = useTerminalDisplay(terminal, screen, font);
  const currentDisplay = display.selected === state.selected ? display : null;
  const frame = currentDisplay?.frame ?? null, history = currentDisplay?.history ?? null;
  const loading = currentDisplay?.loading;
  const scrollEdge = currentDisplay?.edge;
  const allowed = connection.connection === 'online' && state.attached && state.owned;
  const authStatus = active ? connection.auth[active]?.status : undefined;
  const currentDevice = state.devices.find(d => d.id === (active ?? state.selected?.deviceId)) ?? state.devices[0];
  const activeDevice = state.devices.find(d => d.id === state.selected?.deviceId);
  const activeSession = activeDevice?.sessions.find(s => s.id === state.selected?.sessionId);
  const hasSeparateITerm2 = Boolean(currentDevice?.iterm2);
  const showingITerm2 = hasSeparateITerm2 && requestedITerm2;
  const devices = useMemo(() => state.devices.flatMap(device => {
    if (showingITerm2) return device.iterm2 ? [{
      ...device, ...device.iterm2, terminal: 'iterm2' as const, sessions: device.sessions.filter(s => s.source === 'iterm2'),
    }] : [];
    return device.iterm2 ? [{ ...device, sessions: device.sessions.filter(s => s.source !== 'iterm2') }] : [device];
  }), [state.devices, showingITerm2]);
  const visibleDevice = devices.find(d => d.id === currentDevice?.id);
  const createDevice = visibleDevice?.status === 'ready' && (visibleDevice.directoryPicker || isHostedTerminal(visibleDevice.terminal)) ? visibleDevice : undefined;
  const hosted = isHostedTerminal(activeSession?.source ?? activeDevice?.terminal);
  const count = devices.reduce((sum, d) => sum + d.sessions.length, 0);
  const connectionWait = connection.connection === 'connecting' ? '正在连接中转服务…'
    : connection.connection === 'online' && (!authStatus || authStatus === 'checking') ? '正在验证客户端连接…' : '';
  const screenWait = !state.error && (connectionWait || (connection.connection === 'online' && activeSession ? '正在同步终端屏幕…' : ''));
  const reconnecting = Boolean(frame && !state.attached && screenWait);
  const fullscreen = Boolean(frame?.alternate && frame.mouse);
  // Hosted terminals receive mouse wheel events in the normal buffer too.
  const mouseScroll = fullscreen || (hosted && Boolean(frame?.mouse));
  const frameSize = useRef({ cols: 0, rows: 0 });
  const cols = frame?.cols ?? 0, rows = frame?.rows ?? 0;
  useLayoutEffect(() => { frameSize.current = { cols, rows }; }, [cols, rows]);
  const stopRepeat = () => { clearTimeout(repeat.current.delay); clearInterval(repeat.current.interval); };
  useChannel(terminal.channel);
  useDeviceAccess(terminal.channel);
  useEffect(() => stopRepeat, []);
  useEffect(() => {
    // Wait for this source's catalog so a saved iTerm2 pane never opens under the normal terminal shortcut.
    const key = `${active}/${selectionKey}`;
    if (!active || visibleDevice?.id !== active || visibleDevice.status !== 'ready' || restored.current === key) return;
    if (!visibleDevice.sessions.length) return;
    restored.current = key;
    if (terminal.store.getState().selected) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(selectionKey) || 'null');
      if (saved?.deviceId === active && visibleDevice.sessions.some(session => session.id === saved.sessionId)) terminal.select(saved);
    } catch (error) { terminal.store.setState({ error: '无法读取上次选择的会话：' + errorMessage(error) }); }
  }, [active, selectionKey, terminal, visibleDevice]);
  useEffect(() => {
    if (!allowed) { stopRepeat(); setSticky(false); return; }
    composer.current?.focus();
  }, [allowed]);
  useEffect(() => {
    if (shortcuts) { shortcutsClose.current?.focus(); return; }
    if (shortcutsOpenBtn.current && document.activeElement?.closest('#shortcuts-modal')) shortcutsOpenBtn.current.focus();
  }, [shortcuts]);
  useLeftEdgeSwipe({ enabled: mobile && !drawer && !shortcuts && !confirmClose && !picker, onSwipe: () => setDrawer(true) });
  useSwipeDismiss({ target: sidebarRef, enabled: mobile && drawer, direction: 'left', onDismiss: () => setDrawer(false) });
  useEffect(() => {
    if (!toast.message) return;
    const fade = setTimeout(() => setLeaving(true), 2400), remove = setTimeout(() => updateToast({ message: '', tone: 'info' }), 2580);
    return () => { clearTimeout(fade); clearTimeout(remove); };
  }, [toast]);
  useEffect(() => terminal.store.subscribe((next, previous) => {
    if (previous.selected && !next.selected && next.devices !== previous.devices) {
      setQuery(''); setConfirmClose(false); setSticky(false);
      if (mobile) setDrawer(true); else setCollapsed(false);
      try { sessionStorage.setItem(selectionKey, 'null'); }
      catch (error) { terminal.store.setState({ error: '无法清除上次选择的会话：' + errorMessage(error) }); }
    }
    if (!next.attached) return;
    if (next.owned && !previous.owned) setToast('已接管终端输入', 'success');
    else if (!next.owned && previous.owned && !next.busy) setToast('已释放输入控制权');
  }), [terminal, mobile, selectionKey]);
  useEffect(() => { if (!mobile) setDrawer(false); }, [mobile]);
  useLayoutEffect(() => {
    document.querySelectorAll<HTMLButtonElement>('#special-keys button').forEach(button => { button.disabled = !allowed; });
  }, [allowed]);
  useLayoutEffect(() => { screen.current?.closest('.main-panel')?.querySelector('.terminal-meta')?.classList.toggle('owned', allowed); }, [allowed]);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1200); return () => clearTimeout(timer); }, [copied]);
  useLayoutEffect(() => {
    const box = composer.current;
    if (box) { box.style.height = 'auto'; const max = Math.max(96, Math.round(window.innerHeight * .22)); box.style.height = `${Math.min(box.scrollHeight, max)}px`; box.style.overflowY = box.scrollHeight > max ? 'auto' : 'hidden'; }
  }, [state.draft, allowed]);
  useLayoutEffect(() => {
    const node = screen.current;
    if (!node || !mouseScroll) return;
    let pixels = 0, touchY: number | null = null, metrics: { line: number; cell: number } | null = null;
    let frameId: number | undefined, previousTop = node.scrollTop, direction = 0;
    const queued = { pixels: 0, lines: 0, pages: 0, x: 0, y: 0 };
    // Style reads force layout; measure once per font size instead of on every wheel event.
    const measure = () => {
      if (metrics) return metrics;
      const grid = node.querySelector<HTMLElement>('#grid');
      metrics = { line: (grid && parseFloat(getComputedStyle(grid).lineHeight)) || 18, cell: grid ? cellWidth(grid.querySelector('#screen') || grid) : 0 };
      return metrics;
    };
    const cellAt = (clientX: number, clientY: number) => {
      const grid = node.querySelector<HTMLElement>('#grid'), { cols, rows } = frameSize.current;
      if (!grid || !cols || !rows) return {};
      const rect = grid.getBoundingClientRect(), { line, cell } = measure();
      const y = Math.floor((clientY - rect.top) / line) + 1, x = cell ? Math.floor((clientX - rect.left) / cell) + 1 : 0;
      return { ...(x >= 1 && x <= cols && { x }), ...(y >= 1 && y <= rows && { y }) };
    };
    const forward = () => {
      frameId = undefined;
      const top = node.scrollTop, height = node.clientHeight;
      const up = direction < 0;
      // A frame consumed by local scrolling must not also scroll the remote program.
      const localScroll = up ? top > 0 || top < previousTop : node.scrollHeight - top - height > 1 || top > previousTop;
      previousTop = top;
      if (localScroll) {
        pixels = queued.pixels = queued.lines = queued.pages = 0;
        return;
      }
      const step = measure().line;
      const delta = queued.pixels + queued.lines * step + queued.pages * height;
      queued.pixels = queued.lines = queued.pages = 0;
      if (Math.sign(delta) !== Math.sign(pixels)) pixels = 0;
      pixels += delta;
      const steps = Math.trunc(pixels / step);
      if (!steps) return;
      pixels -= steps * step;
      scrollRemote(steps, cellAt(queued.x, queued.y));
    };
    const queue = (delta: number, mode: number, x: number, y: number) => {
      // Reversing direction cancels motion that has not left the browser yet.
      if (Math.sign(delta) !== direction) {
        direction = Math.sign(delta);
        pixels = queued.pixels = queued.lines = queued.pages = 0;
      }
      if (mode === 1) queued.lines += delta;
      else if (mode === 2) queued.pages += delta;
      else queued.pixels += delta;
      queued.x = x;
      queued.y = y;
      frameId ??= requestAnimationFrame(forward);
    };
    // Passive listeners collect input; measuring and sending happen once per frame.
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return;
      queue(event.deltaY, event.deltaMode, event.clientX, event.clientY);
    };
    const touchStart = (event: TouchEvent) => { touchY = event.touches.length === 1 ? event.touches[0].clientY : null; pixels = 0; };
    const touchMove = (event: TouchEvent) => {
      if (touchY === null || event.touches.length !== 1) return;
      const { clientX, clientY } = event.touches[0], delta = touchY - clientY;
      touchY = clientY;
      if (delta) queue(delta, 0, clientX, clientY);
    };
    const touchEnd = () => { touchY = null; };
    const options = { passive: true } as const;
    node.addEventListener('wheel', wheel, options);
    node.addEventListener('touchstart', touchStart, options);
    node.addEventListener('touchmove', touchMove, options);
    node.addEventListener('touchend', touchEnd, options);
    node.addEventListener('touchcancel', touchEnd, options);
    return () => {
      if (frameId !== undefined) cancelAnimationFrame(frameId);
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('touchstart', touchStart);
      node.removeEventListener('touchmove', touchMove);
      node.removeEventListener('touchend', touchEnd);
      node.removeEventListener('touchcancel', touchEnd);
    };
  }, [mouseScroll, scrollRemote, font, state.selected]);
  const setError = (error: unknown) => terminal.store.setState({ error: errorMessage(error) });
  const openDrawer = (open: boolean) => {
    if (mobile) setDrawer(open); else { setCollapsed(!open); writePreference('remote-ssh-sidebar-collapsed', open ? '0' : '1'); }
    if (open) requestAnimationFrame(() => search.current?.focus());
  };
  const selectRef = useRef<(device: TerminalDevice, session: TerminalSession) => void>(() => {});
  // A stable handler lets the memoized directory skip the re-render of every screen frame.
  const stableSelect = useCallback((device: TerminalDevice, session: TerminalSession) => selectRef.current(device, session), []);
  const select = (device: TerminalDevice, session: Pick<TerminalSession, 'id'>) => {
    const selection = { deviceId: device.id, sessionId: session.id };
    terminal.select(selection); toBottom(); setSticky(false); setDrawer(false);
    try { sessionStorage.setItem(selectionKey, JSON.stringify(selection)); } catch (error) { setError(`无法保存会话选择：${errorMessage(error)}`); }
    screen.current?.focus();
  };
  useLayoutEffect(() => { selectRef.current = select; });
  // iTerm2 can acknowledge creation before its next catalog poll; attach waits for that ID.
  const createRef = useRef<(device: TerminalDevice) => void>(() => {});
  const stableCreate = useCallback((device: TerminalDevice) => createRef.current(device), []);
  const created = (device: TerminalDevice, id: string) => {
    closePicker(); select(device, { id }); setToast('已新建会话', 'success');
  };
  useLayoutEffect(() => { createRef.current = device => {
    if (device.directoryPicker) { setPicker(device); setDrawer(false); }
    else void terminal.createSession(device.id).then(id => { if (id) created(device, id); });
  }; });
  const switchSource = (iterm: boolean) => {
    restored.current = '';
    terminal.select(null);
    setQuery('');
    if (iterm === requestedITerm2) return;
    setParams(current => {
      const next = new URLSearchParams(current);
      if (iterm) next.set('source', 'iterm2'); else next.delete('source');
      return next;
    }, { replace: true });
  };
  const sendComposer = (execute: boolean) => { if (terminal.sendComposer(execute)) composer.current?.focus(); };
  const toolbar = (button: HTMLButtonElement) => {
    if (button.disabled) return;
    const { seq, char, ctrl, key } = button.dataset;
    const value = seq ? QUICK_SEQUENCES[seq] : char ? sticky ? ctrlSequence(char) : char : ctrl ? ctrlSequence(ctrl) : key ? (sticky ? ctrlSequence(key) : null) || terminalKey({ key }) : null;
    if (value && terminal.input(value) && seq === 'ctrl-enter') terminal.feedback('已发送 Ctrl+↵', true);
    if (seq || char || ctrl || key) { navigator.vibrate?.(6); setSticky(false); if (!matchMedia('(pointer: coarse)').matches) screen.current?.focus(); }
  };
  const changeFont = (value: number) => { const size = clamp(value); setFont(size); writePreference('remote-ssh-font-size', String(size)); setToast(`终端字号 ${size}px`); };
  const keyHandler = (event: KeyboardEvent) => {
    if (picker || !connection.authenticated || event.isComposing || event.keyCode === 229) return;
    const active = document.activeElement, inTerminal = active === screen.current && allowed;
    const inInput = active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA';
    if (event.key === 'Escape') {
      if (shortcuts) { event.preventDefault(); setShortcuts(false); return; }
      if (mobile && drawer) { event.preventDefault(); setDrawer(false); return; }
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      if (event.ctrlKey && inTerminal) return;
      event.preventDefault(); openDrawer(true); requestAnimationFrame(() => search.current?.select());
    } else if ((event.metaKey && event.key === '\\') || (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'b')) {
      event.preventDefault(); openDrawer(mobile ? !drawer : collapsed);
    } else if ((event.metaKey && event.key.toLowerCase() === 'j') || (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'i')) {
      event.preventDefault(); terminal.toggleControl();
    } else if (event.altKey && !event.ctrlKey && !event.metaKey && /^[1-9]$/.test(event.key)) {
      const row = directoryRows(devices, query).filter(row => row.device.status === 'ready')[Number(event.key) - 1];
      if (row) { event.preventDefault(); select(row.device, row.session); }
    } else if (event.key === '?' && !inInput && !inTerminal && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault(); setShortcuts(value => !value);
    }
  };
  useEffect(() => { document.addEventListener('keydown', keyHandler); return () => document.removeEventListener('keydown', keyHandler); });
  const bindings: TerminalViewBindings = {
    workspace: { hidden: false, className: `workspace${mobile && drawer ? ' drawer-open' : ''}${!mobile && collapsed ? ' sidebar-collapsed' : ''}` },
    sidebar: { ref: sidebarRef },
    'drawer-toggle': { onClick: () => openDrawer(mobile ? !drawer : collapsed), 'aria-expanded': mobile ? drawer : !collapsed },
    'drawer-close': { onClick: () => openDrawer(false) },
    'drawer-backdrop': { hidden: !backdropPresence.mounted, 'data-state': backdropPresence.state, onClick: () => openDrawer(false) } as TerminalViewBindings['drawer-backdrop'],
    'mobile-session-trigger': { onClick: () => openDrawer(true), className: `mobile-session-trigger${state.attached ? ' attached' : ''}` },
    'create-session': { onClick: () => { if (createDevice) stableCreate(createDevice); } },
    'browse-sessions': { onClick: () => openDrawer(true), hidden: !!activeSession || !count },
    'session-search': { ref: search, value: query, onChange: event => setQuery(event.target.value) },
    'search-clear': { hidden: !query, onClick: () => { setQuery(''); search.current?.focus(); } },
    'drawer-badge': { hidden: count === 0 },
    'connection-status': { className: `status-pill ${connection.connection === 'online' ? 'online' : connection.connection === 'connecting' ? 'connecting' : 'error'}` },
    'theme-toggle': { onClick: event => { replayAnimation(event.currentTarget, 'theme-spin'); toggleTheme(); setToast(theme === 'dark' ? '已切换为浅色主题' : '已切换为深色主题'); }, title: theme === 'light' ? '切换到深色模式' : '切换到浅色模式' },
    'close-session': { hidden: !hosted || !activeSession, disabled: !allowed, title: allowed ? '结束这个会话' : '接管输入后可关闭会话',
      onClick: () => setConfirmClose(true) },
    control: { disabled: connection.connection !== 'online' || !state.attached || state.busy, className: `primary${state.owned ? ' owned' : ''}`, onClick: () => terminal.toggleControl() },
    'quick-takeover': { onClick: () => terminal.toggleControl() },
    notice: { hidden: !state.error && !reconnecting, role: reconnecting ? undefined : 'alert', className: `notice terminal-notice${reconnecting ? ' terminal-wait' : ''}` },
    'notice-dismiss': { hidden: reconnecting, onClick: () => terminal.store.setState({ error: '' }) },
    'screen-meta': { hidden: !frame }, 'copy-screen': { disabled: !frame, className: `btn-ghost btn-icon${copied ? ' btn-copied' : ''}`, onClick: async () => { const text = frame?.lines.join('\n'); if (!text) return; try { await navigator.clipboard.writeText(text); setCopied(true); setToast('已复制当前终端屏幕内容', 'success'); } catch { setError('浏览器禁止剪贴板写入，请手动选中终端文本复制'); } } },
    terminal: { ref: screen, className: `terminal${allowed ? ' interactive' : ''}${fullscreen ? ' fullscreen' : mouseScroll ? ' mouse-scroll' : ''}`, 'aria-busy': Boolean(loading),
      style: { '--term-font-size': `${font}px` } as CSSProperties,
      title: fullscreen ? `全屏程序：滚到顶部或底部后继续滚动，会像本机 ${terminalName(activeDevice, activeSession)} 一样滚动程序自己的记录`
        : mouseScroll ? '滚到顶部或底部后继续滚动，可查看当前程序的记录' : undefined,
      onKeyDown: event => {
        if (!allowed || event.nativeEvent.isComposing || event.keyCode === 229) return;
        const control = sticky && !event.metaKey && !event.altKey ? ctrlSequence(event.key) : null;
        const text = control ?? terminalKey(event.nativeEvent);
        if (text !== null) { event.preventDefault(); terminal.input(text); if (control !== null) setSticky(false); }
      },
      onPaste: event => { if (!allowed) return; event.preventDefault(); terminal.store.setState({ draft: state.draft + event.clipboardData.getData('text/plain') }); composer.current?.focus(); } },
    grid: { hidden: !frame, style: { '--column': frame?.cursor.x, '--row': frame?.cursor.y } as CSSProperties },
    scrollback: { hidden: fullscreen || !history?.lines.length }, 'empty-screen': { hidden: !!frame },
    'scroll-bottom': { hidden: !frame || !showBottom, onClick: toBottom },
    'font-dec': { disabled: font <= 8, onClick: () => changeFont(font - .5) }, 'font-inc': { disabled: font >= 22, onClick: () => changeFont(font + .5) },
    'font-fit': { onClick: () => { const node = screen.current!, style = getComputedStyle(node), width = node.querySelector('#screen')!.getBoundingClientRect().width; const available = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight); const fits = frame && width > 0 && available > 0; const size = clamp(fits ? Math.min(20, font * available / width) : mobile ? 11.5 : 13.5); changeFont(size); setToast(`${fits ? '已适配屏宽' : '已重置字号'} (${size}px)`); } },
    'enter-mode': { title: enter ? '当前 Enter 直接执行，Shift+Enter 换行；点击切换' : '当前 Ctrl/⌘+Enter 执行，Enter 换行；点击切换', onClick: () => { setEnter(!enter); writePreference('remote-ssh-enter-mode', !enter ? 'enter' : 'ctrl-enter'); setToast(!enter ? '回车键将直接执行命令（Shift+Enter 换行）' : 'Ctrl/⌘+Enter 执行命令（Enter 换行）'); } },
    'readonly-bar': { hidden: connection.connection !== 'online' || !state.attached || state.owned || state.busy },
    'special-keys': { hidden: !allowed, onClick: event => { const button = (event.target as Element).closest('button'); if (button && button.id !== 'sticky-ctrl' && button.id !== 'toggle-more-keys') { if (repeat.current.repeated) { repeat.current.repeated = false; return; } toolbar(button); } },
      onPointerDown: event => { const button = (event.target as Element).closest<HTMLButtonElement>('.key-repeat'); if (!button || event.button !== 0 || !allowed) return; stopRepeat(); repeat.current.repeated = false; repeat.current.delay = setTimeout(() => { repeat.current.repeated = true; repeat.current.interval = setInterval(() => toolbar(button), 85); }, 360); },
      onPointerOut: event => { const button = (event.target as Element).closest('.key-repeat'); if (button && (!(event.relatedTarget instanceof Node) || !button.contains(event.relatedTarget))) stopRepeat(); },
      onPointerUp: stopRepeat, onPointerCancel: stopRepeat, onPointerLeave: stopRepeat },
    'sticky-ctrl': { disabled: !allowed, 'aria-pressed': allowed && sticky, onClick: () => { navigator.vibrate?.(6); setSticky(!sticky); } }, 'sticky-ctrl-badge': { hidden: !allowed || !sticky },
    'toggle-more-keys': { disabled: !allowed, 'aria-expanded': more, onClick: () => { navigator.vibrate?.(6); setMore(!more); writePreference('remote-ssh-more-keys', !more ? '1' : '0'); } }, 'more-keys': { hidden: !more },
    'input-form': { onSubmit: event => { event.preventDefault(); sendComposer(true); } },
    composer: { ref: composer, disabled: !allowed, value: state.draft, onChange: event => terminal.store.setState({ draft: event.target.value }), placeholder: allowed ? enter ? '输入命令，Enter 执行 / Shift+↵ 换行…' : '输入命令，Ctrl+↵ 或 ⌘+↵ 执行…' : '接管输入后可编辑命令或发送快捷键', onKeyDown: event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      const seq = sticky && !event.metaKey && !event.altKey ? ctrlSequence(event.key) : null;
      if (seq) { event.preventDefault(); terminal.input(seq); setSticky(false); }
      else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); sendComposer(!event.shiftKey); }
      else if (enter && event.key === 'Enter' && !event.shiftKey && !event.altKey) { event.preventDefault(); sendComposer(true); }
      else if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); terminal.navigateHistory(event.key === 'ArrowUp' ? -1 : 1); }
    } },
    'send-text': { disabled: !allowed, onClick: () => sendComposer(false) }, execute: { disabled: !allowed },
    'composer-clear': { hidden: !state.draft || !allowed, onClick: () => { terminal.store.setState({ draft: '' }); composer.current?.focus(); } },
    'history-prev': { disabled: !allowed || !state.commands.length || state.historyIndex === 0, onClick: () => { terminal.navigateHistory(-1); composer.current?.focus(); } },
    'history-next': { disabled: !allowed || state.historyIndex === -1, onClick: () => { terminal.navigateHistory(1); composer.current?.focus(); } },
    'shortcuts-open': { ref: shortcutsOpenBtn, onClick: () => setShortcuts(true) }, 'shortcuts-close': { ref: shortcutsClose, onClick: () => setShortcuts(false) },
    'shortcuts-modal': { hidden: !shortcutsPresence.mounted, 'data-state': shortcutsPresence.state, inert: !shortcuts, onClick: event => { if (event.target === event.currentTarget) setShortcuts(false); } } as TerminalViewBindings['shortcuts-modal'],
  };
  const content: TerminalViewContent = {
    'terminal-sources': hasSeparateITerm2 ? <>
      <button type="button" className={`mode-tab terminal-source-tab${showingITerm2 ? '' : ' active'}`} aria-pressed={!showingITerm2} onClick={() => { if (showingITerm2) switchSource(false); }}>终端</button>
      <button type="button" className={`mode-tab terminal-source-tab${showingITerm2 ? ' active' : ''}`} aria-pressed={showingITerm2} onClick={() => { if (!showingITerm2) switchSource(true); }}>iTerm2</button>
    </> : null,
    'create-session': createDevice && !activeSession ? `新建${createDevice.terminal === 'shell' ? '终端' : ' ' + terminalName(createDevice)}` : null,
    'device-list': <TerminalDirectory devices={devices} query={query} selected={state.selected} select={stableSelect} create={stableCreate} />,
    'device-count': `${devices.length} 台 / ${count} 会话`, 'drawer-badge': count,
    'session-title': activeSession?.title || '选择终端', 'mobile-session-label': activeSession?.title || '选择终端', 'session-path': activeSession ? activeSession.cwd || '目录未上报' : '',
    'session-location': activeSession ? hosted ? `${activeDevice!.name} / ${activeSession.tabTitle || terminalName(activeDevice, activeSession)}`
      : `${activeDevice!.name} / 窗口 ${activeSession.window} / ${activeSession.tabTitle || `标签 ${activeSession.tab}`} / 分屏 ${activeDevice!.sessions.filter(s => s.source === activeSession.source && s.window === activeSession.window && s.tab === activeSession.tab).indexOf(activeSession) + 1}` : '终端',
    'empty-title': screenWait ? <LoadingStatus message={screenWait} />
      : authStatus === 'offline' ? '客户端当前离线' : connection.connection === 'offline' ? '中转服务未连接'
        : activeSession ? '终端屏幕暂不可用' : count ? '请选择一个终端会话' : `暂无可用的 ${terminalName(visibleDevice)} 会话`,
    'empty-subtitle': activeSession ? `${activeDevice!.name} / ${activeSession.title}` : count ? '从会话列表中点击任意终端会话即可实时查看屏幕输出。'
      : authStatus === 'offline' ? `请在「${device?.name || '该设备'}」上打开 LinkDeck 客户端并连接服务，上线后会自动显示。`
      : connection.connection === 'offline' ? '等待网络恢复后将重新连接。'
      : authStatus === 'ok' ? (createDevice ? '新建一个会话即可开始输入。'
        : visibleDevice?.detail || '请在客户端授权 iTerm2，并保持至少一个终端会话打开。') : '正在验证设备密码并读取会话列表。',
    'device-switcher': <DeviceSwitcher channel={terminal.channel} onSwitch={() => switchSource(false)} />,
    'connection-status': connection.connection === 'online' ? '已连接' : connection.connection === 'connecting' ? '连接中' : '已断开',
    'notice-text': reconnecting && screenWait ? <LoadingStatus message={screenWait} /> : state.error,
    control: state.owned ? '释放输入' : state.busy ? '他人控制中' : '接管输入',
    'control-state': !state.attached ? '尚未连接会话' : state.owned ? '键盘已接管' : state.busy ? '只读 · 其他页面正在输入' : '只读模式',
    'terminal-loading': loading ? <LoadingStatus message={loading === 'history' ? '正在加载更早的记录…' : '正在同步屏幕…'} />
      : scrollEdge ? <span role="status">画面未更新，可能已到{scrollEdge === 'top' ? '顶部' : '底部'}</span> : null,
    screen: <ScreenLines frame={frame} />, scrollback: !fullscreen && history ? <ScrollbackLines key={display.revision} history={history} revision={display.revision} viewport={viewport} renderWhileScrolling={hosted} /> : null,
    'screen-meta': frame ? `${cols} × ${rows}` : '', 'input-feedback': state.feedback, 'input-status': state.inputStatus,
    'font-fit': font, 'enter-mode-label': enter ? '↵ 直接执行' : 'Ctrl+↵ 执行', 'execute-kbd': enter ? '↵' : 'Ctrl+↵', 'toggle-more-keys': more ? '收起' : '更多',
    'toast-region': toast.message ? <div className={`toast ${toast.tone}${leaving ? ' leaving' : ''}`}>{toast.message}</div> : null,
    'theme-toggle': <svg className="icon" viewBox="0 0 24 24">{theme === 'light' ? <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /> : <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></>}</svg>,
  };
  return <TerminalView
    bindings={bindings}
    content={content}
    extra={<>{picker && visibleDevice?.id === picker.id && visibleDevice.terminal === picker.terminal && <DirectoryPicker device={picker} terminal={terminal}
      onClose={closePicker} onCreated={id => created(picker, id)} />}<ConfirmModal
      open={confirmClose}
      title="关闭终端会话？"
      body={`确定结束「${activeSession?.title || '当前终端'}」？其中正在运行的命令会被终止。`}
      confirmLabel="关闭会话"
      onConfirm={() => { void terminal.closeSession().then(ok => { if (ok) setToast('会话已关闭'); }); }}
      onClose={() => setConfirmClose(false)}
    /></>}
  />;
}
