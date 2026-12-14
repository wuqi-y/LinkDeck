import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useWorkspace, useWorkspaceState } from '../state/context.tsx';
import { emptyHistory, mergeHistory } from '../state/history.ts';
import { cached, remember, withFileCache } from '../state/conversation-cache.ts';
import { errorMessage } from '../../shared/agents.ts';
import { fileViewer } from '../renderers/agy-file-viewer.ts';
import { ErrorNotice } from '../components/ErrorNotice.tsx';
import { LoadOlder } from '../components/LoadOlder.tsx';
import { LoadingStatus } from '../components/LoadingStatus.tsx';
import { useConversationScroll } from '../ui/conversation-scroll.ts';
import { useMedia } from '../ui/preferences.ts';
import { useIsMobile } from '../ui/viewport.ts';
import { usePresence } from '../ui/presence.ts';
import { useClipboard } from '../ui/clipboard.ts';
import { Icon } from '../components/Icon.tsx';
import { Popover } from '../components/Popover.tsx';
import { codexPath, isCodexRunning } from './CodexSidebar.tsx';
import { CodexTranscript } from './CodexTimeline.tsx';
import type { CodexFileChangeSummary, CodexMessage } from '../../shared/codex.ts';
import { CodexSession } from './CodexSession.tsx';
import { CodexInspector, type CodexInspectorData } from './CodexInspector.tsx';

function MobileHeaderTitle({ title }: { title: string }) {
  const tipId = useId();
  const tip = useRef<HTMLDivElement>(null);
  return <>
    <h1>
      <button type="button" className="cx-header-title-trigger" popoverTarget={tipId} onClick={event => {
        const button = event.currentTarget;
        if (button.scrollWidth <= button.clientWidth) {
          event.preventDefault();
          return;
        }
        // The native popover lives in the top layer, so position it in viewport coordinates.
        if (tip.current) tip.current.style.top = `${button.getBoundingClientRect().bottom + 6}px`;
      }}>{title}</button>
    </h1>
    <div key={title} ref={tip} id={tipId} popover="auto" role="tooltip" className="cx-header-title-tip">{title}</div>
  </>;
}

const emptyInspectorData: CodexInspectorData = { sources: [], turnChanges: [] };

interface Viewer {
  open(reference: { path: string; view?: string }, view?: string): Promise<void>;
  openLocal(file: Blob, name: string): Promise<void>;
  dispose(): void;
}

