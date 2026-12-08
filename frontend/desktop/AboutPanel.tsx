import { useEffect, useState } from 'react';
import type { DesktopApi, Result } from '../../shared/desktop.ts';
import type { AboutInfo, ReleaseEntry, UpdateState } from '../../shared/updates.ts';
import { errorMessage } from '../../shared/errors.ts';

const updateCopy: Record<UpdateState['status'], { title: string; description: string }> = {
  disabled: { title: '自动更新不可用', description: '请使用正式安装版检查更新。' },
  idle: { title: '尚未检查更新', description: '检查是否有适用于当前设备的新版本。' },
  checking: { title: '正在检查更新…', description: '正在获取最新版本信息，请稍候。' },
  current: { title: '已是最新版本', description: '当前版本无需更新，可继续使用。' },
  unavailable: { title: '暂无适用于当前系统的更新', description: '有适用的新版本发布后，可在这里获取。' },
  available: { title: '发现新版本', description: '新版本已发布，可下载并安装。' },
  downloading: { title: '正在下载更新…', description: '下载完成后会校验安装包。' },
  verifying: { title: '正在校验更新…', description: '正在确认安装包完整性，请稍候。' },
  ready: { title: '更新已准备好', description: '重启 LinkDeck 即可完成更新。' },
  installing: { title: '正在安装更新…', description: '请等待安装完成。' },
  error: { title: '更新遇到问题', description: '请查看错误详情后重试。' },
};
function unwrap<T>(result: Result<T>) { if (!result.ok) throw new Error(result.error); return result.value; }
const date = (value: string | number) => new Date(value).toLocaleString('zh-CN');
export function AboutPanel({ api }: { api: DesktopApi }) {
  const [info, setInfo] = useState<AboutInfo | null>(null), [state, setState] = useState<UpdateState | null>(null);
  const [history, setHistory] = useState<ReleaseEntry[]>([]), [error, setError] = useState(''), [historyError, setHistoryError] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(true), [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true, revision = 0;
    const stop = api.onUpdateState(value => { revision++; if (active) setState(value); });
    void Promise.all([api.about(), api.updateState()]).then(([about, update]) => {
      if (!active) return; setInfo(unwrap(about)); if (!revision) setState(unwrap(update));
    }).catch(error => { if (active) setError(errorMessage(error)); });
    void api.releaseHistory().then(result => { if (active) setHistory(unwrap(result)); })
      .catch(error => { if (active) setHistoryError(errorMessage(error)); }).finally(() => { if (active) setLoadingHistory(false); });
    return () => { active = false; stop(); };
  }, [api]);
  const run = async (action: () => Promise<Result<unknown>>) => {
    setError(''); try { unwrap(await action()); } catch (error) { setError(errorMessage(error)); }
  };
  const refreshHistory = async () => {
    setLoadingHistory(true); setHistoryError('');
    try { setHistory(unwrap(await api.releaseHistory())); } catch (error) { setHistoryError(errorMessage(error)); }
    finally { setLoadingHistory(false); }
  };
  const busy = !state || ['checking', 'downloading', 'verifying', 'installing'].includes(state.status);
  const progress = state && ['downloading', 'verifying'].includes(state.status) ? state.progress : null;
  const copy = state ? updateCopy[state.status] : null;
  // Disabled updates carry an explanation, not a failed operation.
  const updateError = error || (state?.status === 'error' ? state.error : null);
  const statusIcon = state?.status === 'error' ? 'M12 8v5m0 3h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z'
    : state && ['current', 'ready'].includes(state.status) ? 'm5 12 4 4L19 6'
    : busy ? 'M20 7v5h-5M4 17v-5h5M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17'
    : 'M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5';
  return <div className="about-page">
    <section className="panel-card about-identity" aria-labelledby="about-app-title">
      <div className="about-identity-head">
        <div className="about-brand"><span className="brand-mark" aria-hidden="true" /><div><h3 id="about-app-title">LinkDeck</h3><p>连接本机终端与 AI Agent</p></div></div>
        <button type="button" className="btn-ghost mini-btn about-github" onClick={() => void run(api.openGithub)} title={info?.githubUrl}>
          <span>GitHub · wuqi-y/LinkDeck</span><svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3h7v7m0-7L10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5" /></svg>
        </button>
      </div>
      <dl className="about-details"><div><dt>当前版本</dt><dd>{info ? `${info.version}${info.packaged ? '' : ' · 开发版'}` : '读取中…'}</dd></div>
        <div><dt>运行环境</dt><dd>{info ? `${info.platform === 'darwin' ? 'macOS' : info.platform === 'win32' ? 'Windows' : info.platform} · ${info.arch}` : '读取中…'}</dd></div></dl>
    </section>
    <section className="panel-card about-updates" aria-labelledby="about-update-title">
      <div className="panel-card-head"><div className="panel-card-title"><h3 id="about-update-title">软件更新</h3></div></div>
      <div className="about-update-summary">
        <div className="about-update-status" data-status={state?.status} role="status" aria-atomic="true">
          <span className="about-status-icon" aria-hidden="true"><svg className="icon" viewBox="0 0 24 24"><path d={statusIcon} /></svg></span>
          <div className="about-status-copy"><div className="about-status-title"><strong>{copy?.title ?? '正在读取更新状态…'}</strong>{state?.available && <span className="count-chip">{state.available.version}</span>}</div>
            <p>{state?.status === 'disabled' ? state.error || copy?.description : copy?.description}</p>
            {state?.lastCheckedAt != null && <p className="about-last-checked">上次检查：{date(state.lastCheckedAt)}</p>}
          </div>
        </div>
        <div className="about-actions"><button type="button" disabled={busy || state?.status === 'disabled' || state?.status === 'ready'} onClick={() => void run(api.checkUpdate)}>{state?.status === 'checking' ? '检查中…' : '检查更新'}</button>
          {state?.available && ['available', 'error'].includes(state.status) && <button type="button" className="primary" onClick={() => void run(api.downloadUpdate)}>{state.status === 'error' ? '重试下载' : '下载更新'}</button>}
          {state?.status === 'ready' && <button type="button" className="primary" onClick={() => void run(api.installUpdate)}>重启并安装</button>}</div>
      </div>
      {progress && <div className="about-progress"><progress max={progress.total} value={progress.transferred} aria-label="更新下载进度" /><span>{(progress.transferred / 1048576).toFixed(1)} / {(progress.total / 1048576).toFixed(1)} MB</span></div>}
      {updateError && <p className="error" role="alert">{updateError}</p>}
      {state?.previousInstallError && <p className="error" role="alert">{state.previousInstallError}</p>}
      <div className="session-permission about-auto"><div className="permission-copy"><label htmlFor="about-auto-check">自动检查更新</label><small>启动时检查，运行期间每 6 小时检查一次</small></div>
        <input id="about-auto-check" type="checkbox" role="switch" checked={state?.autoCheck ?? false} disabled={!state || saving || !info?.packaged || state.status === 'disabled'}
          onChange={event => { const enabled = event.target.checked; setSaving(true); void run(() => api.setAutoCheckUpdate(enabled)).finally(() => setSaving(false)); }} /></div>
    </section>
    <section className="panel-card about-history" aria-labelledby="about-history-title"><div className="panel-card-head"><div className="panel-card-title"><h3 id="about-history-title">版本历史</h3></div><button type="button" className="btn-ghost mini-btn" disabled={loadingHistory} onClick={() => void refreshHistory()}>{loadingHistory ? '读取中…' : '刷新'}</button></div>
      {loadingHistory && <p className="about-history-note" role="status">正在读取版本历史…</p>}{historyError && <p className="error" role="alert">{historyError}</p>}
      {!loadingHistory && !historyError && !history.length && <p className="about-history-note">暂无适用于当前系统的已发布版本。</p>}
      {history.map(release => <details key={release.version} className="about-release" open={release.version === state?.available?.version || release.version === info?.version}>
        <summary><svg className="icon about-release-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg><strong>{release.version}</strong>
          {release.version === info?.version ? <span className="count-chip about-current-version">当前版本</span> : !release.available && <span className="count-chip">安装包已归档清理</span>}
          <time dateTime={release.publishedAt}>{date(release.publishedAt)}</time></summary>
        <div className="about-release-notes">{release.notes}</div>
      </details>)}
    </section>
  </div>;
}
