import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { createTerminal, terminalName, type Terminal, type TerminalDevice } from './store.ts';
import type { TerminalSession, Scrollback } from '../../shared/terminal.ts';
import { TerminalView, type TerminalViewBindings } from './TerminalView.tsx';
import { TerminalDirectory, directoryRows } from './Directory.tsx';
import { ScreenLines, ScrollbackLines } from './Screen.tsx';
import { terminalKey, ctrlSequence, QUICK_SEQUENCES } from './keyboard.ts';
import { useChannel } from '../ui/lifecycle.ts';
import { readPreference, replayAnimation, useMedia, useTheme, writePreference } from '../ui/preferences.ts';
import { errorMessage } from '../../shared/errors.ts';
import { vault } from '../state/devices.ts';
import { DeviceSwitcher } from '../devices/DeviceSwitcher.tsx';
import { useDeviceAccess } from '../devices/access.tsx';

const clamp = (n: number) => Math.min(22, Math.max(8, Math.round(n * 2) / 2));
/** Older rows load before the reader reaches the very first one. */
const nearTop = (node: HTMLElement) => node.scrollTop < Math.max(240, node.clientHeight);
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
  const state = useStore(terminal.store), connection = useStore(terminal.channel.store);
  const mobile = useMedia('(max-width: 820px)');
  const active = useStore(vault.store, s => s.active), device = useStore(vault.store, s => s.devices.find(d => d.id === s.active));
  const { theme, toggle: toggleTheme } = useTheme('#f7f9fb', '#0b0e13');
  const [query, setQuery] = useState('');
  const [drawer, setDrawer] = useState(false), [collapsed, setCollapsed] = useState(() => readPreference('remote-ssh-sidebar-collapsed') === '1');
  const [enter, setEnter] = useState(() => readPreference('remote-ssh-enter-mode') === 'enter');
  const [more, setMore] = useState(() => readPreference('remote-ssh-more-keys') === '1'), [sticky, setSticky] = useState(false);
  const [font, setFont] = useState(() => clamp(Number(readPreference('remote-ssh-font-size')) || (mobile ? 11.5 : 13.5)));
  const shortcutsClose = useRef<HTMLButtonElement>(null);
  const [shortcuts, setShortcuts] = useState(false), [following, setFollowing] = useState(true), [copied, setCopied] = useState(false);
  const [toast, updateToast] = useState({ message: '', tone: 'info' }), [leaving, setLeaving] = useState(false);
  const setToast = (message: string, tone = 'info') => { setLeaving(false); updateToast({ message, tone }); };
  const screen = useRef<HTMLElement>(null), composer = useRef<HTMLTextAreaElement>(null), search = useRef<HTMLInputElement>(null);
  const oldHistory = useRef<Scrollback | null>(null), repeat = useRef<{ delay?: ReturnType<typeof setTimeout>; interval?: ReturnType<typeof setInterval>; repeated: boolean }>({ repeated: false });
  const allowed = connection.connection === 'online' && state.attached && state.owned;
  const authStatus = active ? connection.auth[active]?.status : undefined;
  const activeDevice = state.devices.find(d => d.id === state.selected?.deviceId);
  const activeSession = activeDevice?.sessions.find(s => s.id === state.selected?.sessionId);
  const count = state.devices.reduce((sum, d) => sum + d.sessions.length, 0);
  // A full-screen program keeps its history itself; the wheel scrolls it, as in iTerm2.
  const fullscreen = Boolean(state.frame?.alternate && state.frame.mouse);
  const frameSize = useRef({ cols: 0, rows: 0 });
  useLayoutEffect(() => { frameSize.current = { cols: state.frame?.cols || 0, rows: state.frame?.rows || 0 }; });
  const stopRepeat = () => { clearTimeout(repeat.current.delay); clearInterval(repeat.current.interval); };
  useChannel(terminal.channel);
  useDeviceAccess(terminal.channel);
  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem('remote-selection') || 'null');
      // Only the device picked on the home page is reachable from this page.
      if (saved && saved.deviceId === vault.store.getState().active && typeof saved.sessionId === 'string') terminal.select(saved);
    } catch (error) { terminal.store.setState({ error: '无法读取上次选择的会话：' + errorMessage(error) }); }
    return stopRepeat;
  }, [terminal]);
  useEffect(() => {
    if (!allowed) { stopRepeat(); setSticky(false); return; }
    composer.current?.focus();
  }, [allowed]);
  useEffect(() => { if (shortcuts) shortcutsClose.current?.focus(); }, [shortcuts]);
  useEffect(() => {
    if (!toast.message) return;
    const fade = setTimeout(() => setLeaving(true), 2400), remove = setTimeout(() => updateToast({ message: '', tone: 'info' }), 2580);
    return () => { clearTimeout(fade); clearTimeout(remove); };
  }, [toast]);
  useEffect(() => terminal.store.subscribe((next, previous) => {
    if (!next.attached) return;
    if (next.owned && !previous.owned) setToast('已接管终端输入', 'success');
    else if (!next.owned && previous.owned && !next.busy) setToast('已释放输入控制权');
  }), [terminal]);
  useEffect(() => { if (!mobile) setDrawer(false); }, [mobile]);
  useLayoutEffect(() => {
    document.querySelectorAll<HTMLButtonElement>('#special-keys button').forEach(button => { button.disabled = !allowed; });
  }, [allowed]);
  useLayoutEffect(() => { screen.current?.closest('.main-panel')?.querySelector('.terminal-meta')?.classList.toggle('owned', allowed); }, [allowed]);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1200); return () => clearTimeout(timer); }, [copied]);
  useEffect(() => {
    const update = () => {
      const vv = window.visualViewport;
      document.documentElement.style.setProperty('--vvh', `${Math.round(vv?.height || window.innerHeight)}px`);
      document.documentElement.style.setProperty('--vvo', `${Math.round(vv?.offsetTop || 0)}px`);
    };
    update(); window.addEventListener('resize', update); window.visualViewport?.addEventListener('resize', update); window.visualViewport?.addEventListener('scroll', update);
    return () => { window.removeEventListener('resize', update); window.visualViewport?.removeEventListener('resize', update); window.visualViewport?.removeEventListener('scroll', update); };
  }, []);
  useLayoutEffect(() => {
    const box = composer.current;
    if (box) { box.style.height = 'auto'; const max = Math.max(96, Math.round(window.innerHeight * .22)); box.style.height = `${Math.min(box.scrollHeight, max)}px`; box.style.overflowY = box.scrollHeight > max ? 'auto' : 'hidden'; }
  }, [state.draft, allowed]);
  const layoutKey = useRef('');
  useLayoutEffect(() => {
    const node = screen.current;
    if (!node) return;
    const previous = oldHistory.current, history = state.history;
    oldHistory.current = history;
    // The content height only moves with the row count or the history range. Most
    // frames (a spinner, a cursor) change neither, so skip the forced layout.
    const key = `${state.frame?.rows ?? 0}:${history?.first ?? 0}:${history?.top ?? 0}:${fullscreen}:${following}`;
    if (key === layoutKey.current) return;
    layoutKey.current = key;
    if (following) node.scrollTop = node.scrollHeight;
    else if (previous && history && previous.first !== history.first) node.scrollTop += (previous.first - history.first) * parseFloat(getComputedStyle(node.querySelector('#grid')!).lineHeight);
    // A page that still leaves the reader near the top asks for the next one.
    if (!following && !state.frame?.alternate && nearTop(node)) terminal.loadOlder();
  }, [state.frame, state.history, following, fullscreen, terminal]);
  useEffect(() => {
    const node = screen.current;
    if (!node || !fullscreen) return;
    let pixels = 0, touchY: number | null = null, metrics: { line: number; cell: number } | null = null;
    // Style reads force layout; measure once per font size instead of on every wheel event.
    const measure = () => {
      if (metrics) return metrics;
      const grid = node.querySelector<HTMLElement>('#grid');
      metrics = { line: (grid && parseFloat(getComputedStyle(grid).lineHeight)) || 18, cell: grid ? cellWidth(grid.querySelector('#screen') || grid) : 0 };
      return metrics;
    };
    // Native scrolling runs first; only past the edge does the program scroll.
    const atEdge = (up: boolean) => up ? node.scrollTop <= 0 : node.scrollHeight - node.scrollTop - node.clientHeight <= 1;
    const cellAt = (clientX: number, clientY: number) => {
      const grid = node.querySelector<HTMLElement>('#grid'), { cols, rows } = frameSize.current;
      if (!grid || !cols || !rows) return {};
      const rect = grid.getBoundingClientRect(), { line, cell } = measure();
      const y = Math.floor((clientY - rect.top) / line) + 1, x = cell ? Math.floor((clientX - rect.left) / cell) + 1 : 0;
      return { ...(x >= 1 && x <= cols && { x }), ...(y >= 1 && y <= rows && { y }) };
    };
    const forward = (delta: number, clientX: number, clientY: number) => {
      // Claude Code and most full-screen programs move one row per wheel event, so
      // one event per row of finger or wheel travel keeps the content under the pointer.
      const step = measure().line;
      if (Math.sign(delta) !== Math.sign(pixels)) pixels = 0;
      pixels += delta;
      const steps = Math.trunc(pixels / step);
      if (!steps) return;
      pixels -= steps * step;
      terminal.scroll(steps, cellAt(clientX, clientY));
    };
    // Passive listeners keep native scrolling on the compositor; at the edge there is
    // nothing left to scroll natively, and CSS stops the overscroll from chaining.
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return;
      if (!atEdge(event.deltaY < 0)) { pixels = 0; return; }
      const scale = event.deltaMode === 1 ? measure().line : event.deltaMode === 2 ? node.clientHeight : 1;
      forward(event.deltaY * scale, event.clientX, event.clientY);
    };
    const touchStart = (event: TouchEvent) => { touchY = event.touches.length === 1 ? event.touches[0].clientY : null; pixels = 0; };
    const touchMove = (event: TouchEvent) => {
      if (touchY === null || event.touches.length !== 1) return;
      const { clientX, clientY } = event.touches[0], delta = touchY - clientY;
      touchY = clientY;
      if (delta && atEdge(delta < 0)) forward(delta, clientX, clientY);
    };
    const touchEnd = () => { touchY = null; };
    const options = { passive: true } as const;
    node.addEventListener('wheel', wheel, options);
    node.addEventListener('touchstart', touchStart, options);
    node.addEventListener('touchmove', touchMove, options);
    node.addEventListener('touchend', touchEnd, options);
    node.addEventListener('touchcancel', touchEnd, options);
    return () => {
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('touchstart', touchStart);
      node.removeEventListener('touchmove', touchMove);
      node.removeEventListener('touchend', touchEnd);
      node.removeEventListener('touchcancel', touchEnd);
    };
  }, [fullscreen, terminal, font]);
  const setError = (error: unknown) => terminal.store.setState({ error: errorMessage(error) });
  const openDrawer = (open: boolean) => {
    if (mobile) setDrawer(open); else { setCollapsed(!open); writePreference('remote-ssh-sidebar-collapsed', open ? '0' : '1'); }
    if (open) requestAnimationFrame(() => search.current?.focus());
  };
  const selectRef = useRef<(device: TerminalDevice, session: TerminalSession) => void>(() => {});
  // A stable handler lets the memoized directory skip the re-render of every screen frame.
  const stableSelect = useCallback((device: TerminalDevice, session: TerminalSession) => selectRef.current(device, session), []);
  const select = (device: TerminalDevice, session: TerminalSession) => {
    const selection = { deviceId: device.id, sessionId: session.id };
    terminal.select(selection); setFollowing(true); setSticky(false); setDrawer(false);
    try { sessionStorage.setItem('remote-selection', JSON.stringify(selection)); } catch (error) { setError(`无法保存会话选择：${errorMessage(error)}`); }
    screen.current?.focus();
  };
  useLayoutEffect(() => { selectRef.current = select; });
  // The Client lists a new shell before it answers, so the catalog already holds it here.
  const createRef = useRef<(device: TerminalDevice) => void>(() => {});
  const stableCreate = useCallback((device: TerminalDevice) => createRef.current(device), []);
  useLayoutEffect(() => { createRef.current = device => void terminal.createSession(device.id).then(sessionId => {
    const session = terminal.store.getState().devices.find(d => d.id === device.id)?.sessions.find(s => s.id === sessionId);
    if (session) { select(device, session); setToast('已新建 PowerShell 会话', 'success'); }
  }); });
  const powershell = activeDevice?.terminal === 'powershell';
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
    if (!connection.authenticated || event.isComposing || event.keyCode === 229) return;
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
      const row = directoryRows(state.devices, query).filter(row => row.device.status === 'ready')[Number(event.key) - 1];
      if (row) { event.preventDefault(); select(row.device, row.session); }
    } else if (event.key === '?' && !inInput && !inTerminal && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault(); setShortcuts(value => !value);
    }
  };
  useEffect(() => { document.addEventListener('keydown', keyHandler); return () => document.removeEventListener('keydown', keyHandler); });
  const bindings: TerminalViewBindings = {
    workspace: { hidden: false, className: `workspace${mobile && drawer ? ' drawer-open' : ''}${!mobile && collapsed ? ' sidebar-collapsed' : ''}` },
    'drawer-toggle': { onClick: () => openDrawer(mobile ? !drawer : collapsed), 'aria-expanded': mobile ? drawer : !collapsed },
    'drawer-close': { onClick: () => openDrawer(false) }, 'drawer-backdrop': { hidden: !mobile || !drawer, onClick: () => openDrawer(false) },
    'mobile-session-trigger': { onClick: () => openDrawer(true), className: `mobile-session-trigger${state.attached ? ' attached' : ''}` },
    'browse-sessions': { onClick: () => openDrawer(true), hidden: !!activeSession || !count },
    'session-search': { ref: search, value: query, onChange: event => setQuery(event.target.value) },
    'search-clear': { hidden: !query, onClick: () => { setQuery(''); search.current?.focus(); } },
    'drawer-badge': { hidden: count === 0 },
    'connection-status': { className: `status-pill ${connection.connection === 'online' ? 'online' : connection.connection === 'connecting' ? 'connecting' : 'error'}` },
    'theme-toggle': { onClick: event => { replayAnimation(event.currentTarget, 'theme-spin'); toggleTheme(); setToast(theme === 'dark' ? '已切换为浅色主题' : '已切换为深色主题'); }, title: theme === 'light' ? '切换到深色模式' : '切换到浅色模式' },
    'close-session': { hidden: !powershell || !activeSession, disabled: !allowed, title: allowed ? '结束这个 PowerShell 会话' : '接管输入后可关闭会话',
      onClick: () => { if (window.confirm('确定关闭这个 PowerShell 会话？其中正在运行的命令会被终止。')) void terminal.closeSession().then(ok => { if (ok) setToast('会话已关闭'); }); } },
    control: { disabled: connection.connection !== 'online' || !state.attached || state.busy, className: `primary${state.owned ? ' owned' : ''}`, onClick: () => terminal.toggleControl() },
    'quick-takeover': { onClick: () => terminal.toggleControl() }, notice: { hidden: !state.error }, 'notice-dismiss': { onClick: () => terminal.store.setState({ error: '' }) },
    'screen-meta': { hidden: !state.frame }, 'copy-screen': { disabled: !state.frame, className: `btn-ghost btn-icon${copied ? ' btn-copied' : ''}`, onClick: async () => { const text = state.frame?.lines.join('\n'); if (!text) return; try { await navigator.clipboard.writeText(text); setCopied(true); setToast('已复制当前终端屏幕内容', 'success'); } catch { setError('浏览器禁止剪贴板写入，请手动选中终端文本复制'); } } },
    terminal: { ref: screen, className: `terminal${allowed ? ' interactive' : ''}${fullscreen ? ' fullscreen' : ''}`, 'aria-busy': state.loadingOlder,
      title: fullscreen ? `全屏程序：滚到顶部或底部后继续滚动，会像本机 ${terminalName(activeDevice)} 一样滚动程序自己的记录` : undefined,
      onScroll: () => {
        const node = screen.current!, bottom = node.scrollHeight - node.scrollTop - node.clientHeight < 36;
        setFollowing(bottom);
        if (!bottom && !state.frame?.alternate && nearTop(node)) terminal.loadOlder();
      },
      onKeyDown: event => {
        if (!allowed || event.nativeEvent.isComposing || event.keyCode === 229) return;
        const control = sticky && !event.metaKey && !event.altKey ? ctrlSequence(event.key) : null;
        const text = control ?? terminalKey(event.nativeEvent);
        if (text !== null) { event.preventDefault(); terminal.input(text); if (control !== null) setSticky(false); }
      },
      onPaste: event => { if (!allowed) return; event.preventDefault(); terminal.store.setState({ draft: state.draft + event.clipboardData.getData('text/plain') }); composer.current?.focus(); } },
    grid: { hidden: !state.frame, style: { '--column': state.frame?.cursor.x, '--row': state.frame?.cursor.y } as CSSProperties },
    scrollback: { hidden: fullscreen || !state.history?.lines.length }, 'empty-screen': { hidden: !!state.frame },
    'scroll-bottom': { hidden: !state.frame || following || !!screen.current && screen.current.scrollHeight - screen.current.clientHeight <= 24, onClick: () => setFollowing(true) },
    'font-dec': { disabled: font <= 8, onClick: () => changeFont(font - .5) }, 'font-inc': { disabled: font >= 22, onClick: () => changeFont(font + .5) },
    'font-fit': { onClick: () => { const node = screen.current!, style = getComputedStyle(node), width = node.querySelector('#screen')!.getBoundingClientRect().width; const available = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight); const fits = state.frame && width > 0 && available > 0; const size = clamp(fits ? Math.min(20, font * available / width) : mobile ? 11.5 : 13.5); changeFont(size); setToast(`${fits ? '已适配屏宽' : '已重置字号'} (${size}px)`); } },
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
    'shortcuts-open': { onClick: () => setShortcuts(true) }, 'shortcuts-close': { ref: shortcutsClose, onClick: () => setShortcuts(false) },
    'shortcuts-modal': { hidden: !shortcuts, onClick: event => { if (event.target === event.currentTarget) setShortcuts(false); } },
  };
  const content: Partial<Record<keyof TerminalViewBindings, ReactNode>> = {
    'device-list': <TerminalDirectory devices={state.devices} query={query} selected={state.selected} select={stableSelect} create={stableCreate} />,
    'device-count': `${state.devices.length} 台 / ${count} 会话`, 'drawer-badge': count,
    'session-title': activeSession?.title || '选择终端', 'mobile-session-label': activeSession?.title || '选择终端', 'session-path': activeSession ? activeSession.cwd || '目录未上报' : '',
    'session-location': activeSession ? powershell ? `${activeDevice!.name} / ${activeSession.tabTitle || 'PowerShell'}`
      : `${activeDevice!.name} / 窗口 ${activeSession.window} / ${activeSession.tabTitle || `标签 ${activeSession.tab}`} / 分屏 ${activeDevice!.sessions.filter(s => s.window === activeSession.window && s.tab === activeSession.tab).indexOf(activeSession) + 1}` : '终端',
    'empty-title': activeSession ? '正在同步屏幕…' : count ? '请选择一个终端会话' : authStatus === 'offline' ? '客户端当前离线' : authStatus === 'ok' ? `暂无可用的 ${terminalName(state.devices[0])} 会话` : '正在连接客户端…',
    'empty-subtitle': activeSession ? `${activeDevice!.name} / ${activeSession.title}` : count ? '从会话列表中点击任意终端会话即可实时查看屏幕输出。'
      : authStatus === 'offline' ? `请在「${device?.name || '该设备'}」上打开 LinkDeck 客户端并连接服务，上线后会自动显示。`
      : authStatus === 'ok' ? (state.devices[0]?.terminal === 'powershell' ? '点击左侧设备旁的「+ 新建」打开一个 PowerShell 会话。'
        : state.devices[0]?.detail || '请在客户端授权 iTerm2，并保持至少一个终端会话打开。') : '正在验证设备密码并读取会话列表。',
    'device-switcher': <DeviceSwitcher channel={terminal.channel} onSwitch={() => { terminal.select(null); try { sessionStorage.removeItem('remote-selection'); } catch { /* storage denied */ } }} />,
    'connection-status': connection.connection === 'online' ? '已连接' : connection.connection === 'connecting' ? '连接中' : '已断开',
    'notice-text': state.error, control: state.owned ? '释放输入' : state.busy ? '他人控制中' : '接管输入',
    'control-state': !state.attached ? '尚未连接会话' : state.owned ? '键盘已接管' : state.busy ? '只读 · 其他页面正在输入' : '只读模式',
    screen: <ScreenLines frame={state.frame} />, scrollback: fullscreen ? null : <ScrollbackLines history={state.history} />,
    'screen-meta': state.frame ? `${state.frame.cols} × ${state.frame.rows}` : '', 'input-feedback': state.feedback, 'input-status': state.inputStatus,
    'font-fit': font, 'enter-mode-label': enter ? '↵ 直接执行' : 'Ctrl+↵ 执行', 'execute-kbd': enter ? '↵' : 'Ctrl+↵', 'toggle-more-keys': more ? '收起' : '更多',
    'toast-region': toast.message ? <div className={`toast ${toast.tone}${leaving ? ' leaving' : ''}`}>{toast.message}</div> : null,
    'theme-toggle': <svg className="icon" viewBox="0 0 24 24">{theme === 'light' ? <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /> : <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></>}</svg>,
  };
  useLayoutEffect(() => { screen.current?.closest<HTMLElement>('.main-panel')?.style.setProperty('--term-font-size', `${font}px`); }, [font]);
  return <TerminalView bindings={bindings} content={content} />;
}
