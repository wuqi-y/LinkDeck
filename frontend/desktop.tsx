import './root.css';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router';
import { DesktopPage } from './desktop/DesktopPage.tsx';
import '../web/console.css';
import '../client/ui/style.css';
import { errorMessage } from '../shared/errors.ts';
function DesktopApplication() {
  const [error, setError] = useState('');
  useEffect(() => {
    // A local mount proves the new application can render; plugin and Server
    // connectivity must not cause a healthy offline installation to roll back.
    void window.remoteClient.ready().then(result => { if (!result.ok) setError(result.error); }).catch(error => setError(errorMessage(error)));
  }, []);
  return <>{error && <p className="error" role="alert">{error}</p>}<DesktopPage /></>;
}
const root = document.getElementById('root');
if (!root) throw new Error('桌面页面挂载节点缺失');
createRoot(root).render(<StrictMode><HashRouter><DesktopApplication /></HashRouter></StrictMode>);
