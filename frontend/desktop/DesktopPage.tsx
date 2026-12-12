import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useStore } from 'zustand';
import { createDesktop, isDirty, type ChoiceKind, type Desktop } from './store.ts';
import { DesktopView, type DesktopViewBindings, type DesktopViewContent } from './DesktopView.tsx';
import { pluginPresentation } from './presentation.ts';
import { DESKTOP_SIDEBAR_COLLAPSED_KEY, DESKTOP_SIDEBAR_DEFAULT, DESKTOP_SIDEBAR_MAX, DESKTOP_SIDEBAR_MIN, DESKTOP_SIDEBAR_RAIL, DESKTOP_SIDEBAR_WIDTH_KEY, desktopSidebarMax, readDesktopSidebarCollapsed, readDesktopSidebarWidth, resolveDesktopSidebarDrag } from './sidebar.ts';
import { readPreference, replayAnimation, writePreference } from '../ui/preferences.ts';
import type { TerminalSession } from '../../shared/terminal.ts';
import { connectionIssue, type WindowsWindowAction } from '../../shared/desktop.ts';
import { errorMessage } from '../../shared/errors.ts';
import { formatDeviceId } from '../../shared/device-auth.ts';
import { BlockList, WebList } from './AccessPanel.tsx';
import { AboutPanel } from './AboutPanel.tsx';
const BUILTIN_AGENTS = ['antigravity', 'codex'] as const;
type AgentProviderId = (typeof BUILTIN_AGENTS)[number];
const names: Record<string, string> = { offline: '未连接', connecting: '连接中', online: '已连接', ready: '已连接', error: '连接失败' };
const workspaceMeta = (term: string, listedTerm: string, iterm: boolean): Record<string, [string, string]> => ({
  overview: ['总览', `统一桥接 ${term}、Agent 与远程插件`],
  agent: ['AI Agent', '管理 Antigravity、Codex 与 MCP 插件共享权限'],
  terminal: [`${listedTerm}会话`, iterm ? '实时同步 iTerm2 窗口、标签页与分屏' : '可在客户端或网页新建与关闭会话'],
  access: ['远程访问', '查看正在使用本机的浏览器，断开或禁止访问'],
  connection: ['连接设置', '配置中转服务地址、本机名称与客户端密钥'],
  about: ['关于 LinkDeck', '版本信息与软件更新'],
});
const pill = (value: string) => ['ready', 'online'].includes(value) ? 'online' : ['connecting', 'error'].includes(value) ? value : '';
function hostPlatform(reported?: string) {
  if (reported) return reported;
  const guess = typeof navigator !== 'undefined' ? navigator.platform || '' : '';
  return /^Mac/i.test(guess) ? 'darwin' : /^Win/i.test(guess) ? 'win32' : 'linux';
}
const shortCwd = (cwd?: string) => cwd ? cwd.replace(/^\/Users\/[^/]+(?=\/|$)/, '~').replace(/^[a-z]:\\Users\\[^\\]+(?=\\|$)/i, '~') : '目录未上报';
/** One row per shell owned by the Client. */
function HostedTerminalList({ term, sessions, total, copied, onCopy, onCreate, onClose }: { term: string; sessions: TerminalSession[]; total: number; copied: string; onCopy(cwd: string, id: string): void; onCreate(): void; onClose(id: string): void }) {
  const createLabel = term === 'PowerShell' ? '新建 PowerShell' : '新建终端';
  return <>
    <div className="session-actions"><button type="button" className="primary" onClick={onCreate}>{createLabel}</button></div>
    {!sessions.length ? <div className="empty-panel"><h3>{total ? '没有匹配的会话' : `暂无 ${term} 会话`}</h3><p>{total ? '请调整筛选关键词或点击清除按钮查看全部会话。' : `点击「${createLabel}」打开一个会话，网页端连接后即可查看和输入。`}</p></div>
      : sessions.map(session => <section className="tab-group" key={session.id}><div className="session-row hosted-terminal-row">
        <strong>{session.tabTitle || session.title}</strong><small title={session.cwd || ''}>{shortCwd(session.cwd)}</small>
        <button type="button" className={'btn-icon btn-ghost copy-path-btn' + (copied === session.id ? ' btn-copied' : '')} aria-label="复制工作目录路径" title={session.cwd ? `复制路径：${session.cwd}` : '无目录可复制'} disabled={!session.cwd} onClick={() => onCopy(session.cwd || '', session.id)}>{copied === session.id ? checkIcon : copyIcon}</button>
        <button type="button" className="btn-danger-subtle close-session-btn" onClick={() => onClose(session.id)}>关闭</button>
      </div></section>)}
  </>;
}
const copyIcon = <svg className="icon" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>;
const checkIcon = <svg className="icon" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12" /></svg>;
const windowButtons = [
  { action: 'close', label: '关闭窗口', icon: '×' },
  { action: 'minimize', label: '最小化窗口', icon: '−' },
  { action: 'toggle-maximize', label: '最大化或还原窗口', icon: '+' },
] as const;
export function DesktopPage({ client: supplied }: { client?: Desktop }) {
  const [client] = useState(() => supplied || createDesktop(window.remoteClient));
  const s = useStore(client.store), navigate = useNavigate(), location = useLocation();
  const tab = ['agent', 'terminal', 'access', 'connection', 'about'].includes(location.pathname.slice(1)) ? location.pathname.slice(1) : 'overview';
  const [activeAgent, setActiveAgent] = useState<AgentProviderId>('antigravity');
  const [theme, setTheme] = useState(() => readPreference('remote-ssh-client-theme', 'dark'));
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(() => readDesktopSidebarWidth());
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readDesktopSidebarCollapsed());
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{ x: number; start: number; last: number | null; stop: () => void } | null>(null);
  const [showToken, setShowToken] = useState(false), [query, setQuery] = useState(''), [copied, setCopied] = useState('');
  const [leaving, setLeaving] = useState(false), search = useRef<HTMLInputElement>(null);
  const focusSearch = useRef(false);
  const focusCodexDirect = useRef(false);
  const prevCodexBroken = useRef(false);
  const [platform] = useState(() => hostPlatform(client.api.platform)), mac = platform === 'darwin';
  const win = platform === 'win32', term = win ? 'PowerShell' : '终端';
  const retryLabel = mac ? '重连 iTerm2' : '刷新 PowerShell 会话';
  const [itermView, setITermView] = useState(false);
  const listedTerm = itermView ? 'iTerm2' : term;
  const switchTerminal = (iterm: boolean) => { setQuery(''); setITermView(iterm); };
  const platformName = mac ? 'Mac' : win ? 'Windows' : 'Linux', mod = mac ? '⌘' : 'Ctrl+';
  useEffect(() => { document.documentElement.dataset.platform = platform; document.title = `LinkDeck · ${platformName} 桥接端`; }, [platform, platformName]);
  useLayoutEffect(() => { if (tab === 'terminal' && focusSearch.current) { focusSearch.current = false; search.current?.focus(); search.current?.select(); } }, [tab]);
  useLayoutEffect(() => {
    if (tab === 'agent' && activeAgent === 'codex' && focusCodexDirect.current) {
      focusCodexDirect.current = false;
      const target = document.getElementById('codex-connect-backend') as HTMLButtonElement | null;
      target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      if (target && !target.disabled) target.focus();
    }
  }, [tab, activeAgent]);
  useEffect(() => {
    void client.start();
    const refresh = () => { void client.readSessions(); void client.readCodexSharedMode(); };
    window.addEventListener('focus', refresh);
    return () => { window.removeEventListener('focus', refresh); client.stop(); };
  }, [client]);
  useEffect(() => { document.documentElement.dataset.theme = theme; writePreference('remote-ssh-client-theme', theme); }, [theme]);
  useEffect(() => () => drag.current?.stop(), []);
  const commitCollapsed = (next: boolean | ((value: boolean) => boolean)) => {
    setSidebarCollapsed(prev => {
      const value = typeof next === 'function' ? next(prev) : next;
      writePreference(DESKTOP_SIDEBAR_COLLAPSED_KEY, value ? '1' : '0');
      return value;
    });
  };
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(''), 1200); return () => clearTimeout(timer); }, [copied]);
  useEffect(() => {
    if (!s.toast) return; setLeaving(false);
    const timer = setTimeout(() => setLeaving(true), 2200), remove = setTimeout(() => client.store.setState({ toast: '' }), 2380);
    return () => { clearTimeout(timer); clearTimeout(remove); };
  }, [s.toast, s.toastRevision, client]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void client.connect(); }
      else if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'b') { event.preventDefault(); commitCollapsed(value => !value); }
      else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if (tab === 'terminal') { search.current?.focus(); search.current?.select(); } else { focusSearch.current = true; navigate('/terminal'); } }
      else if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && ['1', '2', '3', '4', '5', '6'].includes(event.key)) { event.preventDefault(); navigate(['/overview', '/agent', '/terminal', '/access', '/connection', '/about'][Number(event.key) - 1]); }
      else if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'r' && (mac || win) && s.host?.relay === 'online') { event.preventDefault(); void client.action('retry'); }
      else if (event.key === 'Escape' && document.activeElement === search.current && query) { event.preventDefault(); setQuery(''); }
    };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  });
  const host = s.host, relay = host?.relay || 'offline', bridge = host?.bridge || 'offline';
  const hostedSessions = (host?.sessions ?? []).filter(item => item.source !== 'iterm2');
  const sessions = itermView ? (host?.sessions ?? []).filter(item => item.source === 'iterm2') : hostedSessions;
  const listedBridge = itermView ? host?.iterm2?.status ?? 'offline' : bridge;
  const webs = host?.webs || [], blocks = host?.blocklist || [];
  const total = s.selected.project.length + s.selected.plugin.length + s.selected.codex.length;
  const online = relay === 'online', relayConnecting = relay === 'connecting' || Boolean(host?.reconnecting), shared = new Set(host?.config.pluginIds || []);
  const reports = host?.pluginReports || [], active = online ? reports.filter(r => shared.has(r.id)) : [];
  const panels = active.reduce((count, r) => count + r.panelCount, 0), failed = active.filter(r => ['error', 'partial'].includes(r.status)).length, pending = online ? shared.size - active.length : 0;
  const summary = online ? [`当前可共享 ${panels} 个面板`, ...(pending ? [`${pending} 个插件检测中`] : []), ...(failed ? [`${failed} 个插件检测失败`] : [])].join(' · ') : '连接后检测面板能力';
  const issue = connectionIssue(host);
  const overall = issue ? [issue.label, 'warning'] : online && bridge === 'ready' ? ['桥接在线', 'online'] : online && total ? ['Agent 在线', 'agent'] : relay === 'connecting' || bridge === 'connecting' || host?.reconnecting ? ['正在连接', 'connecting'] : bridge === 'error' ? [`${term} 异常`, 'error'] : ['等待连接', ''];
  const remoteEnabled = Boolean(host && host.config.codexRemoteEnabled !== false);
  const codexAuthorized = Boolean(remoteEnabled && host?.config.codexWriteEnabled && host.config.codexProjectIds?.length);
  const mode = s.codexSharedMode, switching = s.codexModeTarget !== null;
  const codexProgress = s.codexModeProgress || '正在检查 Codex App 和本机启动入口…';
  const configuring = s.connecting || switching || s.codexRemoteSaving;
  const codexWriteWanted = Boolean(s.codexWriteEnabled || host?.config.codexWriteEnabled);
  const codexRelevant = Boolean(remoteEnabled && (s.selected.codex.length > 0 || (host?.config.codexProjectIds?.length ?? 0) > 0 || codexWriteWanted));
  const codexBridgeBroken = host?.agents.codex?.health === 'recovering';
  const codexIncompatible = online && codexAuthorized && !s.codexReconnectRequired && host?.agents.codex?.health === 'incompatible';
  const codexNeedsReconnect = Boolean(remoteEnabled && mode?.status === 'enabled' && s.codexReconnectRequired);
  const codexRecovering = online && codexBridgeBroken && mode?.status === 'enabled';
  const windowsCodexNeedsReconnect = win && (codexNeedsReconnect || codexRecovering);
  const reconnectAction = codexNeedsReconnect || windowsCodexNeedsReconnect;
  const codexDirectReady = Boolean(mode?.status === 'enabled' && !s.codexReconnectRequired && host?.agents.codex?.health === 'writable');
  const codexWritePending = Boolean(online && codexAuthorized && !codexDirectReady && !s.codexModeReading && mode);
  useEffect(() => {
    if (codexBridgeBroken !== prevCodexBroken.current) void client.readCodexSharedMode();
    prevCodexBroken.current = codexBridgeBroken;
  }, [codexBridgeBroken, client]);
  const modeLabel = switching ? '正在接入…' : s.codexModeReading || !mode ? '检测中…' : codexIncompatible ? '直连接口不兼容' : codexRecovering ? '自动重连中' : windowsCodexNeedsReconnect ? 'App 待重连'
    : ({ enabled: 'App 已接入', disabled: 'App 直连未启用', stopped: 'App 未运行', unknown: '状态未知' } as const)[mode.status];
  const modeError = Boolean(s.codexModeError || mode?.status === 'unknown');
  const remoteStatus = s.codexRemoteError || (s.codexRemoteSaving ? '正在保存并应用远程授权…' : !host ? '正在读取已保存的远程授权…'
    : !remoteEnabled ? '远程访问已关闭；App 的后台连接保持不变，不会清除已有的模型服务错误。'
    : !host.config.codexProjectIds?.length ? '远程授权已开启；请勾选项目并保存连接配置。'
    : !online ? '远程授权已开启；连接中转服务后生效。'
    : codexAuthorized ? '已授权远程查看、新建和续聊；后台连接状态见下方。' : '已授权远程查看；新建和续聊尚未授权。');
  const agyWriteReady = Boolean(online && s.sessions && host?.agents.agy?.health === 'writable');
  const agyRecovering = online && host?.agents.agy?.health === 'recovering';
  const agentPill: [string, string] = agyRecovering ? ['Antigravity 正在恢复', 'warning'] : codexIncompatible ? ['Codex 仅查看', 'warning'] : codexRecovering ? ['Codex 正在恢复', 'warning'] : codexWritePending ? [codexNeedsReconnect ? 'Codex 待重连' : 'Codex 待直连', 'warning']
    : agyWriteReady ? ['读写就绪', 'agent']
    : online && codexAuthorized ? ['Codex 已授权', 'agent']
    : online && total ? ['仅查看', 'online']
    : total ? ['待连接', ''] : ['未共享', ''];
  // The Client reports Antigravity as `agy`; it is the same Agent as the built-in `antigravity` card.
  const agentCount = new Set<string>([...BUILTIN_AGENTS, ...Object.keys(host?.agents || {}).map(id => id === 'agy' ? 'antigravity' : id)]).size;
  const agyTotal = s.selected.project.length + s.selected.plugin.length;
  const agyStatus: [string, string] = agyRecovering ? ['正在恢复', 'warning'] : agyWriteReady ? ['读写就绪', 'online'] : online && agyTotal ? ['仅查看', 'agent'] : agyTotal ? ['待连接', ''] : ['未共享', ''];
  const codexStatus: [string, string] = !remoteEnabled ? ['已关闭', '']
    : switching ? ['正在接入…', 'connecting']
    : online && codexAuthorized ? (
      codexDirectReady ? ['读写就绪', 'online']
      : codexIncompatible ? ['仅查看', 'warning']
      : codexRecovering ? ['正在恢复', 'warning']
      : codexNeedsReconnect ? ['待重连生效', 'warning']
      : s.codexModeReading || !mode ? ['检测中…', 'connecting']
      : mode.status === 'disabled' ? ['未启用直连', 'warning']
      : mode.status === 'stopped' ? ['App 未运行', 'warning']
      : ['直连异常', 'error']
    )
    : online && s.selected.codex.length ? ['仅查看', 'agent']
    : mode?.status === 'enabled' ? ['App 已接入', 'online']
    : mode?.status === 'disabled' && codexWriteWanted ? ['未启用直连', 'warning']
    : mode?.status === 'stopped' ? ['App 未运行', codexWriteWanted ? 'warning' : '']
    : s.selected.codex.length ? ['待连接', ''] : ['未共享', ''];
  const openAgent = (agent: AgentProviderId) => { setActiveAgent(agent); navigate('/agent'); };
  const openCodexDirect = () => { focusCodexDirect.current = true; setActiveAgent('codex'); navigate('/agent'); };
  const codexNotice: { tone: 'warning' | 'error' | 'connecting'; title: string; desc: string; action: string; onAction: () => void; disabled?: boolean } | null = !host ? null
    : switching ? { tone: 'connecting', title: '正在启用 Codex App 直连…', desc: codexProgress, action: '查看进度', onAction: () => openAgent('codex') }
    : codexIncompatible ? { tone: 'warning', title: 'Codex 直连接口不兼容', desc: host.agents.codex.detail, action: '查看设置', onAction: openCodexDirect }
    : codexNeedsReconnect ? { tone: 'warning', title: 'Codex App 直连已就绪，待保存并重连', desc: 'App 直连入口已验证，点击「保存并重连」后远程新建与续聊立即生效。', action: '保存并重连', onAction: () => { void client.connect(); }, disabled: !s.ready || configuring }
    : codexRecovering ? { tone: 'warning', title: 'Codex 正在恢复连接', desc: host.agents.codex.detail, action: '查看设置', onAction: openCodexDirect }
    : !codexRelevant || s.codexModeReading || !mode ? null
    : mode.status === 'disabled' ? { tone: 'warning', title: 'Codex App 直连未启用', desc: codexWriteWanted ? '当前远程仅可查看历史，新建与续聊不可用；前往开启 App 直连（首次会重启 App）后即可恢复。' : '当前仅可查看 Codex 本地历史；如需远程新建和续聊，请前往开启 App 直连。', action: '去开启', onAction: openCodexDirect }
    : mode.status === 'stopped' ? { tone: 'warning', title: 'Codex App 未运行', desc: codexWriteWanted ? 'Codex App 未启动，远程新建与续聊不可用；前往启动并开启 App 直连后即可恢复。' : 'Codex App 未启动，当前仅可查看本地历史；前往开启 App 直连后即可远程新建和续聊。', action: '去开启', onAction: openCodexDirect }
    : (mode.status === 'unknown' || Boolean(s.codexModeError)) && codexWriteWanted ? { tone: 'error', title: 'Codex App 直连状态异常', desc: s.codexModeError || mode.detail || '无法检测 Codex App 直连状态，请前往 Codex 设置检查。', action: '前往检查', onAction: openCodexDirect }
    : null;
  const filtered = sessions.filter(item => !query.trim() || [item.tabTitle, item.title, item.cwd, `窗口 ${item.window}`, `标签 ${item.tab}`].some(v => v?.toLowerCase().includes(query.trim().toLowerCase())));
  const groups = new Map<string, TerminalSession[]>();
  for (const item of filtered) { const key = `${item.window}::${item.tab}`; groups.set(key, [...(groups.get(key) || []), item]); }
  async function copy(text: string, key: string, message: string) {
    if (!text) return;
    try { await navigator.clipboard.writeText(text); setCopied(key); client.toast(message, 'success'); }
    catch { client.report('无法写入剪贴板'); }
  }
  const choices = (kind: ChoiceKind, empty: string) => !s.choices[kind].length ? empty : s.choices[kind].map(choice => {
    const checked = s.selected[kind].includes(choice.id), result = kind === 'plugin' ? pluginPresentation(reports.find(r => r.id === choice.id), checked, shared.has(choice.id), online) : null;
    const label = choice.root
      ? <span className="choice-label-text choice-label-stacked"><span className="choice-name">{choice.name}</span><span className="choice-root">{choice.root}</span></span>
      : <span className="choice-label-text">{choice.name}</span>;
    return <label key={choice.id} title={choice.root || choice.name} data-capability={result?.status}><input type="checkbox" value={choice.id} checked={checked} onChange={e => client.select(kind, choice.id, e.target.checked)} aria-describedby={result ? 'plugin-detail-' + choice.id : undefined} />{result ? <span className="plugin-choice-content">{label}<span className="plugin-choice-status">{result.title}</span><span className="plugin-choice-detail" id={'plugin-detail-' + choice.id} hidden={!result.detail}>{result.detail}</span></span> : label}</label>;
  });
  const formDirty = Boolean(host && (s.serverUrl.trim() !== host.config.serverUrl || s.name.trim() !== host.config.name || s.token.trim()));
  const serverHost = (s.serverUrl.trim() || host?.config.serverUrl || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '') || '尚未配置服务';
  const meta = workspaceMeta(term, listedTerm, itermView), [heading, subtitle] = meta[tab] || meta.overview;
  const navDotState = online ? ' online' : relayConnecting ? ' connecting' : relay === 'error' || s.error ? ' error' : formDirty ? ' dirty' : '';
  const activeSidebarWidth = sidebarCollapsed ? DESKTOP_SIDEBAR_RAIL : sidebarWidth ?? DESKTOP_SIDEBAR_DEFAULT;
  const currentSidebarWidth = () => {
    if (sidebarCollapsed) return DESKTOP_SIDEBAR_RAIL;
    const width = document.getElementById('desktop-sidebar')?.getBoundingClientRect().width;
    return width && width > 0 ? width : sidebarWidth ?? DESKTOP_SIDEBAR_DEFAULT;
  };
  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const state = { x: event.clientX, start: currentSidebarWidth(), last: sidebarWidth, stop: () => {} };
    const move = (next: PointerEvent) => {
      const result = resolveDesktopSidebarDrag(state.start + next.clientX - state.x, desktopSidebarMax(window.innerWidth));
      commitCollapsed(result.collapsed);
      if (result.width !== null) { state.last = result.width; setSidebarWidth(result.width); }
    };
    const end = () => {
      state.stop();
      if (state.last !== null) writePreference(DESKTOP_SIDEBAR_WIDTH_KEY, String(state.last));
    };
    state.stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      setResizing(false);
      drag.current = null;
    };
    drag.current?.stop();
    drag.current = state;
    setResizing(true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const resizeByKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 48 : 16;
    const delta = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
    if (!delta) return;
    event.preventDefault();
    if (sidebarCollapsed) { if (delta > 0) commitCollapsed(false); return; }
    const now = currentSidebarWidth();
    const result = delta < 0 && now <= DESKTOP_SIDEBAR_MIN ? resolveDesktopSidebarDrag(0, 0) : resolveDesktopSidebarDrag(now + delta, desktopSidebarMax(window.innerWidth));
    commitCollapsed(result.collapsed);
    if (result.width !== null) { setSidebarWidth(result.width); writePreference(DESKTOP_SIDEBAR_WIDTH_KEY, String(result.width)); }
  };
  const resetSidebarWidth = () => { commitCollapsed(false); setSidebarWidth(null); writePreference(DESKTOP_SIDEBAR_WIDTH_KEY, ''); };
  // Drives the bridge animation: idle track, scanning packets while connecting, glowing beam once linked.
  const phase = online ? 'linked' : relayConnecting ? 'connecting' : 'idle';
  const leftActive = bridge === 'ready' || online && total > 0;
  const bindings: DesktopViewBindings = {
    'client-shell': { className: 'client-shell' + (resizing ? ' is-resizing' : ''), 'data-sidebar-collapsed': sidebarCollapsed ? 'true' : undefined, style: { '--sidebar-w': `${activeSidebarWidth}px` } as CSSProperties } as DesktopViewBindings['client-shell'],
    'desktop-sidebar': {},
    'sidebar-resizer': { onPointerDown: beginResize, onKeyDown: resizeByKeyboard, onDoubleClick: resetSidebarWidth, 'aria-valuemin': DESKTOP_SIDEBAR_RAIL, 'aria-valuemax': DESKTOP_SIDEBAR_MAX, 'aria-valuenow': activeSidebarWidth },
    'sidebar-toggle': { 'aria-expanded': !sidebarCollapsed, 'aria-label': sidebarCollapsed ? '展开左侧导航栏' : '收起左侧导航栏', title: sidebarCollapsed ? `展开侧边栏 (${mod}B)` : `收起为图标栏 (${mod}B)`, onClick: () => commitCollapsed(value => !value) },
    'connection-nav-dot': { className: 'nav-status-dot' + navDotState },
    'sidebar-status-btn': { title: `${overall[0]} · ${serverHost}（点击管理连接）`, onClick: () => navigate('/connection') },
    'jump-overview': { hidden: true, onClick: () => navigate('/overview') },
    'jump-connection': { hidden: tab === 'connection', onClick: () => navigate('/connection') },
    'pipeline-diagram': { 'data-phase': phase } as DesktopViewBindings['pipeline-diagram'],
    'session-filter': { ref: search, value: query, placeholder: itermView ? `筛选窗口、标签或目录 (${mod}K)` : `筛选会话或目录 (${mod}K)`, 'aria-label': `筛选 ${listedTerm} 会话`, onChange: e => setQuery(e.target.value) },
    'overall-pill': { className: 'status-pill ' + overall[1] }, 'theme-toggle': { title: theme === 'light' ? '切换到深色模式' : '切换到浅色模式', onClick: event => { replayAnimation(event.currentTarget, 'theme-spin'); setTheme(theme === 'light' ? 'dark' : 'light'); client.toast(theme === 'light' ? '已切换为深色主题' : '已切换为浅色主题'); } },
    'bridge-status': { className: 'status-pill ' + pill(bridge) }, 'relay-status': { className: 'status-pill ' + pill(relay) },
    'node-iterm': { className: 'pipe-node pipe-source ' + pill(bridge) }, 'node-relay': { className: 'pipe-node ' + pill(relay) },
    'node-agent': { className: 'pipe-node pipe-source' + (online && total ? ' agent' : relay === 'connecting' && total ? ' connecting' : '') },
    'link-left': { className: 'pipe-link' + (leftActive ? ' active' : bridge === 'connecting' || relayConnecting ? ' connecting' : '') },
    'link-right': { className: 'pipe-link' + (online ? ' active' : relayConnecting ? ' connecting' : '') },
    'connect-form': { onSubmit: e => { e.preventDefault(); void client.connect(); }, ...(formDirty ? { 'data-form-dirty': 'true' } : {}) } as DesktopViewBindings['connect-form'], 'token-saved-badge': { hidden: !host?.config.tokenConfigured },
    'server-url': { value: s.serverUrl, onChange: e => client.store.setState({ serverUrl: e.target.value }) }, 'device-name': { ...(win && { placeholder: '例如 My Windows PC' }), value: s.name, onChange: e => client.store.setState({ name: e.target.value }) },
    'client-token': { type: showToken ? 'text' : 'password', value: s.token, placeholder: host?.config.tokenConfigured ? '密钥已配置，留空继续使用' : '填写 .env 中的 CLIENT_TOKEN', onChange: e => client.store.setState({ token: e.target.value }) },
    'toggle-token': { 'aria-pressed': showToken, 'aria-label': showToken ? '隐藏客户端密钥' : '显示客户端密钥', onClick: () => setShowToken(!showToken) },
    connect: { disabled: !s.ready || configuring, 'aria-busy': s.connecting || relayConnecting }, 'apply-agent-changes': { disabled: !s.ready || configuring, onClick: () => void client.connect() },
    retry: { hidden: !mac && !win, disabled: !online, title: `${retryLabel} (${mod}⇧R)`, onClick: () => void client.action('retry') }, disconnect: { disabled: relay === 'offline' && !host?.reconnecting, onClick: () => void client.action('disconnect') }, error: { hidden: !s.error, className: 'error shake' },
    'jump-agent': { onClick: () => navigate('/agent') }, 'jump-terminal': { onClick: () => navigate('/terminal') }, 'agent-dirty-bar': { hidden: !isDirty(s) },
    'select-agent-antigravity': { 'aria-selected': activeAgent === 'antigravity', onClick: () => setActiveAgent('antigravity') },
    'select-agent-codex': { 'aria-selected': activeAgent === 'codex', onClick: () => setActiveAgent('codex') },
    'agent-pane-antigravity': { hidden: activeAgent !== 'antigravity' },
    'agent-pane-codex': { hidden: activeAgent !== 'codex' },
    'agent-card-agy-pill': { className: 'status-pill ' + agyStatus[1] },
    'agy-pane-pill': { className: 'status-pill ' + agyStatus[1] },
    'agent-card-codex-pill': { className: 'status-pill ' + codexStatus[1] },
    'codex-pane-pill': { className: 'status-pill ' + codexStatus[1] },
    'overview-agent-pill': { className: 'status-pill ' + agentPill[1] }, 'overview-term-pill': { className: 'status-pill ' + pill(bridge) }, 'overview-write-pill': { className: 'status-pill' + (codexWritePending ? ' warning' : s.sessions || codexAuthorized ? ' agent' : '') },
    'overview-codex-notice': { hidden: !codexNotice, role: codexNotice?.tone === 'error' ? 'alert' : 'status', ...(codexNotice ? { 'data-tone': codexNotice.tone } : {}) } as DesktopViewBindings['overview-codex-notice'],
    'overview-codex-action': { disabled: Boolean(codexNotice?.disabled), onClick: () => codexNotice?.onAction() },
    'codex-remote-enabled': { checked: remoteEnabled, disabled: !s.ready || configuring, 'aria-busy': s.codexRemoteSaving, onChange: e => void client.setCodexRemoteEnabled(e.target.checked) },
    'codex-remote-label': { className: 'status-pill ' + (s.codexRemoteSaving ? 'connecting' : remoteEnabled ? 'online' : '') },
    'codex-remote-status': { className: s.codexRemoteError ? 'error' : 'panel-card-note', role: s.codexRemoteError ? 'alert' : 'status' },
    'codex-connect-backend': {
      disabled: !s.ready || configuring || s.codexModeReading || !mode || mode.status === 'unknown' || (mode.status === 'enabled' && !reconnectAction && !((mac || win) && codexIncompatible)),
      'aria-busy': switching || s.connecting, onClick: () => void (reconnectAction ? client.connect() : client.connectCodexBackend()),
    },
    'codex-mode-label': { className: 'status-pill ' + (switching || s.codexModeReading ? 'connecting' : windowsCodexNeedsReconnect ? 'warning' : mode?.status === 'enabled' ? 'online' : mode?.status === 'unknown' ? 'error' : '') },
    'codex-mode-status': { className: modeError ? 'error' : 'panel-card-note', role: modeError ? 'alert' : 'status' },
    'codex-write': { checked: s.codexWriteEnabled, disabled: configuring, onChange: e => client.store.setState({ codexWriteEnabled: e.target.checked }) },
    'session-write': { checked: s.sessions, disabled: !s.sessionReady || s.sessionSaving, onChange: e => void client.setSessions(e.target.checked) }, 'session-write-note': { className: s.sessionError ? 'error' : '' },
    'toggle-all-projects': { disabled: !s.choices.project.length, onClick: client.toggleProjects }, 'refresh-plugins': { onClick: () => void client.refresh('plugin') }, 'refresh-codex': { disabled: switching || s.codexModeReading, onClick: () => void client.refresh('codex') },
    'filter-clear': { hidden: !query, onClick: () => { setQuery(''); search.current?.focus(); } },
  };
  const ask = (message: string) => typeof window.confirm !== 'function' || window.confirm(message);
  const copyPassword = async () => {
    try {
      const password = s.password ?? await client.readPassword();
      await copy(password, 'device-password', '已复制访问密码');
    } catch (error) { client.report(error); }
    finally { if (!client.store.getState().passwordVisible) client.store.setState({ password: null }); }
  };
  Object.assign(bindings, {
    'regenerate-device-id': { disabled: !host || s.identitySaving, onClick: () => { if (ask('重新生成后，本机会使用新的设备 ID 和访问密码，Web 端保存的旧凭据全部失效，需要重新添加。确定继续吗？')) void client.regenerateDeviceId(); } },
    'copy-device-id': { className: 'btn-ghost btn-icon' + (copied === 'device-id' ? ' btn-copied' : ''), disabled: !host?.deviceId, onClick: () => void copy(host?.deviceId || '', 'device-id', '已复制设备 ID') },
    'toggle-password': { 'aria-pressed': s.passwordVisible, 'aria-label': s.passwordVisible ? '隐藏访问密码' : '显示访问密码', disabled: !host, onClick: () => void client.togglePassword() },
    'copy-password': { className: 'btn-ghost btn-icon' + (copied === 'device-password' ? ' btn-copied' : ''), disabled: !host, onClick: () => void copyPassword() },
    'password-form': { hidden: !s.passwordEditing, onSubmit: event => { event.preventDefault(); void client.setPassword(s.passwordDraft); } },
    'password-input': { value: s.passwordDraft, disabled: s.identitySaving, onChange: event => client.store.setState({ passwordDraft: event.target.value }) },
    'password-save': { disabled: s.identitySaving, 'aria-busy': s.identitySaving },
    'password-cancel': { onClick: () => client.store.setState({ passwordEditing: false, passwordDraft: '', identityError: '' }) },
    'identity-actions': { hidden: s.passwordEditing },
    'edit-password': { disabled: !host || s.identitySaving, onClick: () => client.store.setState({ passwordEditing: true, passwordDraft: '', identityError: '' }) },
    'random-password': { disabled: !host || s.identitySaving, onClick: () => { if (ask('生成新密码后，使用旧密码的 Web 页面会立即断开。确定继续吗？')) void client.setPassword(null); } },
    'identity-status': { className: s.identityError ? 'error' : 'panel-card-note', role: s.identityError ? 'alert' : 'status' },
    'access-tab-count': { className: 'tab-chip' + (webs.length ? ' is-live' : '') },
    'access-status': { className: s.accessError ? 'error' : 'panel-card-note', role: s.accessError ? 'alert' : 'status' },
  } satisfies DesktopViewBindings);
  const tabTitles = {
    overview: `总览 (${mod}1)`,
    agent: `Agent · ${agentCount} 个已接入 (${mod}2)`,
    terminal: `${term} · ${sessions.length} 个会话 (${mod}3)`,
    access: `远程访问 · ${webs.length} 个在线设备`,
    connection: `连接设置 (${mod}5)`,
    about: `关于 (${mod}6)`,
  };
  for (const value of ['overview', 'agent', 'terminal', 'access', 'connection', 'about'] as const) { bindings[`tab-${value}`] = { 'aria-selected': tab === value, title: tabTitles[value], onClick: () => navigate('/' + value) }; bindings[`panel-${value}`] = { hidden: tab !== value }; }
  for (const key of ['copy-url', 'overview-copy-url'] as const) bindings[key] = { className: (key === 'copy-url' ? 'input-trailing' : 'btn-ghost copy-url-btn') + (copied === key ? ' btn-copied' : ''), onClick: () => void copy(s.serverUrl.trim(), key, '已复制服务地址，可在手机浏览器打开') };
  const content: DesktopViewContent = {
    'panel-about': tab === 'about' ? <AboutPanel api={client.api} /> : null,
    'workspace-heading': heading,
    'workspace-subtitle': subtitle,
    'sidebar-server-hint': serverHost,
    'codex-remote-label': s.codexRemoteSaving ? '保存中…' : !host ? '读取中…' : remoteEnabled ? '已开启' : '已关闭',
    'codex-remote-status': remoteStatus,
    'codex-mode-label': modeLabel,
    'codex-connect-backend': reconnectAction ? '保存并重连' : (mac || win) && (codexIncompatible || mode?.sharedBackend && mode.status !== 'enabled') ? '重启并连接新版 Codex' : undefined,
    'codex-mode-note': mode?.sharedBackend ? '首次连接会重启 Codex，运行中的任务可能中断。连接后自动接入已共享的项目。' : win ? '首次启用会自动重启 App，必要时强制退出并中断运行中的任务。启用后请保存并重连。App 普通启动后可能需要再次启用。' : undefined,
    'codex-mode-status': switching ? codexProgress : s.codexModeReading ? '正在读取 App 实际后台连接…' : [s.codexModeError, mode?.detail].filter(Boolean).join(' '),
    'overall-pill': overall[0], 'bridge-status': `${term} ` + (names[bridge] || bridge), 'relay-status': '服务 ' + (names[relay] || relay), detail: issue?.detail || host?.detail || '尚未连接',
    'connect-label': online || relayConnecting ? '保存并重连' : '连接服务', 'connect-kbd': `${mod}↵`, 'surface-badge': `${platformName} 桥接端`, error: s.error, 'overview-url': s.serverUrl.trim() || host?.config.serverUrl || '',
    'copy-url': copied === 'copy-url' ? checkIcon : copyIcon,
    'overview-copy-url': <>{copied === 'overview-copy-url' ? checkIcon : copyIcon}<span>{copied === 'overview-copy-url' ? '已复制' : '复制地址'}</span></>,
    'theme-toggle': <><svg className="icon icon-sun" viewBox="0 0 24 24" {...{ hidden: theme === 'light' }}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></svg><svg className="icon icon-moon" viewBox="0 0 24 24" {...{ hidden: theme !== 'light' }}><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></svg></>,
    'toggle-token': <><svg className="icon icon-eye" viewBox="0 0 24 24" {...{ hidden: showToken }}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg><svg className="icon icon-eye-off" viewBox="0 0 24 24" {...{ hidden: !showToken }}><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A11 11 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3.2 4.2M6.2 6.2A18 18 0 0 0 2 12s3.5 7 10 7a11 11 0 0 0 5.8-1.8" /></svg></>,
    'overview-agent-subtitle': `${agentCount} 个已接入 Agent · 独立管理`,
    'overview-codex-notice-title': codexNotice?.title,
    'overview-codex-notice-desc': codexNotice?.desc,
    'overview-codex-action': codexNotice?.action,
    'overview-agent-pill': agentPill[0], 'agent-tab-count': String(agentCount), 'agent-roster-count': String(agentCount),
    'agent-card-agy-pill': agyStatus[0], 'agy-pane-pill': agyStatus[0],
    'agent-card-codex-pill': codexStatus[0], 'codex-pane-pill': codexStatus[0],
    'agent-card-agy-meta': <>
      <span className="agent-metric-chip">项目 <b>{s.selected.project.length}/{s.choices.project.length}</b></span>
      <span className="agent-metric-chip">插件 <b>{s.selected.plugin.length}/{s.choices.plugin.length}</b></span>
      {online ? <span className="agent-metric-chip">面板 <b>{panels}</b></span> : null}
    </>,
    'agent-card-codex-meta': <>
      <span className="agent-metric-chip">项目 <b>{s.selected.codex.length}/{s.choices.codex.length}</b></span>
      <span className="agent-metric-chip">{remoteEnabled ? '远程已开启' : '远程已关闭'}</span>
      <span className="agent-metric-chip">{modeLabel}</span>
    </>,
    'projects-count': s.choices.project.length ? `${s.selected.project.length}/${s.choices.project.length}` : '0', 'plugins-count': `已勾选 ${s.selected.plugin.length}/${s.choices.plugin.length}`, 'codex-count': `${s.selected.codex.length}/${s.choices.codex.length}`,
    'codex-detail': s.codexError || host?.agents.codex?.detail || '共享后从 /codex 进入；项目和写入权限在保存连接配置后生效', 'plugins-capability-summary': summary,
    'agy-detail': host?.agyDetail || '', 'overview-agent-detail': host?.agyDetail || (total ? '点击上方任一 Agent，可分别配置共享范围、插件与写入权限。' : '暂未勾选项目或插件，可在「Agent」标签页中分别配置。'),
    'overview-agent-meta': <>
      <div className="overview-agent-item" role="button" tabIndex={0} title="管理 Antigravity 共享与插件权限" onClick={() => openAgent('antigravity')} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAgent('antigravity'); } }}>
        <div className="overview-agent-left">
          <span className="overview-agent-dot is-antigravity" aria-hidden="true"></span>
          <strong>Antigravity</strong>
          <span className="overview-agent-summary">{s.selected.project.length} 项目 · {s.selected.plugin.length} 插件{online ? ` · ${panels} 面板` : ''}</span>
        </div>
        <span className={'overview-agent-state ' + agyStatus[1]}>{agyStatus[0]}</span>
      </div>
      <div className={'overview-agent-item' + (codexStatus[1] === 'warning' ? ' is-warning' : codexStatus[1] === 'error' ? ' is-error' : '')} role="button" tabIndex={0} title="管理 Codex 接入与共享项目" onClick={() => openAgent('codex')} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAgent('codex'); } }}>
        <div className="overview-agent-left">
          <span className="overview-agent-dot is-codex" aria-hidden="true"></span>
          <strong>Codex</strong>
          <span className="overview-agent-summary">{s.selected.codex.length} 项目 · {modeLabel}</span>
        </div>
        <span className={'overview-agent-state ' + codexStatus[1]}>{codexStatus[0]}</span>
      </div>
    </>,
    'overview-write-pill': codexIncompatible ? 'Codex 仅查看' : codexRecovering ? 'Codex 正在恢复' : agyRecovering ? 'Antigravity 正在恢复' : codexAuthorized
      ? codexWritePending
        ? (agyWriteReady ? 'Antigravity 可续聊 · Codex 待直连' : codexNeedsReconnect ? 'Codex 待保存并重连' : 'Codex 待启用直连')
        : (s.sessions ? 'Antigravity / Codex 已授权续聊' : 'Codex 已授权续聊')
      : s.sessions ? 'Antigravity 已授权续聊' : '手机仅查看历史',
    'session-write-note': s.sessionError || (s.sessionSaving ? '正在保存…' : s.sessions ? '已开启。Antigravity 扩展就绪后，手机端可新建和续聊。' : '已关闭。手机端仅可查看已共享项目的历史对话。'),
    'toggle-all-projects': s.choices.project.length && s.choices.project.every(c => s.selected.project.includes(c.id)) ? '清空' : '全选',
    'agy-projects': choices('project', '未发现本地 Antigravity 项目'), 'agy-plugins': choices('plugin', '未发现声明 MCP 服务的本地插件'),
    'codex-projects': s.codexError ? '已保存的 Codex 共享选择保持不变，修复后可刷新。' : choices('codex', '未发现 Codex App 项目，请先在 App 中添加项目'),
    'nav-terminal-label': term, 'pipe-terminal-title': term, 'overview-term-title': term, retry: retryLabel,
    'overview-term-subtitle': mac ? '客户端托管的终端会话与 iTerm2 同步' : `客户端托管的 ${term} 会话`,
    'adapter-terminal': <><i className="adapter-dot" aria-hidden="true"></i>{term}<em>{mac ? '支持 iTerm2' : '已接入'}</em></>,
    'tip-terminal': <><strong>{term}会话</strong>可以在客户端或网页新建，退出客户端后结束。{mac && ' iTerm2 页签同步它自己的窗口和分屏。'}</>,
    'overview-access-note': `在手机或任意浏览器打开下方地址，用本机设备 ID 和访问密码添加后，即可访问本机的${term}会话与已授权的 Agent。`,
    'overview-term-pill': names[bridge] || bridge,
    'overview-term-meta': hostedSessions.length ? `已打开 ${hostedSessions.length} 个会话` : '暂无打开的会话',
    'overview-term-preview': hostedSessions.length ? hostedSessions.slice(0, 3).map(session => <div className="preview-item" key={session.id} role="button" tabIndex={0} title={`查看全部${term}会话`} onClick={() => { switchTerminal(false); navigate('/terminal'); }} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchTerminal(false); navigate('/terminal'); } }}><strong>{session.tabTitle || session.title}</strong><span>{shortCwd(session.cwd)}</span></div>)
      : <span className="preview-empty">{`在「${term}」页新建会话后会显示在此处。`}</span>,
    'terminal-sources': mac ? <div className="terminal-source-switch" role="group" aria-label="终端来源">
      <button type="button" className="btn-ghost" aria-pressed={!itermView} onClick={() => switchTerminal(false)}>终端</button>
      <button type="button" className="btn-ghost" aria-pressed={itermView} onClick={() => switchTerminal(true)}>iTerm2</button>
    </div> : null,
    'session-count': query ? `${filtered.length}/${sessions.length}` : String(sessions.length),
    'terminal-filter-summary': sessions.length ? query ? `匹配 ${filtered.length} / ${sessions.length} 个会话` : `共 ${sessions.length} 个本地会话` : itermView && listedBridge !== 'ready' ? names[listedBridge] : '暂无活跃会话',
    'session-list': !itermView ? (mac || win ? <HostedTerminalList term={term} sessions={filtered} total={sessions.length} copied={copied} onCopy={(cwd, id) => void copy(cwd, id, '已复制会话工作目录')}
        onCreate={() => void client.createTerminal()} onClose={id => { if (ask('确定关闭这个终端会话？其中正在运行的命令会被终止。')) void client.closeTerminal(id); }} /> : <div className="empty-panel">此平台暂未支持本机终端。</div>)
      : !filtered.length ? <div className="empty-panel"><h3>{query ? '没有匹配的会话' : listedBridge === 'ready' ? 'iTerm2 暂无打开的会话' : '尚未发现 iTerm2 会话'}</h3>
        <p>{query ? '请调整筛选关键词或点击清除按钮查看全部会话。' : listedBridge === 'ready' ? '请在 iTerm2 中新建一个终端标签页。' : host?.iterm2?.detail || '连接中转服务后，可授权同步 iTerm2 会话。'}</p>
        {online && listedBridge === 'error' && <button type="button" className="btn-ghost" onClick={() => void client.action('retry')}>重连 iTerm2</button>}
      </div> : [...groups].map(([key, items]) => <section className="tab-group" key={key}><div className="tab-group-header"><h3 className="tab-group-title">{items[0].tabTitle || '未命名标签'}</h3><span className="tab-group-loc">窗口 {items[0].window} / 标签 {items[0].tab}</span></div>{items.map((session, index) => <div className="session-row" key={session.id}><span className="pane-badge">{index + 1}</span><strong>{session.title}</strong><small title={session.cwd || ''}>{session.cwd || '目录未上报'}</small><button type="button" className={'btn-icon btn-ghost copy-path-btn' + (copied === session.id ? ' btn-copied' : '')} aria-label="复制工作目录路径" title={session.cwd ? `复制路径：${session.cwd}` : '无目录可复制'} disabled={!session.cwd} onClick={() => void copy(session.cwd || '', session.id, '已复制会话工作目录')}>{copied === session.id ? checkIcon : copyIcon}</button></div>)}</section>),
    'device-id': host?.deviceId ? formatDeviceId(host.deviceId) : '读取中…',
    'device-password': s.passwordVisible && s.password ? s.password : '••••••••',
    'copy-device-id': copied === 'device-id' ? checkIcon : copyIcon,
    'copy-password': copied === 'device-password' ? checkIcon : copyIcon,
    'toggle-password': <><svg className="icon icon-eye" viewBox="0 0 24 24" {...{ hidden: s.passwordVisible }}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg><svg className="icon icon-eye-off" viewBox="0 0 24 24" {...{ hidden: !s.passwordVisible }}><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A11 11 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3.2 4.2M6.2 6.2A18 18 0 0 0 2 12s3.5 7 10 7a11 11 0 0 0 5.8-1.8" /></svg></>,
    'password-save': s.identitySaving ? '保存中…' : '保存密码',
    'identity-status': s.identityError || host?.identityNotice || undefined,
    'access-tab-count': String(webs.length), 'access-web-count': String(webs.length), 'access-block-count': String(blocks.length),
    'access-webs': <WebList webs={webs} blocklist={blocks} online={online} saving={s.accessSaving} onKick={client.kickWeb} onBlock={client.blockWeb} />,
    'access-blocklist': <BlockList entries={blocks} saving={s.accessSaving} onUnblock={id => { if (ask('解除后，这个浏览器可以再次用访问密码连接本机。确定解除吗？')) void client.unblockWeb(id); }} />,
    'access-status': s.accessError || undefined,
    'toast-region': s.toast ? <div key={s.toastRevision} className={`toast ${s.toastTone}${leaving ? ' leaving' : ''}`}>{s.toast}</div> : null,
  };
  async function controlWindow(action: WindowsWindowAction) {
    try {
      const result = await client.api.windowAction?.(action);
      if (result && !result.ok) client.toast(result.error);
    } catch (error) { client.toast(errorMessage(error)); }
  }
  const windowControls = win && client.api.windowAction ? <div className="windows-window-controls" role="group" aria-label="窗口控制">
    {windowButtons.map(({ action, label, icon }) => <button key={action} type="button" data-window-action={action}
      aria-label={label} title={label} onClick={() => void controlWindow(action)}><span aria-hidden="true">{icon}</span></button>)}
  </div> : undefined;
  return <DesktopView bindings={bindings} content={content} windowControls={windowControls} />;
}