export function CodexConversation() {
  const { deviceId, sessionId } = useParams();
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const forkRequest = useRef(false);
  const [forkPending, setForkPending] = useState(false);
  const attached = useWorkspaceState(s => s.attached && s.selection?.deviceId === deviceId && s.selection?.sessionId === sessionId);
  const cacheScope = useMemo(() => ['codex', deviceId ?? '', sessionId ?? ''], [deviceId, sessionId]);
  const fileCall = useMemo(() => withFileCache(workspace.call, () => cacheScope), [workspace, cacheScope, attached]);
  const content = useRef<HTMLDivElement>(null);
  const { preserveScroll, awayFromBottom, scrollToBottom } = useConversationScroll(content, `${deviceId}/codex/${sessionId}`);
  const [composerTarget, setComposerTarget] = useState<HTMLDivElement | null>(null);
  const wide = useMedia('(min-width: 1200px)');
  const mobile = useIsMobile(760);
  const [inspectorOpen, setInspectorOpen] = useState(wide);
  const inspectorBtn = useRef<HTMLButtonElement>(null);
  const { copy, copied, error: copyError } = useClipboard();
  const sessionKey = `${deviceId ?? ''}/${sessionId ?? ''}`;
  const [scopedInspector, setScopedInspector] = useState<{ key: string; data: CodexInspectorData }>(() => ({
    key: sessionKey,
    data: emptyInspectorData,
  }));
  const inspectorData = scopedInspector.key === sessionKey ? scopedInspector.data : emptyInspectorData;
  const handleInspectorData = useCallback((data: CodexInspectorData) => {
    setScopedInspector({ key: sessionKey, data });
  }, [sessionKey]);
  const [fileError, setFileError] = useState('');
  const toastMessage = copyError || copied || fileError;
  const toastError = Boolean(copyError);
  const lastToast = useRef({ message: '', error: false });
  if (toastMessage) lastToast.current = { message: toastMessage, error: toastError };
  const toastPresence = usePresence(Boolean(toastMessage), 170);
  const fabPresence = usePresence(awayFromBottom, 160);

  const fileDialogRef = useRef<HTMLDialogElement>(null);
  const viewerRef = useRef<Viewer | null>(null);

  useEffect(() => {
    setInspectorOpen(wide);
  }, [wide]);

  useEffect(() => {
    if (!fileDialogRef.current) return;
    viewerRef.current = fileViewer(fileDialogRef.current, fileCall, setFileError);
    return () => {
      viewerRef.current?.dispose();
      viewerRef.current = null;
    };
  }, [fileCall]);

  const openFile = useCallback((path: string, view?: 'file' | 'diff' | 'preview') => {
    setFileError('');
    void viewerRef.current?.open({ path, ...(view && { view }) }, view);
  }, []);
  const previewLocal = useCallback((file: File, name: string) => {
    setFileError('');
    void viewerRef.current?.openLocal(file, name);
  }, []);

  useEffect(() => {
    if (!inspectorOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('.popover-trigger[aria-expanded=true], dialog[open]')) {
        setInspectorOpen(false);
        inspectorBtn.current?.focus();
      }
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [inspectorOpen]);

  const devices = useWorkspaceState(s => s.devices);
  const connection = useWorkspaceState(s => s.connection);
  const connectionError = useWorkspaceState(s => s.error);
  const owned = useWorkspaceState(s => s.owned);
  const busy = useWorkspaceState(s => s.busy);
  const device = devices.find(d => d.id === deviceId);
  const agent = device?.agents.find(a => a.id === 'codex');
  const item = agent?.items.find(s => s.id === sessionId);
  const forkHistory = async (lastTurnId: string) => {
    if (forkRequest.current) return;
    const selection = workspace.store.getState().selection;
    forkRequest.current = true;
    setForkPending(true);
    setFileError('');
    try {
      const result = await workspace.call<{ sessionId: string; error?: string }>('fork', { lastTurnId });
      if (workspace.store.getState().selection === selection) navigate(codexPath(deviceId!, result.sessionId), { state: result.error ? { error: result.error } : null });
    } catch (error) {
      if (workspace.store.getState().selection === selection) setFileError(errorMessage(error));
    } finally {
      forkRequest.current = false;
      setForkPending(false);
    }
  };
  const project = agent?.items.find(
    entry => entry.kind === 'project' && (item?.projectId ? entry.projectId === item.projectId : entry.project === item?.project),
  );

  const [history, setHistory] = useState(emptyHistory);
  const snapshot = useRef(emptyHistory);
  const { messages, before } = history;
  const historyRows = useMemo<CodexMessage[]>(
    () => messages.map(row => ({
      id: String(row.offset),
      role: row.role,
      text: row.text,
      ...(row.kind && { kind: row.kind as CodexMessage['kind'] }),
      ...(row.turnId && { turnId: row.turnId }),
      ...(row.phase && { phase: row.phase }),
      ...(row.changes && { changes: row.changes }),
      ...(row.callId && { callId: row.callId }),
      ...(row.qa && { qa: row.qa }),
      ...(row.answers && { answers: row.answers }),
      ...(row.images && { images: row.images }),
      ...(row.memoryCitation && { memoryCitation: row.memoryCitation }),
      ...(row.hookRun && { hookRun: row.hookRun }),
      ...(typeof row.at === 'number' && Number.isFinite(row.at) && { completedAt: row.at }),
    })),
    [messages],
  );
  const effectiveInspectorData = useMemo<CodexInspectorData>(() => {
    if (inspectorData.turnChanges.length > 0 || inspectorData.sources.length > 0 || inspectorData.git) return inspectorData;
    const changeMap = new Map<string, CodexFileChangeSummary>();
    const sources: string[] = [];
    const seen = new Set<string>();
    for (const row of historyRows) {
      if (!row.changes) continue;
      for (const ch of row.changes) {
        if (!ch.path) continue;
        if (!seen.has(ch.path)) { seen.add(ch.path); sources.push(ch.path); }
        const prev = changeMap.get(ch.path);
        changeMap.set(ch.path, prev ? {
          ...prev,
          ...ch,
          additions: prev.additions + ch.additions,
          deletions: prev.deletions + ch.deletions,
        } : ch);
      }
    }
    if (!sources.length && !changeMap.size) return inspectorData;
    return { ...inspectorData, sources, turnChanges: [...changeMap.values()] };
  }, [inspectorData, historyRows]);
  const requestRevision = useRef(0);

  const updateHistory = (value: unknown, older = false) => {
    const previous = snapshot.current;
    snapshot.current = mergeHistory(snapshot.current, value, older);
    setHistory(snapshot.current);
    if (previous !== snapshot.current) void remember([...cacheScope, 'history'], { ...snapshot.current, inlineImages: true }).catch(err => setFileError(errorMessage(err)));
  };

  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const historyRunning = Boolean(item?.operations.includes('history') && isCodexRunning(item));
  const historyRunningRef = useRef(historyRunning);
  historyRunningRef.current = historyRunning;

  useEffect(() => {
    if (deviceId && sessionId) workspace.select({ deviceId, provider: 'codex', sessionId });
    return () => workspace.select(null);
  }, [workspace, deviceId, sessionId]);

  useEffect(() => {
    snapshot.current = emptyHistory;
    setHistory(emptyHistory);
    requestRevision.current++;
    setError('');
    setReading(false);
    let active = true;
    void cached<typeof emptyHistory & { inlineImages?: boolean }>([...cacheScope, 'history']).then(saved => {
      if (active && saved && snapshot.current === emptyHistory) {
        // A pre-upgrade page can contain image placeholders even when its log
        // version is current. Re-page it online, but keep it visible offline.
        const needsImages = !saved.inlineImages && saved.messages.some(row => row.images?.some(image => !image.path));
        if (needsImages && attached) return;
        snapshot.current = saved;
        setHistory(saved);
      }
    }).catch(err => { if (active) setFileError(errorMessage(err)); });
    return () => { active = false; };
  }, [deviceId, sessionId, attached, item?.operations.includes('history')]);

  useEffect(() => {
    if (!attached || !item?.operations.includes('history')) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const revision = requestRevision.current;
        const page = await workspace.call('history', { ...(snapshot.current.version && { version: snapshot.current.version }) });
        if (!active || revision !== requestRevision.current) return;
        updateHistory(page);
        setError('');
      } catch (err) {
        if (active) setError(errorMessage(err));
      } finally {
        if (active) timer = setTimeout(() => void refresh(), historyRunningRef.current ? 1500 : 3000);
      }
    };
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [workspace, attached, deviceId, sessionId, item?.operations.includes('history')]);

  const older = async () => {
    if (reading || before === null) return true;
    const selection = workspace.store.getState().selection;
    setReading(true);
    try {
      const revision = ++requestRevision.current;
      const page = await workspace.call('history', { before });
      if (revision !== requestRevision.current) return true;
      if (workspace.store.getState().selection !== selection) return true;
      preserveScroll();
      updateHistory(page, true);
      return true;
    } catch (err) {
      if (workspace.store.getState().selection === selection) setError(errorMessage(err));
      return false;
    } finally {
      setReading(false);
    }
  };

  const title = item?.kind === 'project' ? '新聊天' : item?.title || '等待共享会话';
  const opening = !attached && !connectionError && (Boolean(item) || connection === 'connecting');
  const hasActivity = Boolean(item?.operations.includes('activity'));
  const loadingHistory = attached && item?.operations.includes('history') && history === emptyHistory && !error;
  const totalAdd = effectiveInspectorData.git
    ? effectiveInspectorData.git.additions
    : effectiveInspectorData.turnChanges.reduce((sum, c) => sum + c.additions, 0);
  const totalDel = effectiveInspectorData.git
    ? effectiveInspectorData.git.deletions
    : effectiveInspectorData.turnChanges.reduce((sum, c) => sum + c.deletions, 0);
  const hasDiffBadge = totalAdd > 0 || totalDel > 0;

  return (
    <section className="cx-conversation">
      <header className="cx-header">
        <div className="cx-header-title">
          <Icon name="folder" size={16} />
          {mobile ? <MobileHeaderTitle key={`${deviceId}/${sessionId}`} title={title} /> : <h1 title={title}>{title}</h1>}
          {item?.project && <span className="cx-header-project">{item.project}</span>}
        </div>
        <div className="cx-header-actions">
          <Popover label="更多会话操作" trigger={<Icon name="more" size={18} />}>
            <button type="button" onClick={() => void copy(window.location.href, '会话链接已复制')}>
              <Icon name="copy" size={15} />
              <span>复制会话链接</span>
            </button>
            {project && deviceId && (
              <Link to={codexPath(deviceId, project.id)}>
                <Icon name="compose" size={15} />
                <span>在此项目新建聊天</span>
              </Link>
            )}
            {item?.operations.includes('release') && (
              <button
                type="button"
                disabled={!attached || item.runStatus === 'active'}
                onClick={() => void workspace.call('release', {}).then(() => workspace.release()).catch(err => setError(errorMessage(err)))}
              >
                <Icon name="logout" size={15} />
                <span>断开网页会话</span>
              </button>
            )}
            {owned && (
              <button type="button" onClick={() => workspace.release()}>
                <Icon name="close" size={15} />
                <span>释放网页控制</span>
              </button>
            )}
          </Popover>

          <button
            ref={inspectorBtn}
            type="button"
            className={`cx-inspector-toggle${inspectorOpen ? ' selected' : ''}`}
            aria-label="更改与会话信息"
            aria-expanded={inspectorOpen}
            aria-controls="codex-inspector"
            title="更改、来源与会话信息"
            onClick={() => setInspectorOpen(v => !v)}
          >
            <Icon name="panel" size={17} />
            {hasDiffBadge && (
              <span className="cx-header-diff">
                <span className="cx-stat-add">+{totalAdd}</span>
                <span className="cx-stat-del">-{totalDel}</span>
              </span>
            )}
          </button>
        </div>
      </header>

      {toastPresence.mounted && (
        <p
          className={`cx-toast${(toastMessage ? toastError : lastToast.current.error) ? ' error' : ''}`}
          data-state={toastPresence.state}
          role={(toastMessage ? toastError : lastToast.current.error) ? 'alert' : 'status'}
        >
          {toastMessage || lastToast.current.message}
        </p>
      )}

      <div className={`cx-stage-layout${inspectorOpen ? ' inspector-open' : ''}`}>
        <div className="cx-stage">
          <div className="cx-scroll" tabIndex={0} aria-label="聊天消息">
            <div ref={content} className="cx-content">
              {!hasActivity && (opening || loadingHistory) && (
                <div className="cx-empty">
                  <LoadingStatus variant="stage" message={opening ? '正在打开 Codex 会话…' : '正在读取历史记录…'} />
                </div>
              )}
              {!opening && !item && <p className="cx-empty">会话尚未共享或设备已离线。可以返回目录选择其他会话。</p>}
              {item && !item.writable && !item.operations.includes('takeover') && item.kind !== 'project' && (
                <p className="cx-capability-banner">已保存的会话记录（只读）· 在 Client 开启「ChatGPT App 直连」与「允许远程操作」后可继续对话。</p>
              )}
              <ErrorNotice message={error} />
              {attached && before !== null && <LoadOlder className="cx-load-older" load={older} loading={reading} />}
              {((attached && item?.operations.includes('history')) || (!attached && messages.length > 0)) && (
                <CodexTranscript rows={historyRows} activeTurnId={historyRunning ? '__history_active__' : null}
                  onOpenFile={openFile} call={fileCall} onFork={item?.operations.includes('fork') ? forkHistory : undefined}
                  forkDisabled={!attached || forkPending || busy && !owned} />
              )}
              {attached && item?.operations.includes('history') && !loadingHistory && !messages.length && !error && (
                <p className="cx-empty">此会话暂无可展示的记录。</p>
              )}
              {item?.kind === 'project' && (
                <div className="cx-new-stage">
                  <Icon name="folder" size={32} />
                  <h2>{item.project}</h2>
                  <p>和 Codex 一起工作</p>
                </div>
              )}
              {deviceId && sessionId && (
                <CodexSession
                  key={`${deviceId}/${sessionId}`}
                  item={item}
                  attached={attached}
                  opening={opening}
                  deviceId={deviceId}
                  sessionId={sessionId}
                  preserveScroll={preserveScroll}
                  onSend={scrollToBottom}
                  composerTarget={composerTarget}
                  onOpenFile={openFile}
                  onPreviewLocal={previewLocal}
                  onInspectorData={handleInspectorData}
                />
              )}
            </div>
          </div>

          <div className="cx-composer-dock">
            {fabPresence.mounted && (
              <button
                type="button"
                className="cx-scroll-bottom icon-button"
                data-state={fabPresence.state}
                inert={!awayFromBottom}
                aria-label="回到最新消息"
                title="回到最新消息"
                onClick={scrollToBottom}
              >
                <Icon name="down" size={18} />
              </button>
            )}
            <div className="cx-composer-slot" ref={setComposerTarget} />
          </div>
        </div>

        <CodexInspector
          open={inspectorOpen}
          onClose={() => setInspectorOpen(false)}
          projectName={item?.project || '工作空间'}
          deviceName={device?.name || '离线'}
          attached={attached}
          canReadFile={Boolean(deviceId && sessionId)}
          detail={agent?.detail}
          data={effectiveInspectorData}
          onOpenFile={openFile}
        />
      </div>

      <dialog ref={fileDialogRef} className="file-viewer" aria-label="本地文件">
        <div className="file-viewer-header">
          <div>
            <strong>本地文件</strong>
            <p className="file-path" />
          </div>
          <button className="file-close" type="button" aria-label="关闭文件查看">
            关闭
          </button>
        </div>
        <div className="file-viewer-toolbar">
          <div className="file-viewer-tabs" aria-label="查看方式">
            <button className="file-view-preview" type="button" aria-pressed="false" hidden>
              预览
            </button>
            <button className="file-view-source" type="button" aria-pressed="true">
              源码
            </button>
            <button className="file-view-diff" type="button" aria-pressed="false">
              Diff
            </button>
          </div>
          <button className="file-copy" type="button" disabled>
            复制代码
          </button>
        </div>
        <div className="file-viewer-status">
          <p className="file-notice" role="status" />
          <button className="file-retry" type="button" hidden>
            重试
          </button>
        </div>
        <div className="file-content" tabIndex={0} aria-label="本地文件内容" />
      </dialog>
    </section>
  );
}
