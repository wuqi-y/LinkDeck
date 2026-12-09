import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, Route, Routes, useLocation, useNavigate } from 'react-router';
import { useWorkspace, useWorkspaceState } from '../state/context.tsx';
import { useChannel } from '../ui/lifecycle.ts';
import { suppressThemeTransitions, useIsMobile } from '../ui/viewport.ts';
import { usePresence } from '../ui/presence.ts';
import { useLeftEdgeSwipe, useSwipeDismiss } from '../ui/gesture.ts';
import { Icon } from '../components/Icon.tsx';
import { Popover } from '../components/Popover.tsx';
import { LoadingStatus } from '../components/LoadingStatus.tsx';
import { CodexSidebar, CodexWelcome } from './CodexSidebar.tsx';
import { CodexConversation } from './CodexConversation.tsx';
import { SidebarResizer, readSidebarWidth } from './SidebarResizer.tsx';
import { DeviceSwitcher } from '../devices/DeviceSwitcher.tsx';
import { useDeviceAccess } from '../devices/access.tsx';

export function CodexPage() {
  const workspace = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  const authenticated = useWorkspaceState(s => s.authenticated);
  const connection = useWorkspaceState(s => s.connection);
  const connectionError = useWorkspaceState(s => s.error);
  const mobile = useIsMobile(760);
  const [collapsed, setCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const [drawer, setDrawer] = useState(false);
  const [searchRequest, setSearchRequest] = useState(0);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebar = mobile ? drawer : !collapsed;
  const drawerPresence = usePresence(mobile && drawer, 220);
  const toggleSidebar = () => (mobile ? setDrawer(v => !v) : setCollapsed(v => !v));

  useLeftEdgeSwipe({ enabled: Boolean(authenticated && mobile && !drawer), onSwipe: () => setDrawer(true) });
  useSwipeDismiss({ target: sidebarRef, enabled: Boolean(authenticated && mobile && drawer), direction: 'left', onDismiss: () => setDrawer(false) });

  useEffect(() => {
    setDrawer(false);
  }, [location.pathname, mobile]);

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCollapsed(false);
        setDrawer(true);
        setSearchRequest(v => v + 1);
      } else if (event.key === '\\') {
        event.preventDefault();
        toggleSidebar();
      }
    };
    document.addEventListener('keydown', keyboard);
    return () => document.removeEventListener('keydown', keyboard);
  }, [mobile]);

  useEffect(() => {
    if (!mobile || !drawer) return;
    const panel = document.getElementById('codex-directory');
    const previous = document.activeElement as HTMLElement | null;
    (panel?.querySelector<HTMLInputElement>('input') || panel?.querySelector<HTMLElement>('button, a'))?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !panel?.querySelector('.popover-trigger[aria-expanded=true]')) {
        event.preventDefault();
        setDrawer(false);
      }
      if (event.key !== 'Tab') return;
      const elements = [...(panel?.querySelectorAll<HTMLElement>('a, button, input') || [])].filter(
        el => !el.hasAttribute('disabled') && el.getClientRects().length,
      );
      const first = elements[0];
      const last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      if (previous?.isConnected) previous.focus();
    };
  }, [mobile, drawer]);

  const [error, setError] = useState('');
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('remote-ssh-theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useChannel(workspace.channel);
  useDeviceAccess(workspace.channel);

  const themeMounted = useRef(false);
  useEffect(() => {
    if (themeMounted.current) suppressThemeTransitions();
    themeMounted.current = true;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#ffffff' : '#282a36');
    try {
      localStorage.setItem('remote-ssh-theme', theme);
    } catch {
      setError('主题已切换，浏览器无法保存偏好');
    }
  }, [theme]);

  const mobileWorkspaceNav = mobile ? (
    <nav className="cx-mobile-nav" aria-label="切换工作区">
      <a href="/terminal" className="cx-mobile-nav-tab">
        <Icon name="terminal" size={14} />
        <span>终端</span>
      </a>
      <a href="/agy" className="cx-mobile-nav-tab">
        <Icon name="antigravity" size={14} />
        <span>Antigravity</span>
      </a>
      <span className="cx-mobile-nav-tab active" aria-current="page">
        <Icon name="codex" size={14} />
        <span>Codex</span>
      </span>
    </nav>
  ) : undefined;

  const settings = (
    <Popover label="工作台设置" trigger={<Icon name="settings" size={20} />} className="cx-settings-menu">
      <p className="menu-label">LinkDeck · Codex</p>
      <button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={15} />
        <span>切换到{theme === 'dark' ? '浅色' : '深色'}</span>
      </button>
      <button type="button" onClick={() => navigate('/')}>
        <Icon name="logout" size={15} />
        <span>返回设备列表</span>
      </button>
    </Popover>
  );
  // Switching devices leaves the previous device's conversation.
  const switcher = <DeviceSwitcher channel={workspace.channel} className="align-left" onSwitch={() => { workspace.select(null); navigate('/codex', { replace: true }); }} />;

  return (
    <div
      className={`cx-shell ${sidebar ? 'sidebar-open' : 'sidebar-collapsed'}`}
      style={!mobile && sidebarWidth !== null ? ({ '--cx-sidebar-w': `${sidebarWidth}px` } as CSSProperties) : undefined}
    >
      <nav className="cx-rail" aria-label="工作区导航" inert={mobile && drawer}>
        {authenticated && (
          <button
            ref={sidebarToggle}
            type="button"
            className="icon-button cx-rail-toggle"
            aria-label="切换项目栏"
            title="切换项目栏（⌘ / Ctrl + \\）"
            aria-controls="codex-directory"
            aria-expanded={sidebar}
            onClick={toggleSidebar}
          >
            <Icon name="sidebar" size={19} />
          </button>
        )}
        <Link className="cx-rail-link active" to="/codex" aria-label="Codex" title="Codex" aria-current="page">
          <Icon name="codex" size={21} />
        </Link>
        <a className="cx-rail-link" href="/terminal" aria-label="终端" title="终端">
          <Icon name="terminal" size={21} />
        </a>
        <a className="cx-rail-link" href="/agy" aria-label="Antigravity" title="Antigravity">
          <Icon name="antigravity" size={21} />
        </a>
        <div className="cx-rail-bottom">
          <span
            className={`cx-conn-dot ${connection}`}
            role="status"
            aria-label={connection === 'online' ? '已连接' : connection === 'connecting' ? '连接中' : '未连接'}
            title={connection === 'online' ? '已连接' : connection === 'connecting' ? '连接中' : '未连接'}
          />
          {settings}
        </div>
      </nav>

      {authenticated && (
        <CodexSidebar
          mobile={mobile}
          sidebarRef={sidebarRef}
          device={switcher}
          workspaceNav={mobileWorkspaceNav}
          footer={mobile ? settings : undefined}
          visible={mobile ? drawerPresence.mounted : sidebar}
          presenceState={mobile ? drawerPresence.state : undefined}
          inert={mobile && !drawer}
          searchRequest={searchRequest}
          onClose={() => setDrawer(false)}
          onNavigate={() => setDrawer(false)}
        />
      )}

      {authenticated && !mobile && (
        <SidebarResizer width={sidebarWidth} collapsed={collapsed} onResize={setSidebarWidth} onCollapse={setCollapsed} />
      )}

      {mobile && drawerPresence.mounted && (
        <button
          type="button"
          className="cx-sidebar-backdrop"
          data-state={drawerPresence.state}
          aria-label="关闭项目栏"
          tabIndex={-1}
          onClick={() => setDrawer(false)}
        />
      )}

      <main className="cx-main" inert={mobile && drawer}>
        {authenticated && mobile && (
          <button
            ref={sidebarToggle}
            type="button"
            className="icon-button cx-mobile-sidebar-toggle"
            aria-label="切换项目栏"
            aria-controls="codex-directory"
            aria-expanded={sidebar}
            onClick={toggleSidebar}
          >
            <Icon name="sidebar" size={19} />
          </button>
        )}
        {(error || connectionError) && (
          <p className="cx-page-error" role="alert">
            {error || connectionError}
          </p>
        )}
        {authenticated !== true ? (
          authenticated === null && !connectionError
            ? <div className="cx-loading"><LoadingStatus variant="stage"
                message={connection === 'online' ? '正在验证客户端连接…' : '正在连接中转服务…'} /></div>
            : <p className="cx-loading">暂时无法连接客户端。<Link to="/">返回客户端列表</Link></p>
        ) : (
          <Routes>
            <Route index element={<CodexWelcome />} />
            <Route path=":deviceId/:sessionId" element={<CodexConversation />} />
            <Route
              path="*"
              element={
                <p className="cx-empty">
                  页面不存在。<Link to="/codex">返回 Codex 工作台</Link>
                </p>
              }
            />
          </Routes>
        )}
      </main>
    </div>
  );
}
