import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import type { AgentItem, AgentOperation } from '../../shared/agents.ts';
import { errorMessage } from '../../shared/errors.ts';
import type {
  CodexActivity,
  CodexCreateResult,
  CodexFileChangeSummary,
  CodexMessage,
  CodexModelInfo,
  CodexModelsResponse,
  CodexQueuedMessage,
  CodexRequest,
} from '../../shared/codex.ts';
import { useWorkspace, useWorkspaceState } from '../state/context.tsx';
import { ErrorNotice } from '../components/ErrorNotice.tsx';
import { codexPath } from './CodexSidebar.tsx';
import { CodexMessageRow } from './CodexTimeline.tsx';
import { CodexQueuePanel } from './CodexQueuePanel.tsx';
import { CodexComposer } from './CodexComposer.tsx';
import type { CodexInspectorData } from './CodexInspector.tsx';

const statuses: Record<string, string> = {
  idle: '等待输入',
  active: '正在执行',
  waitingOnApproval: '等待审批',
  waitingOnUserInput: '等待回答',
  systemError: '执行异常',
  notLoaded: '未加载',
  disconnected: '已断开',
};

const empty: CodexActivity = { messages: [], cursor: null, runStatus: '', turnId: null, requests: [], notice: '' };

function mergeRows(previous: CodexMessage[], next: CodexMessage[], older: boolean) {
  const rows = new Map((older ? [...next, ...previous] : [...previous, ...next]).map(row => [row.id, row]));
  return [...rows.values()];
}

