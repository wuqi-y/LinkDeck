import './root.css';
import './devices/devices.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { WorkspaceRoutes } from './Routes.tsx';
const root = document.getElementById('root');
if (!root) throw new Error('页面挂载节点缺失');
createRoot(root).render(<StrictMode><BrowserRouter><WorkspaceRoutes /></BrowserRouter></StrictMode>);
