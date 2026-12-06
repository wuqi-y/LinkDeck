import { useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { useWorkspace, useWorkspaceState } from './state/context.tsx';
import { Directory, Welcome } from './components/Directory.tsx';
import { Conversation } from './components/Conversation.tsx';
import { Icon } from './components/Icon.tsx';
import { Popover } from './components/Popover.tsx';
import { useChannel } from './ui/lifecycle.ts';
import { useMedia } from './ui/preferences.ts';

export function App() {
  const workspace = useWorkspace(), location = useLocation();
  const authenticated = useWorkspaceState(s => s.authenticated);
  const connection = useWorkspaceState(s => s.connection), connectionError = useWorkspaceState(s => s.error);
  const mobile = useMedia('(max-width: 760px)');
  const [collapsed, setCollapsed] = useState(false), [drawer, setDrawer] = useState(false), [searchRequest, setSearchRequest] = useState(0);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const sidebar = mobile ? drawer : !collapsed;
  const toggleSidebar = () => mobile ? setDrawer(value => !value) : setCollapsed(value => !value);
  useEffect(() => { setDrawer(false); }, [location.pathname, mobile]);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault(); setCollapsed(false); setDrawer(true); setSearchRequest(value => value + 1);
      } else if (event.key === '\\') { event.preventDefault(); toggleSidebar(); }
    };
    document.addEventListener('keydown', keyboard);
    return () => document.removeEventListener('keydown', keyboard);
  }, [mobile]);
  useEffect(() => {
    if (!mobile || !drawer) return;
    const panel = document.getElementById('project-directory');
    const previous = document.activeElement as HTMLElement | null;
    (panel?.querySelector<HTMLInputElement>('input') || panel?.querySelector<HTMLElement>('button, a'))?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !panel?.querySelector('.popover-trigger[aria-expanded=true]')) { event.preventDefault(); setDrawer(false); }
      if (event.key !== 'Tab') return;
      const elements = [...panel?.querySelectorAll<HTMLElement>('a, button, input') || []]
        .filter(element => !element.hasAttribute('disabled') && element.getClientRects().length);
      const first = elements[0], last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); if (previous?.isConnected) previous.focus(); };
  }, [mobile, drawer]);
  const [error, setError] = useState('');
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('remote-ssh-theme') === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
  });
  useChannel(workspace.channel);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('remote-ssh-theme', theme); } catch { setError('主题已切换，浏览器无法保存偏好'); }
  }, [theme]);
  const settings = <Popover label="工作台设置" trigger={<Icon name="settings" size={24} />} className="settings-menu">
          <p className="menu-label">LinkDeck</p>
          <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><Icon name={theme === 'dark' ? 'sun' : 'moon'} />切换到{theme === 'dark' ? '浅色' : '深色'}</button>
          <a href="/"><Icon name="logout" />返回设备列表</a>
        </Popover>;
  return <div className={`workspace-shell ${sidebar ? 'sidebar-open' : 'sidebar-collapsed'}`}>
    <nav className="workspace-rail" aria-label="工作台" inert={mobile && drawer}>
      {authenticated && <button ref={sidebarToggle} className="icon-button rail-toggle" aria-label="切换项目栏" title="切换项目栏（⌘ / Ctrl + \\）" aria-controls="project-directory" aria-expanded={sidebar} onClick={toggleSidebar}><Icon name="sidebar" /></button>}
      <Link className="rail-link active" to="/agents" aria-label="Agent 工作台" title="Agent 工作台"><Icon name="home" size={24} /></Link>
      <a className="rail-link" href="/terminal" aria-label="终端" title="终端"><Icon name="terminal" size={24} /></a>
      <a className="rail-link" href="/agy" aria-label="Antigravity" title="Antigravity"><Icon name="antigravity" size={24} /></a>
      <div className="rail-bottom">
        <span className={`connection-indicator ${connection}`} role="status" aria-label={connection === 'online' ? '已连接' : connection === 'connecting' ? '连接中' : '未连接'} title={connection === 'online' ? '已连接' : connection === 'connecting' ? '连接中' : '未连接'} />
        {settings}
      </div>
    </nav>
    {authenticated && <Directory footer={mobile ? settings : undefined} visible={sidebar} searchRequest={searchRequest} onClose={() => setDrawer(false)} onNavigate={() => setDrawer(false)} />}
    {mobile && drawer && <button className="sidebar-backdrop" aria-label="关闭项目栏" tabIndex={-1} onClick={() => setDrawer(false)} />}
    <main className="workspace-main" inert={mobile && drawer}>
      {authenticated && mobile && <button ref={sidebarToggle} className="icon-button mobile-sidebar-toggle" aria-label="切换项目栏" aria-controls="project-directory" aria-expanded={sidebar} onClick={toggleSidebar}><Icon name="sidebar" /></button>}
      {(error || connectionError) && <p className="error page-error" role="alert">{error || connectionError}</p>}
      {authenticated === null ? <p className="loading">正在验证设备密码…</p> : !authenticated
        ? <section className="login-panel"><h1>请先选择客户端</h1><p>在设备列表中添加或选择一台客户端后再进入工作台。</p><a className="primary" href="/">打开设备列表</a></section>
        : <Routes><Route index element={<Welcome />} /><Route path=":deviceId/:provider/:sessionId" element={<Conversation />} /><Route path="*" element={<p>页面不存在。<Link to="/agents">返回工作台</Link></p>} /></Routes>}
    </main>
  </div>;
}