function RequestCard({
  request,
  disabled,
  reply,
}: {
  request: CodexRequest;
  disabled: boolean;
  reply(args: Record<string, unknown>): Promise<boolean>;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const names: Record<string, string> = { accept: '允许这一次', decline: '拒绝', cancel: '取消本次执行' };
  return (
    <article className="cx-request">
      <h3>{request.title}</h3>
      {request.details && <pre>{request.details}</pre>}
      {request.kind === 'approval' ? (
        <div className="cx-request-actions">
          {request.decisions.map(decision => (
            <button key={decision} type="button" disabled={disabled} onClick={() => void reply({ id: request.id, decision })}>
              {names[decision]}
            </button>
          ))}
        </div>
      ) : (
        <form
          onSubmit={event => {
            event.preventDefault();
            void reply({ id: request.id, answers }).then(sent => {
              if (sent) setAnswers({});
            });
          }}
        >
          {request.questions.map(question => (
            <label key={question.id}>
              {question.question}
              {question.options.map(option => (
                <button
                  key={option.label}
                  type="button"
                  disabled={disabled}
                  aria-pressed={answers[question.id] === option.label}
                  title={option.description}
                  onClick={() => setAnswers(current => ({ ...current, [question.id]: option.label }))}
                >
                  {option.label}
                </button>
              ))}
              <input
                type={question.secret ? 'password' : 'text'}
                aria-label={question.question}
                value={answers[question.id] || ''}
                disabled={disabled}
                onChange={event => setAnswers(current => ({ ...current, [question.id]: event.target.value }))}
              />
            </label>
          ))}
          <button disabled={disabled || request.questions.some(q => !answers[q.id]?.trim())}>提交回答</button>
        </form>
      )}
    </article>
  );
}

/** Keeps draft across transport loss; only an acknowledged send clears it. */
export function CodexSession({
  item,
  attached,
  deviceId,
  sessionId,
  preserveScroll,
  composerTarget,
  onOpenFile,
  onInspectorData,
  routePrefix = 'codex',
}: {
  item?: AgentItem;
  attached: boolean;
  deviceId: string;
  sessionId: string;
  preserveScroll?: () => void;
  composerTarget?: HTMLElement | null;
  onOpenFile?: (path: string, view?: 'file' | 'diff' | 'preview') => void;
  onInspectorData?: (data: CodexInspectorData) => void;
  routePrefix?: 'codex' | 'agents';
}) {
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const location = useLocation();
  const owned = useWorkspaceState(s => s.owned);
  const busy = useWorkspaceState(s => s.busy);
  const seed = location.state as { draft?: string; error?: string } | null;
  const [draft, setDraft] = useState(seed?.draft || '');
  const [error, setError] = useState(seed?.error || '');
  const [readError, setReadError] = useState('');
  const [pending, setPending] = useState(false);
  const [reading, setReading] = useState(false);
  const [activity, setActivity] = useState<CodexActivity>(empty);
  const [models, setModels] = useState<CodexModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [selectedEffort, setSelectedEffort] = useState('');
  const [queueItems, setQueueItems] = useState<CodexQueuedMessage[]>([]);

  const input = useRef<HTMLTextAreaElement>(null);
  const restoreFocus = useRef(false);

  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(240, Math.max(54, element.scrollHeight))}px`;
    if (!pending && restoreFocus.current) {
      element.focus();
      restoreFocus.current = false;
    }
  }, [draft, pending, composerTarget]);

  const snapshot = useRef(empty);
  const epoch = useRef(0);
  const mounted = useRef(true);
  const actionPending = useRef(false);
  const canRead = Boolean(item?.operations.includes('activity'));
  const canModels = Boolean(item?.operations.includes('models'));
  const canQueue = Boolean(item?.operations.includes('queue'));
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (seed?.draft || seed?.error) navigate(location.pathname, { replace: true, state: null });
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      epoch.current++;
    };
  }, []);

  useEffect(() => {
    epoch.current++;
    snapshot.current = empty;
    setActivity(empty);
    setQueueItems([]);
    setReading(false);
    setReadError('');
  }, [attached, canRead, sessionId]);

  useEffect(() => {
    if (!attached || !canModels) return;
    let active = true;
    void workspace
      .call<CodexModelsResponse>('models')
      .then(result => {
        if (!active || !mounted.current) return;
        const list = Array.isArray(result?.models) ? result.models : [];
        setModels(list);
        setSelectedModel(current => {
          if (current && list.some(m => m.model === current)) return current;
          return result?.defaultModel || list.find(m => m.isDefault)?.model || list[0]?.model || '';
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [attached, canModels, sessionId, workspace]);

  useEffect(() => {
    if (activity.model && !selectedModel) setSelectedModel(activity.model);
    if (activity.reasoningEffort && !selectedEffort) setSelectedEffort(activity.reasoningEffort);
  }, [activity.model, activity.reasoningEffort, selectedModel, selectedEffort]);

  useEffect(() => {
    if (!attached || !canRead) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const generation = epoch.current;
    const read = async () => {
      let nextDelay = 1600;
      try {
        const value = await workspace.call<CodexActivity>('activity');
        if (!active || generation !== epoch.current) return;
        const previous = snapshot.current;
        snapshot.current = {
          ...value,
          messages: mergeRows(previous.messages, value.messages, false),
          cursor: previous.messages.length ? previous.cursor : value.cursor,
        };
        setActivity(snapshot.current);
        setReadError('');
        if (value.runStatus === 'active') nextDelay = 650;
        if (canQueue) {
          void workspace
            .call<CodexQueuedMessage[]>('queue')
            .then(items => {
              if (active && generation === epoch.current && Array.isArray(items)) setQueueItems(items);
            })
            .catch(() => {});
        }
      } catch (err) {
        if (active && generation === epoch.current) setReadError(errorMessage(err));
      } finally {
        if (active) timer = setTimeout(() => void read(), nextDelay);
      }
    };
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [attached, canRead, canQueue, sessionId, workspace, refresh]);

  const inspectorData = useMemo<CodexInspectorData>(() => {
    const sources: string[] = [];
    const seen = new Set<string>();
    const addSource = (p?: string) => {
      if (!p || seen.has(p)) return;
      seen.add(p);
      sources.push(p);
    };
    const changeMap = new Map<string, CodexFileChangeSummary>();
    for (const msg of activity.messages) {
      if (msg.actions) for (const action of msg.actions) if (action.type === 'read') addSource(action.path);
      if (msg.filePath) addSource(msg.filePath);
      if (msg.changes) {
        for (const ch of msg.changes) {
          addSource(ch.path);
          changeMap.set(ch.path, ch);
        }
      }
    }
    return {
      git: activity.git,
      gitBranch: activity.gitBranch,
      model: activity.model || selectedModel || null,
      sources,
      turnChanges: [...changeMap.values()],
    };
  }, [activity.git, activity.gitBranch, activity.model, activity.messages, selectedModel]);

  useEffect(() => {
    onInspectorData?.(inspectorData);
  }, [inspectorData, onInspectorData]);

  const older = async () => {
    const before = snapshot.current.cursor;
    const generation = epoch.current;
    if (reading || !before) return;
    setReading(true);
    try {
      const page = await workspace.call<CodexActivity>('activity', { cursor: before });
      if (!mounted.current || generation !== epoch.current) return;
      preserveScroll?.();
      snapshot.current = {
        ...snapshot.current,
        messages: mergeRows(snapshot.current.messages, page.messages, true),
        cursor: page.cursor,
      };
      setActivity(snapshot.current);
    } catch (err) {
      if (mounted.current && generation === epoch.current) setReadError(errorMessage(err));
    } finally {
      if (mounted.current && generation === epoch.current) setReading(false);
    }
  };

  const targetRoute = (nextId: string) =>
    routePrefix === 'agents'
      ? `/agents/${[deviceId, 'codex', nextId].map(encodeURIComponent).join('/')}`
      : codexPath(deviceId, nextId);

  const act = async (op: AgentOperation, args: Record<string, unknown>) => {
    if (actionPending.current) return false;
    const selection = workspace.store.getState().selection;
    actionPending.current = true;
    setPending(true);
    setError('');
    try {
      const value = await workspace.call<CodexCreateResult>(op, args);
      if (!mounted.current || workspace.store.getState().selection !== selection) return false;
      if (op === 'create') {
        navigate(targetRoute(value.sessionId), {
          state: value.sent ? null : { draft, error: `会话已创建；首条消息未确认：${value.error || '请在本机核对后再发送'}` },
        });
      } else if (op === 'fork') {
        navigate(targetRoute(value.sessionId), { state: { draft, ...(value.error && { error: value.error }) } });
      } else if (op === 'release') {
        workspace.release();
      } else if (op === 'message' || op === 'steer') {
        setDraft('');
        restoreFocus.current = true;
      }
      setRefresh(v => v + 1);
      return true;
    } catch (err) {
      if (mounted.current && workspace.store.getState().selection === selection) setError(errorMessage(err));
      return false;
    } finally {
      actionPending.current = false;
      if (mounted.current) setPending(false);
    }
  };

  const writable = Boolean(attached && item?.writable);
  const blocked = pending || !writable || (busy && !owned);
  const active = Boolean(activity.turnId);
  const creating = item?.kind === 'project';
  const canTakeover = Boolean(item?.operations.includes('takeover'));
  const controlBlocked = !attached || pending || (busy && !owned);
  const canCompose = creating || canTakeover || item?.operations.includes('message') || Boolean(draft);
  const canSend = !blocked && Boolean(draft.trim()) && (creating || (Boolean(activity.runStatus) && !readError));
  const status = attached
    ? creating
      ? writable
        ? '新会话将在所选项目中运行'
        : '写入未连接，请在 Client 启用远程操作并保存重连'
      : statuses[activity.runStatus || item?.runStatus || ''] || '正在读取状态'
    : '连接已断开';

  const handleComposerSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    if (creating) {
      void act('create', {
        text: draft,
        ...(selectedModel && { model: selectedModel }),
        ...(selectedEffort && { effort: selectedEffort }),
      });
      return;
    }
    if (active) {
      if (canQueue) {
        void act('message', { text: draft, delivery: 'queue' });
      } else {
        void act('steer', { text: draft, expectedTurnId: activity.turnId });
      }
      return;
    }
    void act('message', {
      text: draft,
      ...(selectedModel && { model: selectedModel }),
      ...(selectedEffort && { effort: selectedEffort }),
    });
  };

  const composer = canCompose && (
    <div className="cx-dock-stack">
      <CodexQueuePanel
        items={queueItems}
        disabled={Boolean(blocked)}
        onSteer={id => void act('dequeue', { messageId: id, action: 'steer' })}
        onDelete={id => void act('dequeue', { messageId: id, action: 'delete' })}
      />
      <CodexComposer
        inputRef={input}
        draft={draft}
        onDraftChange={setDraft}
        onSubmit={handleComposerSubmit}
        onStop={() => void act('stop', { expectedTurnId: activity.turnId })}
        creating={creating}
        active={active}
        canTakeover={canTakeover}
        canStop={Boolean(item?.operations.includes('stop'))}
        canQueue={canQueue}
        canSend={canSend}
        writable={writable}
        pending={pending}
        busyOther={busy && !owned}
        status={status}
        error={error}
        models={models}
        selectedModel={selectedModel || activity.model || ''}
        selectedEffort={selectedEffort || activity.reasoningEffort || ''}
        onSelectModel={(model, defaultEffort) => {
          setSelectedModel(model);
          setSelectedEffort(defaultEffort);
        }}
        onSelectEffort={setSelectedEffort}
        tokenUsage={activity.tokenUsage}
      />
    </div>
  );

  return (
    <div className="cx-session">
      <ErrorNotice message={readError} />
      <ErrorNotice message={activity.notice} />
      {canRead && attached && (
        <>
          {activity.cursor && (
            <button type="button" className="cx-load-older" disabled={reading} onClick={() => void older()}>
              {reading ? '正在加载…' : '加载较早记录'}
            </button>
          )}
          <div className="cx-transcript" aria-live="polite">
            {activity.messages.map(row => (
              <CodexMessageRow key={row.id} row={row} onOpenFile={onOpenFile} />
            ))}
          </div>
          {activity.requests.map(request => (
            <RequestCard key={request.id} request={request} disabled={Boolean(blocked)} reply={args => act('respond', args)} />
          ))}
        </>
      )}
      {canTakeover && (
        <aside className="cx-takeover-card">
          <div>
            <strong>继续此会话</strong>
            <p>加入本机共享服务中的原会话，保留桌面的会话设置。桌面与网页须连接同一个服务。</p>
          </div>
          <div className="cx-takeover-actions">
            <button type="button" className="cx-primary-btn" disabled={controlBlocked} onClick={() => void act('takeover', {})}>
              {pending ? '正在处理…' : '继续会话'}
            </button>
            {item?.operations.includes('fork') && (
              <button type="button" disabled={controlBlocked} onClick={() => void act('fork', {})}>
                分叉继续
              </button>
            )}
          </div>
        </aside>
      )}
      {composerTarget ? createPortal(composer, composerTarget) : composer}
      {!canCompose && error && <ErrorNotice message={error} />}
    </div>
  );
}
