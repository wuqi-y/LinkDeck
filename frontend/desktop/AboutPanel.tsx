import { useEffect, useState } from 'react';
import type { DesktopApi, Result } from '../../shared/desktop.ts';
import type { AboutInfo, ReleaseEntry, UpdateState } from '../../shared/updates.ts';
import { errorMessage } from '../../shared/errors.ts';

const labels: Record<UpdateState['status'], string> = {
  disabled: '开发模式', idle: '尚未检查更新', checking: '正在检查更新…', current: '已是最新版本', unavailable: '暂无适用于当前系统的更新', available: '发现新版本',
  downloading: '正在下载更新…', verifying: '正在校验更新…', ready: '更新已准备好', installing: '正在安装更新…', error: '更新未完成',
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
  const progress = state?.progress;
  return <div className="about-page">
    <section className="panel-card about-identity">
      <div><p className="about-eyebrow">关于</p><h3>LinkDeck</h3><p>连接本机终端与 AI Agent</p></div>
      <dl className="about-details"><div><dt>当前版本</dt><dd>{info ? `${info.version}${info.packaged ? '' : ' · 开发版'}` : '读取中…'}</dd></div>
        <div><dt>运行环境</dt><dd>{info ? `${info.platform === 'darwin' ? 'macOS' : info.platform === 'win32' ? 'Windows' : info.platform} · ${info.arch}` : '读取中…'}</dd></div></dl>
      <button className="btn-ghost about-github" onClick={() => void run(api.openGithub)} title={info?.githubUrl}>GitHub · wuqi-y/LinkDeck ↗</button>
    </section>
    <section className="panel-card about-updates" aria-labelledby="about-update-title">
      <div className="about-heading"><h3 id="about-update-title">软件更新</h3><label className="about-auto"><input type="checkbox" checked={state?.autoCheck ?? false} disabled={!state || saving || !info?.packaged}
        onChange={event => { const enabled = event.target.checked; setSaving(true); void run(() => api.setAutoCheckUpdate(enabled)).finally(() => setSaving(false)); }} />自动检查更新</label></div>
      <p role="status">{state ? labels[state.status] : '正在读取更新状态…'}{state?.available ? ` · ${state.available.version}` : ''}</p>
      {state?.lastCheckedAt && <p className="panel-card-note">上次检查：{date(state.lastCheckedAt)}</p>}
      {progress && <div className="about-progress"><progress max={progress.total} value={progress.transferred} aria-label="更新下载进度" /><span>{(progress.transferred / 1048576).toFixed(1)} / {(progress.total / 1048576).toFixed(1)} MB</span></div>}
      {(error || state?.error) && <p className="error" role="alert">{error || state?.error}</p>}
      <div className="about-actions"><button disabled={busy || state?.status === 'disabled' || state?.status === 'ready'} onClick={() => void run(api.checkUpdate)}>检查更新</button>
        {state?.available && ['available', 'error'].includes(state.status) && <button className="primary" onClick={() => void run(api.downloadUpdate)}>{state.status === 'error' ? '重试下载' : '下载更新'}</button>}
        {state?.status === 'ready' && <button className="primary" onClick={() => void run(api.installUpdate)}>重启并安装</button>}</div>
    </section>
    <section className="panel-card about-history" aria-labelledby="about-history-title"><div className="about-heading"><h3 id="about-history-title">版本历史</h3><button className="btn-ghost" disabled={loadingHistory} onClick={() => void refreshHistory()}>刷新</button></div>
      {loadingHistory && <p role="status">正在读取版本历史…</p>}{historyError && <p className="error" role="alert">{historyError}</p>}
      {!loadingHistory && !historyError && !history.length && <p>暂无适用于当前系统的已发布版本。</p>}
      {history.map(release => <details key={release.version} className="about-release" open={release.version === state?.available?.version || release.version === info?.version}>
        <summary><strong>{release.version}</strong><span>{release.version === info?.version ? '当前版本' : !release.available ? '安装包已归档清理' : ''}</span><time dateTime={release.publishedAt}>{date(release.publishedAt)}</time></summary>
        <div className="about-release-notes">{release.notes}</div>
      </details>)}
    </section>
  </div>;
}
