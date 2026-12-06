import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useStore } from 'zustand';
import { createDesktop, isDirty, type ChoiceKind, type Desktop } from './store.ts';
import { DesktopView, type DesktopViewBindings } from './DesktopView.tsx';
import { pluginPresentation } from './presentation.ts';
import { readPreference, replayAnimation, writePreference } from '../ui/preferences.ts';
import type { TerminalSession } from '../../shared/terminal.ts';
const names: Record<string, string> = { offline: '未连接', connecting: '连接中', online: '已连接', ready: '已连接', error: '连接失败' };
const pill = (value: string) => ['ready', 'online'].includes(value) ? 'online' : ['connecting', 'error'].includes(value) ? value : '';
const copyIcon = <svg className="icon" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>;
export function DesktopPage({ client: supplied }: { client?: Desktop }) {
  const [client] = useState(() => supplied || createDesktop(window.remoteClient));
  const s = useStore(client.store), navigate = useNavigate(), location = useLocation();
  const tab = ['agent', 'terminal'].includes(location.pathname.slice(1)) ? location.pathname.slice(1) : 'overview';
  const [theme, setTheme] = useState(() => readPreference('remote-ssh-client-theme', 'dark'));
  const [showToken, setShowToken] = useState(false), [query, setQuery] = useState(''), [copied, setCopied] = useState('');
  const [leaving, setLeaving] = useState(false), search = useRef<HTMLInputElement>(null);
  const focusSearch = useRef(false);
  useLayoutEffect(() => { if (tab === 'terminal' && focusSearch.current) { focusSearch.current = false; search.current?.focus(); search.current?.select(); } }, [tab]);
  useEffect(() => {
    void client.start();
    const refresh = () => { void client.readSessions(); void client.readCodexSharedMode(); };
    window.addEventListener('focus', refresh);
    return () => { window.removeEventListener('focus', refresh); client.stop(); };
  }, [client]);
  useEffect(() => { document.documentElement.dataset.theme = theme; writePreference('remote-ssh-client-theme', theme); }, [theme]);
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
      else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if (tab === 'terminal') { search.current?.focus(); search.current?.select(); } else { focusSearch.current = true; navigate('/terminal'); } }
      else if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'r' && s.host?.relay === 'online') { event.preventDefault(); void client.action('retry'); }
      else if (event.key === 'Escape' && document.activeElement === search.current && query) { event.preventDefault(); setQuery(''); }
    };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  });
  const host = s.host, relay = host?.relay || 'offline', bridge = host?.bridge || 'offline', sessions = host?.sessions || [];
  const total = s.selected.project.length + s.selected.plugin.length + s.selected.codex.length;
  const online = relay === 'online', shared = new Set(host?.config.pluginIds || []);
  const reports = host?.pluginReports || [], active = online ? reports.filter(r => shared.has(r.id)) : [];
  const panels = active.reduce((count, r) => count + r.panelCount, 0), failed = active.filter(r => ['error', 'partial'].includes(r.status)).length, pending = online ? shared.size - active.length : 0;
  const summary = online ? [`当前可共享 ${panels} 个面板`, ...(pending ? [`${pending} 个插件检测中`] : []), ...(failed ? [`${failed} 个插件检测失败`] : [])].join(' · ') : '连接后检测面板能力';
  const overall = online && bridge === 'ready' ? ['桥接在线', 'online'] : online && total ? ['Agent 在线', 'agent'] : relay === 'connecting' || bridge === 'connecting' || host?.reconnecting ? ['正在连接', 'connecting'] : bridge === 'error' ? ['终端异常', 'error'] : ['等待连接', ''];
  const remoteEnabled = Boolean(host && host.config.codexRemoteEnabled !== false);
  const codexAuthorized = Boolean(remoteEnabled && host?.config.codexWriteEnabled && host.config.codexProjectIds?.length);
  const mode = s.codexSharedMode, switching = s.codexModeTarget !== null;
  const configuring = s.connecting || switching || s.codexRemoteSaving;
  const modeLabel = switching ? '正在接入…' : s.codexModeReading || !mode ? '检测中…'
    : ({ enabled: 'App 已接入', disabled: 'App 直连未启用', stopped: 'App 未运行', unknown: '状态未知' } as const)[mode.status];
  const modeError = Boolean(s.codexModeError || mode?.status === 'unknown');
  const remoteStatus = s.codexRemoteError || (s.codexRemoteSaving ? '正在保存并应用远程授权…' : !host ? '正在读取已保存的远程授权…'
    : !remoteEnabled ? '远程访问已关闭；App 的后台连接保持不变，不会清除已有的模型服务错误。'
    : !host.config.codexProjectIds?.length ? '远程授权已开启；请勾选项目并保存连接配置。'
    : !online ? '远程授权已开启；连接中转服务后生效。'
    : codexAuthorized ? '已授权远程查看、新建和续聊；后台连接状态见下方。' : '已授权远程查看；新建和续聊尚未授权。');
  const agentPill = online && s.selected.project.length && s.sessions ? ['读写就绪', 'agent'] : online && codexAuthorized ? ['Codex 已授权', 'agent'] : online && total ? ['仅查看', 'online'] : total ? ['待连接', ''] : ['未共享', ''];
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
    const label = <span className="choice-label-text">{choice.root ? `${choice.name} · ${choice.root}` : choice.name}</span>;
    return <label key={choice.id} title={choice.root || choice.name} data-capability={result?.status}><input type="checkbox" value={choice.id} checked={checked} onChange={e => client.select(kind, choice.id, e.target.checked)} aria-describedby={result ? 'plugin-detail-' + choice.id : undefined} />{result ? <span className="plugin-choice-content">{label}<span className="plugin-choice-status">{result.title}</span><span className="plugin-choice-detail" id={'plugin-detail-' + choice.id} hidden={!result.detail}>{result.detail}</span></span> : label}</label>;
  });
  const bindings: DesktopViewBindings = {
    'overall-pill': { className: 'status-pill ' + overall[1] }, 'theme-toggle': { title: theme === 'light' ? '切换到深色模式' : '切换到浅色模式', onClick: event => { replayAnimation(event.currentTarget, 'theme-spin'); setTheme(theme === 'light' ? 'dark' : 'light'); client.toast(theme === 'light' ? '已切换为深色主题' : '已切换为浅色主题'); } },
    'bridge-status': { className: 'status-pill ' + pill(bridge) }, 'relay-status': { className: 'status-pill ' + pill(relay) },
    'node-iterm': { className: 'pipe-node pipe-source ' + pill(bridge) }, 'node-relay': { className: 'pipe-node ' + pill(relay) },
    'node-agent': { className: 'pipe-node pipe-source' + (online && total ? ' agent' : relay === 'connecting' && total ? ' connecting' : '') },
    'link-left': { className: 'pipe-link' + (bridge === 'ready' || online && total ? ' active' : '') }, 'link-right': { className: 'pipe-link' + (online ? ' active' : '') },
    'connect-form': { onSubmit: e => { e.preventDefault(); void client.connect(); } }, 'token-saved-badge': { hidden: !host?.config.tokenConfigured },
    'server-url': { value: s.serverUrl, onChange: e => client.store.setState({ serverUrl: e.target.value }) }, 'device-name': { value: s.name, onChange: e => client.store.setState({ name: e.target.value }) },
    'client-token': { type: showToken ? 'text' : 'password', value: s.token, placeholder: host?.config.tokenConfigured ? '密钥已配置，留空继续使用' : '填写 .env 中的 CLIENT_TOKEN', onChange: e => client.store.setState({ token: e.target.value }) },
    'toggle-token': { 'aria-pressed': showToken, 'aria-label': showToken ? '隐藏客户端密钥' : '显示客户端密钥', onClick: () => setShowToken(!showToken) },
    connect: { disabled: !s.ready || configuring }, 'apply-agent-changes': { disabled: !s.ready || configuring, onClick: () => void client.connect() },
    retry: { disabled: !online, onClick: () => void client.action('retry') }, disconnect: { disabled: relay === 'offline' && !host?.reconnecting, onClick: () => void client.action('disconnect') }, error: { hidden: !s.error, className: 'error shake' },
    'jump-agent': { onClick: () => navigate('/agent') }, 'jump-terminal': { onClick: () => navigate('/terminal') }, 'agent-dirty-bar': { hidden: !isDirty(s) },
    'overview-agent-pill': { className: 'status-pill ' + agentPill[1] }, 'overview-term-pill': { className: 'status-pill ' + pill(bridge) }, 'overview-write-pill': { className: 'status-pill' + (s.sessions || codexAuthorized ? ' agent' : '') },
    'codex-remote-enabled': { checked: remoteEnabled, disabled: !s.ready || configuring, 'aria-busy': s.codexRemoteSaving, onChange: e => void client.setCodexRemoteEnabled(e.target.checked) },
    'codex-remote-label': { className: 'status-pill ' + (s.codexRemoteSaving ? 'connecting' : remoteEnabled ? 'online' : '') },
    'codex-remote-status': { className: s.codexRemoteError ? 'error' : 'panel-card-note', role: s.codexRemoteError ? 'alert' : 'status' },
    'codex-connect-backend': { disabled: !s.ready || configuring || s.codexModeReading || !mode || mode.status === 'unknown' || mode.status === 'enabled', 'aria-busy': switching, onClick: () => void client.connectCodexBackend() },
    'codex-mode-label': { className: 'status-pill ' + (switching || s.codexModeReading ? 'connecting' : mode?.status === 'enabled' ? 'online' : mode?.status === 'unknown' ? 'error' : '') },
    'codex-mode-status': { className: modeError ? 'error' : 'panel-card-note', role: modeError ? 'alert' : 'status' },
    'codex-write': { checked: s.codexWriteEnabled, disabled: configuring, onChange: e => client.store.setState({ codexWriteEnabled: e.target.checked }) },
    'session-write': { checked: s.sessions, disabled: !s.sessionReady || s.sessionSaving, onChange: e => void client.setSessions(e.target.checked) }, 'session-write-note': { className: s.sessionError ? 'error' : '' },
    'toggle-all-projects': { disabled: !s.choices.project.length, onClick: client.toggleProjects }, 'refresh-plugins': { onClick: () => void client.refresh('plugin') }, 'refresh-codex': { disabled: switching || s.codexModeReading, onClick: () => void client.refresh('codex') },
    'session-filter': { ref: search, value: query, onChange: e => setQuery(e.target.value) }, 'filter-clear': { hidden: !query, onClick: () => { setQuery(''); search.current?.focus(); } },
  };
  for (const value of ['overview', 'agent', 'terminal'] as const) { bindings[`tab-${value}`] = { 'aria-selected': tab === value, onClick: () => navigate('/' + value) }; bindings[`panel-${value}`] = { hidden: tab !== value }; }
  for (const key of ['copy-url', 'overview-copy-url'] as const) bindings[key] = { className: (key === 'copy-url' ? 'input-trailing' : 'btn-ghost copy-url-btn') + (copied === key ? ' btn-copied' : ''), onClick: () => void copy(s.serverUrl.trim(), key, '已复制服务地址，可在手机浏览器打开') };
  const content: Partial<Record<keyof DesktopViewBindings, ReactNode>> = {
    'codex-remote-label': s.codexRemoteSaving ? '保存中…' : !host ? '读取中…' : remoteEnabled ? '已开启' : '已关闭',
    'codex-remote-status': remoteStatus,
    'codex-mode-label': modeLabel,
    'codex-mode-status': switching ? '正在启用 App 直连并验证状态；如 App 显示退出提示，请在本机处理。' : s.codexModeReading ? '正在读取 App 实际后台连接…' : [s.codexModeError, mode?.detail].filter(Boolean).join(' '),
    'overall-pill': overall[0], 'bridge-status': '终端 ' + (names[bridge] || bridge), 'relay-status': '服务 ' + (names[relay] || relay), detail: host?.detail || '尚未连接',
    'connect-label': online ? '保存并重连' : '连接服务', error: s.error, 'overview-url': s.serverUrl.trim() || host?.config.serverUrl || '',
    'theme-toggle': <><svg className="icon icon-sun" viewBox="0 0 24 24" {...{ hidden: theme === 'light' }}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></svg><svg className="icon icon-moon" viewBox="0 0 24 24" {...{ hidden: theme !== 'light' }}><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></svg></>,
    'toggle-token': <><svg className="icon icon-eye" viewBox="0 0 24 24" {...{ hidden: showToken }}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg><svg className="icon icon-eye-off" viewBox="0 0 24 24" {...{ hidden: !showToken }}><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A11 11 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3.2 4.2M6.2 6.2A18 18 0 0 0 2 12s3.5 7 10 7a11 11 0 0 0 5.8-1.8" /></svg></>,
    'overview-agent-pill': agentPill[0], 'agent-tab-count': String(total), 'projects-count': s.choices.project.length ? `${s.selected.project.length}/${s.choices.project.length}` : '0', 'plugins-count': `已勾选 ${s.selected.plugin.length}/${s.choices.plugin.length}`, 'codex-count': `${s.selected.codex.length}/${s.choices.codex.length}`,
    'codex-detail': s.codexError || host?.agents.codex?.detail || '共享后从 /codex 进入；项目和写入权限在保存连接配置后生效', 'plugins-capability-summary': summary,
    'agy-detail': host?.agyDetail || '', 'overview-agent-detail': host?.agyDetail || (total ? '连接服务后，移动端可查看所选项目与插件面板。' : '暂未勾选项目或插件，可在「Agent」标签页中配置。'),
    'overview-agent-meta': `已勾选 ${s.selected.project.length} 个 Antigravity 项目 · ${s.selected.codex.length} 个 Codex 项目 · ${s.selected.plugin.length} 个插件；` + (online ? `当前可共享 ${panels} 个插件面板` : '面板能力待连接检测'),
    'overview-write-pill': codexAuthorized ? s.sessions ? 'Antigravity / Codex 已授权续聊' : 'Codex 已授权续聊' : s.sessions ? 'Antigravity 可新建和续聊' : '手机仅查看历史',
    'session-write-note': s.sessionError || (s.sessionSaving ? '正在保存…' : s.sessions ? '已开启。Antigravity 扩展就绪后，手机端可新建和续聊。' : '已关闭。手机端仅可查看已共享项目的历史对话。'),
    'toggle-all-projects': s.choices.project.length && s.choices.project.every(c => s.selected.project.includes(c.id)) ? '清空' : '全选',
    'agy-projects': choices('project', '未发现本地 Antigravity 项目'), 'agy-plugins': choices('plugin', '未发现声明 MCP 服务的本地插件'),
    'codex-projects': s.codexError ? '已保存的 Codex 共享选择保持不变，修复后可刷新。' : choices('codex', '未发现 Codex App 项目，请先在 App 中添加项目'),
    'overview-term-pill': names[bridge] || bridge, 'overview-term-meta': sessions.length ? `已发现 ${sessions.length} 个活跃会话分屏` : bridge === 'ready' ? 'iTerm2 暂无打开的会话' : '等待发现终端会话',
    'overview-term-preview': sessions.length ? sessions.slice(0, 3).map(session => <div className="preview-item" key={session.id}><strong>{session.tabTitle || session.title}</strong><span>W{session.window}·T{session.tab}</span></div>) : <span className="preview-empty">{bridge === 'ready' ? '在 iTerm2 新建标签页后会自动同步到此处。' : '连接服务并授权 iTerm2 后，此处展示活跃标签页摘要。'}</span>,
    'session-count': query ? `${filtered.length}/${sessions.length}` : String(sessions.length), 'terminal-filter-summary': sessions.length ? query ? `匹配 ${filtered.length} / ${sessions.length} 个会话` : `共 ${sessions.length} 个本地会话` : bridge === 'ready' ? '暂无活跃会话' : '等待终端同步',
    'session-list': !filtered.length ? <div className="empty-panel"><h3>{query ? '没有匹配的会话' : bridge === 'ready' ? 'iTerm2 暂无打开的会话' : '尚未发现终端会话'}</h3><p>{query ? '请调整筛选关键词或点击清除按钮查看全部会话。' : bridge === 'ready' ? '请在 iTerm2 中新建一个终端标签页，列表会在 2 秒内自动刷新。' : '点击左侧「连接服务」并允许 iTerm2 授权后，将自动列出窗口、标签与分屏。'}</p></div> : [...groups].map(([key, items]) => <section className="tab-group" key={key}><div className="tab-group-header"><h3 className="tab-group-title">{items[0].tabTitle || '未命名标签'}</h3><span className="tab-group-loc">窗口 {items[0].window} / 标签 {items[0].tab}</span></div>{items.map((session, index) => <div className="session-row" key={session.id}><span className="pane-badge">{index + 1}</span><strong>{session.title}</strong><small title={session.cwd || ''}>{session.cwd || '目录未上报'}</small><button type="button" className={'btn-icon btn-ghost copy-path-btn' + (copied === session.id ? ' btn-copied' : '')} aria-label="复制工作目录路径" title={session.cwd ? `复制路径：${session.cwd}` : '无目录可复制'} disabled={!session.cwd} onClick={() => void copy(session.cwd || '', session.id, '已复制会话工作目录')}>{copyIcon}</button></div>)}</section>),
    'toast-region': s.toast ? <div key={s.toastRevision} className={`toast ${s.toastTone}${leaving ? ' leaving' : ''}`}>{s.toast}</div> : null,
  };
  return <DesktopView bindings={bindings} content={content} />;
}
