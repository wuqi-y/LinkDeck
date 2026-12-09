import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { WorkspaceRoutes } from './Routes.tsx';
import { setWorkspaceStartup } from './startup.ts';

const root = document.getElementById('root');
if (!root) throw new Error('页面挂载节点缺失');
if (getComputedStyle(document.documentElement).getPropertyValue('--workspace-css-ready').trim() === '1') {
  createRoot(root).render(<StrictMode><BrowserRouter><WorkspaceRoutes /></BrowserRouter></StrictMode>);
} else {
  setWorkspaceStartup('failed');
}
