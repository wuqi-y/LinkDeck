import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { TerminalPage } from './terminal/TerminalPage.tsx';
import { AntigravityPage } from './antigravity/AntigravityPage.tsx';
import { CodexPage } from './codex/CodexPage.tsx';
import { WorkspaceContext } from './state/context.tsx';
import { createWorkspace } from './state/workspace.ts';
import { browserEnvironment } from './state/channel.ts';
import { HomePage } from './devices/HomePage.tsx';
import { RequireDevice } from './devices/access.tsx';

function AgentsLegacyRedirect() {
  const { deviceId, provider, sessionId } = useParams();
  if (provider === 'agy' && deviceId && sessionId) {
    return <Navigate to={`/agy?device=${encodeURIComponent(deviceId)}&session=${encodeURIComponent(sessionId)}`} replace />;
  }
  if (deviceId && sessionId && (!provider || provider === 'codex')) {
    return <Navigate to={`/codex/${encodeURIComponent(deviceId)}/${encodeURIComponent(sessionId)}`} replace />;
  }
  return <Navigate to="/codex" replace />;
}

/** Pages served by this router; other paths (API, files, plugin frames) still load normally. */
export function isWorkspacePath(path: string) {
  return path === '/' || path === '/terminal' || path === '/agy' || /^\/(codex|agents)(\/|$)/.test(path);
}

/**
 * Plain links between workspaces (`<a href="/agy">` in the page markup) switch
 * routes in place instead of reloading, so the relay connection and loaded
 * code are kept. Modified clicks and new-tab links keep the browser default.
 */
function useInPlaceLinks() {
  const navigate = useNavigate();
  const current = useLocation();
  const here = useRef(current);
  here.current = current;
  useEffect(() => {
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.('a[href]');
      const target = link?.getAttribute('target');
      if (!link || (target && target !== '_self') || link.hasAttribute('download')) return;
      const base = new URL(window.location.href);
      const url = new URL(link.getAttribute('href')!, base);
      if (url.origin !== base.origin || !isWorkspacePath(url.pathname)) return;
      event.preventDefault();
      const to = url.pathname + url.search + url.hash, { pathname, search, hash } = here.current;
      if (to !== pathname + search + hash) navigate(to);
    };
    document.addEventListener('click', click);
    return () => document.removeEventListener('click', click);
  }, [navigate]);
}

export function WorkspaceRoutes() {
  useInPlaceLinks();
  const [workspace] = useState(() => createWorkspace(browserEnvironment));
  const path = useLocation().pathname;
  const isCodex = path === '/codex' || path.startsWith('/codex/') || path === '/agents' || path.startsWith('/agents/');
  useLayoutEffect(() => {
    const files = path === '/agy' ? ['/agy.css', '/file-viewer.css'] : isCodex ? ['/codex.css', '/file-viewer.css'] : ['/console.css', '/style.css'];
    const root = document.documentElement;
    let active = true, waiting = files.length;
    // Hide the page until its stylesheets apply, so a load or a page switch never paints unstyled markup.
    const reveal = () => { if (active) delete root.dataset.styling; };
    const settled = () => { if (--waiting <= 0) reveal(); };
    root.dataset.styling = 'pending';
    const links = files.map(href => {
      const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = href;
      link.addEventListener('load', settled, { once: true });
      link.addEventListener('error', settled, { once: true });
      document.head.append(link); return link;
    });
    // A stylesheet that never reports back must not leave the page blank.
    const fallback = setTimeout(reveal, 3000);
    document.title = path === '/agy' ? 'LinkDeck · Antigravity' : isCodex ? 'LinkDeck · Codex' : path === '/' ? 'LinkDeck · 我的客户端' : 'LinkDeck · 远程终端';
    return () => { active = false; clearTimeout(fallback); delete root.dataset.styling; links.forEach(link => link.remove()); };
  }, [isCodex ? 'codex' : path]);
  // `/` lists the saved devices. The workspaces show the one picked there and
  // send a fresh page load back to the list.
  return <Routes><Route path="/" element={<HomePage />} />
    <Route path="/terminal" element={<RequireDevice><TerminalPage /></RequireDevice>} />
    <Route path="/agy" element={<RequireDevice><AntigravityPage /></RequireDevice>} />
    <Route path="/codex/*" element={<RequireDevice><WorkspaceContext.Provider value={workspace}><CodexPage /></WorkspaceContext.Provider></RequireDevice>} />
    <Route path="/agents" element={<Navigate to="/codex" replace />} />
    <Route path="/agents/:deviceId/:provider/:sessionId" element={<AgentsLegacyRedirect />} />
    <Route path="/agents/*" element={<Navigate to="/codex" replace />} />
    <Route path="*" element={<p>页面不存在。<a href="/">返回设备列表</a></p>} /></Routes>;
}
