// 远程浏览器为实验性功能，因交互体验不佳，暂不开放入口。
import { useEffect, useRef, useState } from 'react';
import type { ChromeDiscovery } from '../../shared/browser.ts';
import { disconnectedBrowser } from '../../shared/browser.ts';
import type { ClientState, DesktopApi, Result } from '../../shared/desktop.ts';
import { errorMessage } from '../../shared/errors.ts';

function unwrap<T>(result: Result<T>) { if (!result.ok) throw new Error(result.error); return result.value; }
export function BrowserPanel({ api, host }: { api: DesktopApi; host: ClientState | null }) {
  const chrome = host?.chrome ?? disconnectedBrowser();
  const [discovery, setDiscovery] = useState<ChromeDiscovery | null>(null), [error, setError] = useState('');
  const [busy, setBusy] = useState(''), revision = useRef(0);
  const connecting = chrome.status === 'connecting' || busy === 'connect';
  const failure = error || (chrome.status === 'error' && !connecting ? chrome.detail : '');
  useEffect(() => {
    const current = revision.current;
    // Initial discovery must not overwrite a newer connect/cancel result.
    void api.chromeDiscovery().then(result => { if (current === revision.current) setDiscovery(unwrap(result)); }).catch(error => { if (current === revision.current) setError(errorMessage(error)); });
    return () => { revision.current++; };
  }, [api]);
  const run = async (kind: 'connect' | 'setup' | 'disconnect' | 'refresh') => {
    const current = ++revision.current; setBusy(kind); setError('');
    try {
      if (kind === 'connect') unwrap(await api.connectChrome());
      else if (kind === 'disconnect') unwrap(await api.disconnectChrome());
      else if (kind === 'setup') unwrap(await api.openChromeSetup());
      else { const found = unwrap(await api.chromeDiscovery()); if (current === revision.current) setDiscovery(found); }
    } catch (error) { if (current === revision.current) setError(errorMessage(error)); }
    finally { if (current === revision.current) setBusy(''); }
  };
  return <>
    <section className="panel-card">
      <div className="panel-card-head"><div><h2>本机 Chrome</h2><p className="panel-card-note">接入你正在使用的浏览器，让远程网页沿用本机账号和网络访问网站。</p></div></div>
      <p role="status" aria-live="polite">{chrome.status === 'ready' ? `已连接 · ${chrome.tabs.length} 个标签页` : connecting ? '正在开启 Chrome 接入…' : chrome.status === 'error' ? '连接未完成' : '尚未开启'}</p>
      <p className="panel-card-note">{connecting && chrome.status !== 'connecting' ? '正在检测本机 Chrome…' : chrome.status === 'disconnected' ? '一键检测并连接 Chrome；需要设置时会自动打开，完成后自动继续。' : chrome.status !== 'error' ? chrome.detail : ''}</p>
      <div className="actions">
        {chrome.status === 'ready' || connecting
          ? <button type="button" className="btn-danger-subtle" disabled={busy === 'disconnect'} onClick={() => void run('disconnect')}>{connecting ? '取消连接' : '断开 Chrome 并停止远程访问'}</button>
          : <button type="button" className="primary" disabled={Boolean(busy)} onClick={() => void run('connect')}>一键开启</button>}
        <button type="button" disabled={Boolean(busy)} onClick={() => void run('setup')}>打开 Chrome 授权设置</button>
        <button type="button" disabled={Boolean(busy) || connecting} onClick={() => void run('refresh')}>重新检测</button>
      </div>
      {discovery && !connecting && chrome.status === 'disconnected' && <p className="panel-card-note">{discovery.detail}</p>}
      {failure && <p className="error" role="alert">{failure}</p>}
      {host?.relay !== 'online' && <p className="panel-card-note">还需在「连接设置」中连接中转服务，远程 Web 才能使用浏览器。</p>}
    </section>
    <section className="panel-card"><h2>首次接入</h2><ol>
      <li>使用 Chrome 144 或更新版本，点击「一键开启」。若自动打开设置页，开启「远程调试」即可。</li>
      <li>在 Chrome 弹出的授权窗口中点击「允许」，连接会自动完成，无需返回客户端再次点击。</li>
    </ol><p className="panel-card-note">检测和连接可自动完成；Chrome 要求的授权确认仍需你亲自点击，无法在后台代为允许。</p>
    <p className="panel-card-note">无需安装扩展。接入当前 Chrome 配置中的标签页；浏览器内部页面仅列出，暂不支持操作。连接期间可切换面板，开启流程会在后台继续。Chrome 或客户端重启后，再次点击「一键开启」连接。</p>
    <p className="panel-card-note">远程操作会直接影响本机标签页。断开 Chrome 会立即撤销远程访问，不会关闭 Chrome 或标签页。</p></section>
    {chrome.tabs.length > 0 && <section className="panel-card"><h2>已发现的标签页</h2>{chrome.tabs.map(tab => <div className="session-row" key={tab.id}><strong>{tab.title || '空白页'}</strong><small title={tab.url}>{tab.url}</small><span>{tab.supported ? '可远程操作' : '暂不支持'}</span></div>)}</section>}
  </>;
}
