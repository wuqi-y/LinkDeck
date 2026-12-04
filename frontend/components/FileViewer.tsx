import { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../state/context.tsx';
import { fileViewer } from '../renderers/agy-file-viewer.ts';
interface Viewer { open(reference: { path: string }): Promise<void>; dispose(): void }
export function FileViewer() {
  const workspace = useWorkspace(), dialog = useRef<HTMLDialogElement>(null), viewer = useRef<Viewer | null>(null);
  const [path, setPath] = useState(''), [error, setError] = useState(''), [ready, setReady] = useState(false);
  useEffect(() => {
    if (!dialog.current) return;
    viewer.current = fileViewer(dialog.current, workspace.call, setError);
    setReady(true);
    return () => { viewer.current?.dispose(); viewer.current = null; };
  }, [workspace]);
  return <section className="file-access"><form onSubmit={event => { event.preventDefault(); if (path.trim()) void viewer.current?.open({ path: path.trim() }); }}>
    <label htmlFor="local-file">查看共享项目文件</label><div><input id="local-file" value={path} onChange={event => setPath(event.target.value)} placeholder="相对路径或完整路径，例如 src/main.ts" /><button disabled={!ready || !path.trim()}>查看</button></div>
  </form>{error && <p role="status">{error}</p>}
    <dialog ref={dialog} className="file-viewer" aria-label="本地文件">
      <div className="file-viewer-header"><div><strong>本地文件</strong><p className="file-path" /></div><button className="file-close" type="button" aria-label="关闭文件查看">关闭</button></div>
      <div className="file-viewer-toolbar"><div className="file-viewer-tabs" aria-label="查看方式"><button className="file-view-preview" type="button" aria-pressed="false" hidden>预览</button><button className="file-view-source" type="button" aria-pressed="true">源码</button><button className="file-view-diff" type="button" aria-pressed="false">Diff</button></div><button className="file-copy" type="button" disabled>复制代码</button></div>
      <div className="file-viewer-status"><p className="file-notice" role="status" /><button className="file-retry" type="button" hidden>重试</button></div><div className="file-content" tabIndex={0} aria-label="本地文件内容" />
    </dialog>
  </section>;
}
