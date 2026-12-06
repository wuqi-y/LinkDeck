import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router';
import { useWorkspace, useWorkspaceState } from '../state/context.tsx';
import { errorMessage } from '../../shared/agents.ts';
import { useChannel } from '../ui/lifecycle.ts';
import { useMedia } from '../ui/preferences.ts';
import { Icon } from '../components/Icon.tsx';
import { Popover } from '../components/Popover.tsx';
import { CodexSidebar, CodexWelcome } from './CodexSidebar.tsx';
import { CodexConversation } from './CodexConversation.tsx';
import { SidebarResizer, readSidebarWidth } from './SidebarResizer.tsx';

export function CodexPage() {
  const workspace = useWorkspace();
  const location = useLocation();
  const authenticated = useWorkspaceState(s => s.authenticated);
  const connection = useWorkspaceState(s => s.connection);
  const connectionError = useWorkspaceState(s => s.error);
  const mobile = useMedia('(max-width: 760px)');
  const [collapsed, setCollapsed] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const [drawer, setDrawer] = useState(false);
  const [searchRequest, setSearchRequest] = useState(0);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const sidebar = mobile ? drawer : !collapsed;
  const toggleSidebar = () => (mobile ? setDrawer(v => !v) : setCollapsed(v => !v));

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

  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('remote-ssh-theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useChannel(workspace.channel);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('remote-ssh-theme', theme);
    } catch {
      setError('主题已切换，浏览器无法保存偏好');
    }
  }, [theme]);

  const login = async (event: React.FormEvent) => {
    event.preventDefault();
    setWorking(true);
    setError('');
    try {
      await workspace.login(token);
      setToken('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setWorking(false);
    }
  };

  const settings = (
    <Popover label="工作台设置" trigger={<Icon name="settings" size={20} />} className="cx-settings-menu">
      <p className="menu-label">LinkDeck · Codex</p>
      <button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
        <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={15} />
        <span>切换到{theme === 'dark' ? '浅色' : '深色'}</span>
      </button>
      {authenticated && (
        <button type="button" onClick={() => void workspace.logout().catch(err => setError(errorMessage(err)))}>
          <Icon name="logout" size={15} />
          <span>退出登录</span>
        </button>
      )}
    </Popover>
  );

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
        <a className="cx-rail-link" href="/" aria-label="终端" title="终端">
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
          footer={mobile ? settings : undefined}
          visible={sidebar}
          searchRequest={searchRequest}
          onClose={() => setDrawer(false)}
          onNavigate={() => setDrawer(false)}
        />
      )}

      {authenticated && !mobile && (
        <SidebarResizer width={sidebarWidth} collapsed={collapsed} onResize={setSidebarWidth} onCollapse={setCollapsed} />
      )}

      {mobile && drawer && (
        <button type="button" className="cx-sidebar-backdrop" aria-label="关闭项目栏" tabIndex={-1} onClick={() => setDrawer(false)} />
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
        {authenticated === null ? (
          <p className="cx-loading">正在检查登录状态…</p>
        ) : !authenticated ? (
          <form className="cx-login-panel" onSubmit={login}>
            <h1>连接 Codex 工作台</h1>
            <p>使用中转服务的 Web 访问密钥登录。</p>
            <label htmlFor="web-token">Web 访问密钥</label>
            <input
              id="web-token"
              type="password"
              autoComplete="current-password"
              required
              value={token}
              onChange={e => setToken(e.target.value)}
            />
            <button type="submit" className="cx-primary-btn" disabled={working}>
              {working ? '正在登录…' : '登录'}
            </button>
          </form>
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
