import { useLayoutEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import { TerminalPage } from './terminal/TerminalPage.tsx';
import { AntigravityPage } from './antigravity/AntigravityPage.tsx';
import { CodexPage } from './codex/CodexPage.tsx';
import { WorkspaceContext } from './state/context.tsx';
import { createWorkspace } from './state/workspace.ts';
import { browserEnvironment } from './state/channel.ts';

function AgentsLegacyRedirect() {
  const { deviceId, provider, sessionId } = useParams();
  if (provider === 'agy' && deviceId && sessionId) {
    window.location.replace(`/agy?device=${encodeURIComponent(deviceId)}&session=${encodeURIComponent(sessionId)}`);
    return null;
  }
  if (deviceId && sessionId && (!provider || provider === 'codex')) {
    return <Navigate to={`/codex/${encodeURIComponent(deviceId)}/${encodeURIComponent(sessionId)}`} replace />;
  }
  return <Navigate to="/codex" replace />;
}

export function WorkspaceRoutes() {
  const [workspace] = useState(() => createWorkspace(browserEnvironment));
  const path = useLocation().pathname;
  const isCodex = path === '/codex' || path.startsWith('/codex/') || path === '/agents' || path.startsWith('/agents/');
  useLayoutEffect(() => {
    const files = path === '/agy' ? ['/agy.css', '/file-viewer.css'] : isCodex ? ['/codex.css', '/file-viewer.css'] : ['/console.css', '/style.css'];
    const links = files.map(href => { const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = href; document.head.append(link); return link; });
    document.title = path === '/agy' ? 'LinkDeck · Antigravity' : isCodex ? 'LinkDeck · Codex' : 'LinkDeck · 远程终端';
    return () => { links.forEach(link => link.remove()); };
  }, [isCodex ? 'codex' : path]);
  return <Routes><Route path="/" element={<TerminalPage />} /><Route path="/agy" element={<AntigravityPage />} />
    <Route path="/codex/*" element={<WorkspaceContext.Provider value={workspace}><CodexPage /></WorkspaceContext.Provider>} />
    <Route path="/agents" element={<Navigate to="/codex" replace />} />
    <Route path="/agents/:deviceId/:provider/:sessionId" element={<AgentsLegacyRedirect />} />
    <Route path="/agents/*" element={<Navigate to="/codex" replace />} />
    <Route path="*" element={<p>页面不存在。<a href="/">返回终端</a></p>} /></Routes>;
}
