import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import type { AgentItem, AgentOperation } from '../../shared/agents.ts';
import { errorMessage } from '../../shared/errors.ts';
import type {
  CodexActivity,
  CodexCollaborationMode,
  CodexCreateResult,
  CodexFileChangeSummary,
  CodexMcpServerStatus,
  CodexMessage,
  CodexModelInfo,
  CodexModelsResponse,
  CodexQueuedMessage,
  CodexStatusReport,
} from '../../shared/codex.ts';
import { useWorkspace, useWorkspaceState } from '../state/context.tsx';
import type { Workspace } from '../state/workspace.ts';
import { ErrorNotice } from '../components/ErrorNotice.tsx';
import { LoadingStatus } from '../components/LoadingStatus.tsx';
import { Icon } from '../components/Icon.tsx';
import { LoadOlder } from '../components/LoadOlder.tsx';
import { codexPath } from './CodexSidebar.tsx';
import { CodexTranscript } from './CodexTimeline.tsx';
import { CodexQueuePanel } from './CodexQueuePanel.tsx';
import { CodexComposer, contextUsage } from './CodexComposer.tsx';
import { CodexQuestionPanel, PlanImplementPanel } from './CodexQuestionPanel.tsx';
import type { CodexSlashCommand } from './CodexSlashMenu.tsx';
import { rowKind } from './timeline-model.ts';
import type { CodexInspectorData } from './CodexInspector.tsx';
import { useComposerDraft } from '../ui/composer-draft.ts';
import { saveSent } from '../ui/SentHistory.tsx';
import { cached, remember, withFileCache } from '../state/conversation-cache.ts';
import { readModelChoice, validChoice, writeModelChoice, type ModelChoice } from './model-preference.ts';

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
const deviceModelsCache = new WeakMap<Workspace, Map<string, { models: CodexModelInfo[]; defaultModel: string }>>();
const sessionModelCache = new WeakMap<Workspace, Map<string, ModelChoice>>();

function getCachedDeviceModels(workspace: Workspace, deviceId: string) {
  return deviceModelsCache.get(workspace)?.get(deviceId);
}

function setCachedDeviceModels(workspace: Workspace, deviceId: string, entry: { models: CodexModelInfo[]; defaultModel: string }) {
  let map = deviceModelsCache.get(workspace);
  if (!map) { map = new Map(); deviceModelsCache.set(workspace, map); }
  map.set(deviceId, entry);
}

function getCachedSessionModel(workspace: Workspace, key: string) {
  return sessionModelCache.get(workspace)?.get(key);
}

function setCachedSessionModel(workspace: Workspace, key: string, choice: ModelChoice) {
  let map = sessionModelCache.get(workspace);
  if (!map) { map = new Map(); sessionModelCache.set(workspace, map); }
  map.set(key, choice);
}

function mergeRows(previous: CodexMessage[], next: CodexMessage[], older: boolean) {
  if (older) {
    const rows = new Map([...next, ...previous].map(row => [row.id, row]));
    return [...rows.values()];
  }
  // Keep older paginated rows before the latest page, while letting `next`
  // define the authoritative order (e.g. Q&A rows inserted before final_answer).
  const nextIds = new Set(next.map(row => row.id));
  const rows = new Map([...previous.filter(row => !nextIds.has(row.id)), ...next].map(row => [row.id, row]));
  return [...rows.values()];
}

type CommandPanelState =
  | { kind: 'mcp'; servers: CodexMcpServerStatus[] }
  | { kind: 'status'; report: CodexStatusReport }
  | { kind: 'notice'; title: string; text: string };

function CommandInfoCard({ panel, onClose }: { panel: CommandPanelState; onClose(): void }) {
  return (
    <section className="cx-command-card" role="status" aria-label="命令结果">
      <header className="cx-command-head">
        <strong>{panel.kind === 'mcp' ? 'MCP 服务器状态' : panel.kind === 'status' ? '会话状态' : panel.title}</strong>
        <button type="button" className="icon-button" aria-label="关闭命令结果" onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </header>
      {panel.kind === 'mcp' && (
        panel.servers.length ? (
          <ul className="cx-command-list">
            {panel.servers.map(server => (
              <li key={server.name} className="cx-command-row">
                <span className="cx-command-name">{server.name}</span>
                <span className="cx-command-meta">
                  {server.toolCount} 工具 · {server.resourceCount} 资源{server.authStatus ? ` · ${server.authStatus}` : ''}
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="cx-command-empty">当前没有已配置的 MCP 服务器</p>
      )}
      {panel.kind === 'status' && (
        <dl className="cx-status-grid">
          <div><dt>会话 ID</dt><dd className="mono">{panel.report.threadId}</dd></div>
          {panel.report.model && <div><dt>模型</dt><dd>{panel.report.model}{panel.report.reasoningEffort ? ` · ${panel.report.reasoningEffort}` : ''}</dd></div>}
          <div><dt>协作模式</dt><dd>{panel.report.collaborationMode === 'plan' ? '计划模式' : '默认'}</dd></div>
          {panel.report.tokenUsage && (() => {
            const info = contextUsage(panel.report.tokenUsage);
            return info ? <div><dt>上下文用量</dt><dd>{info.status}（{info.tokens}）</dd></div> : null;
          })()}
        </dl>
      )}
      {panel.kind === 'notice' && <p className="cx-command-empty">{panel.text}</p>}
    </section>
  );
}

/** Keeps draft across transport loss; only an acknowledged send clears it. */
export function CodexSession({
  item,
  attached,
  opening = false,
  deviceId,
  sessionId,
  preserveScroll,
  onSend,
  composerTarget,
  onOpenFile,
  onPreviewLocal,
  onInspectorData,
  routePrefix = 'codex',
}: {
  item?: AgentItem;
  attached: boolean;
  opening?: boolean;
  deviceId: string;
  sessionId: string;
  preserveScroll?: () => void;
  /** Sending jumps to the latest message, like the desktop composer. */
  onSend?: () => void;
  composerTarget?: HTMLElement | null;
  onOpenFile?: (path: string, view?: 'file' | 'diff' | 'preview') => void;
  /** Preview a file still in the composer, read in this browser. */
  onPreviewLocal?: (file: File, name: string) => void;
  onInspectorData?: (data: CodexInspectorData) => void;
  routePrefix?: 'codex' | 'agents';
}) {
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const location = useLocation();
  const owned = useWorkspaceState(s => s.owned);
  const busy = useWorkspaceState(s => s.busy);
  const devices = useWorkspaceState(s => s.devices);
  const seed = location.state as { draft?: string; error?: string } | null;
  const sessionKey = `${deviceId}/${sessionId}`;
  const fileCall = useMemo(() => withFileCache(workspace.call, () => ['codex', deviceId, sessionId]), [workspace, deviceId, sessionId, attached]);
  const [cachedRows, setCachedRows] = useState<CodexActivity['messages']>([]);
  useEffect(() => {
    let active = true;
    void cached<CodexActivity['messages']>(['codex', deviceId, sessionId, 'activity']).then(rows => {
      if (active && rows) setCachedRows(rows);
    }).catch(err => { if (active) setError(errorMessage(err)); });
    return () => { active = false; };
  }, [deviceId, sessionId]);
  const cachedModels = getCachedDeviceModels(workspace, deviceId);
  const [draft, setDraft] = useState(seed?.draft || '');
  const [error, setError] = useState(seed?.error || '');
  const [readError, setReadError] = useState('');
  const [pending, setPending] = useState(false);
  const [reading, setReading] = useState(false);
  const [activity, setActivity] = useState<CodexActivity>(empty);
  const [models, setModels] = useState<CodexModelInfo[]>(() => cachedModels?.models ?? []);
  const [defaultModel, setDefaultModel] = useState(() => cachedModels?.defaultModel ?? '');
  // An explicit pick in this view. Without one, an existing chat shows its own
  // settings and a new chat starts from the last pick saved for this device.
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  const [queueItems, setQueueItems] = useState<CodexQueuedMessage[]>([]);
  const [planMode, setPlanMode] = useState<boolean>(false);
  const [planModeDirty, setPlanModeDirty] = useState<boolean>(false);
  const [dismissedPlanId, setDismissedPlanId] = useState<string>('');
  const [commandPanel, setCommandPanel] = useState<CommandPanelState | null>(null);

  const input = useRef<HTMLTextAreaElement>(null);
  const restoreFocus = useRef(false);
  const attachments = useComposerDraft({ provider: 'codex', deviceId, sessionId, text: draft, setText: setDraft,
    call: workspace.call, canUpload: Boolean(attached && item?.writable && item.operations.includes('upload') && (!busy || owned)) });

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
    setPlanMode(false);
    setPlanModeDirty(false);
    setDismissedPlanId('');
    setCommandPanel(null);
  }, [attached, canRead, sessionId]);

  useEffect(() => {
    if (!attached || !canModels) return;
    let active = true;
    void workspace
      .call<CodexModelsResponse>('models')
      .then(result => {
        if (!active || !mounted.current) return;
        const list = Array.isArray(result?.models) ? result.models : [];
        const resolvedDefault = result?.defaultModel || list.find(m => m.isDefault)?.model || list[0]?.model || '';
        setModels(list);
        setDefaultModel(resolvedDefault);
        if (list.length) setCachedDeviceModels(workspace, deviceId, { models: list, defaultModel: resolvedDefault });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [attached, canModels, sessionId, workspace]);

  const creatingChat = item?.kind === 'project';
  const cachedSessionModel = !creatingChat ? getCachedSessionModel(workspace, sessionKey) : undefined;
  const awaitingSessionModel = !creatingChat && canRead && activity === empty && !readError && !cachedSessionModel;
  const shown = useMemo<ModelChoice>(() => {
    const explicit = validChoice(models, choice);
    if (explicit) return explicit;
    if (!creatingChat && activity.model) return { model: activity.model, effort: activity.reasoningEffort || '' };
    if (cachedSessionModel) return cachedSessionModel;
    if (awaitingSessionModel) return { model: '', effort: '' };
    const saved = validChoice(models, readModelChoice(deviceId));
    if (saved) return saved;
    const fallback = models.find(m => m.model === defaultModel) || models[0];
    return fallback ? { model: fallback.model, effort: fallback.defaultReasoningEffort } : { model: '', effort: '' };
  }, [models, choice, creatingChat, activity.model, activity.reasoningEffort, cachedSessionModel, awaitingSessionModel, deviceId, defaultModel]);
  // New chats always state the shown model; existing chats only override on an explicit pick.
  const sendChoice = creatingChat ? shown : validChoice(models, choice);
  const pick = (next: ModelChoice) => {
    setChoice(next);
    writeModelChoice(deviceId, next);
  };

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
        if (JSON.stringify(previous.messages) !== JSON.stringify(snapshot.current.messages)) {
          setCachedRows(snapshot.current.messages);
          void remember(['codex', deviceId, sessionId, 'activity'], snapshot.current.messages).catch(err => setError(errorMessage(err)));
        }
        if (value.model) setCachedSessionModel(workspace, sessionKey, { model: value.model, effort: value.reasoningEffort || '' });
        setReadError('');
        if (!planModeDirty && value.collaborationMode) setPlanMode(value.collaborationMode === 'plan');
        // Streamed deltas are buffered on the Client; poll briskly while a turn runs.
        if (value.runStatus === 'active' || value.turnId) nextDelay = 450;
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
  }, [attached, canRead, canQueue, sessionId, workspace, refresh, planModeDirty]);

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
      model: activity.model || shown.model || null,
      sources,
      turnChanges: [...changeMap.values()],
    };
  }, [activity.git, activity.gitBranch, activity.model, activity.messages, shown.model]);

  useEffect(() => {
    onInspectorData?.(inspectorData);
  }, [inspectorData, onInspectorData]);

  const older = async () => {
    const before = snapshot.current.cursor;
    const generation = epoch.current;
    if (reading || !before) return true;
    setReading(true);
    try {
      const page = await workspace.call<CodexActivity>('activity', { cursor: before });
      if (!mounted.current || generation !== epoch.current) return true;
      preserveScroll?.();
      snapshot.current = {
        ...snapshot.current,
        messages: mergeRows(snapshot.current.messages, page.messages, true),
        cursor: page.cursor,
      };
      setActivity(snapshot.current);
      setCachedRows(snapshot.current.messages);
      void remember(['codex', deviceId, sessionId, 'activity'], snapshot.current.messages).catch(err => setError(errorMessage(err)));
      return true;
    } catch (err) {
      if (mounted.current && generation === epoch.current) setReadError(errorMessage(err));
      return false;
    } finally {
      if (mounted.current && generation === epoch.current) setReading(false);
    }
  };

  const targetRoute = (nextId: string) =>
    routePrefix === 'agents'
      ? `/agents/${[deviceId, 'codex', nextId].map(encodeURIComponent).join('/')}`
      : codexPath(deviceId, nextId);

  const act = async (op: AgentOperation, args: Record<string, unknown>, fromComposer = false) => {
    if (actionPending.current) return false;
    const selection = workspace.store.getState().selection;
    actionPending.current = true;
    setPending(true);
    setError('');
    if (op === 'message' || op === 'steer') onSend?.();
    try {
      const value = await workspace.call<CodexCreateResult>(op, args);
      if (op === 'message' || op === 'steer' || (op === 'create' && value.sent)) {
        const key = JSON.stringify(['codex', deviceId, op === 'create' ? value.sessionId : sessionId]);
        await saveSent(key, String(args.text ?? ''), args.attachments ? attachments.items : [])
          .catch(err => { if (mounted.current) setError('已提交，本地记录保存失败：' + errorMessage(err)); });
      }
      if (!mounted.current || workspace.store.getState().selection !== selection) return false;
      if (op === 'create') {
        await attachments.finish(value.sent ? undefined : value.sessionId);
        if (!mounted.current || workspace.store.getState().selection !== selection) return false;
        navigate(targetRoute(value.sessionId), {
          state: value.sent ? null : { draft, error: `会话已创建；首条消息未确认：${value.error || '请在本机核对后再发送'}` },
        });
      } else if (op === 'fork') {
        navigate(targetRoute(value.sessionId), { state: { draft, ...(value.error && { error: value.error }) } });
      } else if (op === 'release') {
        workspace.release();
      } else if (fromComposer) {
        attachments.clear();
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

  const connecting = Boolean(opening && !attached);
  const writable = Boolean(attached && item?.writable);
  const displayWritable = Boolean(item?.writable && (attached || connecting));
  const blocked = pending || attachments.loading || !writable || (busy && !owned);
  const active = Boolean(activity.turnId);
  const creating = item?.kind === 'project';
  const canTakeover = Boolean(item?.operations.includes('takeover'));
  const controlBlocked = !attached || pending || (busy && !owned);
  const canCompose = creating || canTakeover || item?.operations.includes('message') || Boolean(draft) || attachments.items.length > 0;
  const canAttach = Boolean(item?.operations.includes('upload'));
  const ready = attachments.refs;
  const canSend = !blocked && (Boolean(draft.trim()) || ready.length > 0) && !attachments.uploading && !attachments.failed
    && (creating || (Boolean(activity.runStatus) && !readError));
  const withFiles = ready.length ? { attachments: ready } : {};
  const status = attached
    ? creating
      ? writable
        ? '新会话将在所选项目中运行'
        : '写入未连接，请在 Client 启用远程操作并保存重连'
      : statuses[activity.runStatus || item?.runStatus || ''] || '正在读取状态'
    : connecting
      ? '正在连接会话…'
      : '连接已断开';

  const modePayload = (override?: CodexCollaborationMode): { collaborationMode?: CodexCollaborationMode } => {
    const mode = override ?? (planMode ? 'plan' : activity.collaborationMode === 'plan' ? 'default' : undefined);
    return mode ? { collaborationMode: mode } : {};
  };

  const handleComposerSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSend) return;
    if (creating) {
      void act('create', {
        text: draft,
        ...withFiles,
        ...(sendChoice?.model && { model: sendChoice.model }),
        ...(sendChoice?.effort && { effort: sendChoice.effort }),
        ...(planMode && { collaborationMode: 'plan' }),
      });
      return;
    }
    if (active) {
      if (canQueue) {
        void act('message', { text: draft, delivery: 'queue', ...withFiles }, true);
      } else {
        void act('steer', { text: draft, expectedTurnId: activity.turnId, ...withFiles }, true);
      }
      return;
    }
    void act('message', {
      text: draft,
      ...withFiles,
      ...(sendChoice?.model && { model: sendChoice.model }),
      ...(sendChoice?.effort && { effort: sendChoice.effort }),
      ...modePayload(),
    }, true);
  };

  const projectItem = useMemo(() => {
    const agent = devices.find(d => d.id === deviceId)?.agents.find(a => a.id === 'codex');
    return agent?.items.find(entry => entry.kind === 'project' && (item?.projectId ? entry.projectId === item.projectId : entry.project === item?.project));
  }, [devices, deviceId, item?.projectId, item?.project]);

  const slashCommands = useMemo<CodexSlashCommand[]>(() => {
    if (!displayWritable) return [];
    const ops = item?.operations || [];
    const usage = contextUsage(activity.tokenUsage);
    const list: CodexSlashCommand[] = [
      {
        id: 'plan',
        name: 'plan',
        label: '/plan',
        description: planMode ? '退出计划模式，切回默认执行模式' : '开启计划模式（先对齐方案，不直接改代码）',
        badge: planMode ? '已开启' : undefined,
        icon: 'sparkle',
      },
    ];
    if (ops.includes('compact')) {
      list.push({
        id: 'compact',
        name: 'compact',
        label: '/compact',
        description: usage ? `压缩当前聊天上下文（${usage.status}）` : '压缩当前聊天的上下文',
        icon: 'compact',
      });
    }
    if (ops.includes('fork') || (!creating && ops.includes('activity'))) {
      if (ops.includes('fork')) {
        list.push({ id: 'fork', name: 'fork', label: '/fork', description: '基于此聊天分叉出新会话', icon: 'branch' });
      }
    }
    if (projectItem || creating) {
      list.push({ id: 'new', name: 'new', label: '/new', description: '在当前项目中开启新的空白聊天', icon: 'compose' });
    }
    if (ops.includes('mcp')) {
      list.push({ id: 'mcp', name: 'mcp', label: '/mcp', description: '查看当前 MCP 服务器与工具状态', icon: 'sliders' });
    }
    if (ops.includes('status') && !creating) {
      list.push({ id: 'status', name: 'status', label: '/status', description: '显示会话 ID、模型与上下文用量', icon: 'panel' });
    }
    if (ops.includes('archive') && !creating) {
      list.push({ id: 'archive', name: 'archive', label: '/archive', description: '归档当前聊天并返回工作台', icon: 'trash' });
    }
    return list;
  }, [displayWritable, item?.operations, activity.tokenUsage, planMode, creating, projectItem]);

  const handleSlashCommand = (cmd: CodexSlashCommand) => {
    setCommandPanel(null);
    if (cmd.id === 'plan') {
      setPlanModeDirty(true);
      setPlanMode(v => !v);
      return;
    }
    if (cmd.id === 'new') {
      if (projectItem) navigate(targetRoute(projectItem.id));
      return;
    }
    if (cmd.id === 'fork') {
      void act('fork', {});
      return;
    }
    if (cmd.id === 'compact') {
      void act('compact', {}).then(ok => {
        if (ok) setCommandPanel({ kind: 'notice', title: '上下文压缩', text: '已向本机发起上下文压缩请求' });
      });
      return;
    }
    if (cmd.id === 'archive') {
      void act('archive', {}).then(ok => {
        if (ok) navigate(routePrefix === 'agents' ? '/agents' : '/codex');
      });
      return;
    }
    if (cmd.id === 'mcp') {
      setError('');
      void workspace.call<{ servers: CodexMcpServerStatus[] }>('mcp')
        .then(res => { if (mounted.current) setCommandPanel({ kind: 'mcp', servers: res.servers || [] }); })
        .catch(err => { if (mounted.current) setError(errorMessage(err)); });
      return;
    }
    if (cmd.id === 'status') {
      setError('');
      void workspace.call<CodexStatusReport>('status')
        .then(report => { if (mounted.current) setCommandPanel({ kind: 'status', report }); })
        .catch(err => { if (mounted.current) setError(errorMessage(err)); });
    }
  };

  const activeRequest = activity.requests[0];
  const latestPlan = useMemo(() => {
    const row = [...activity.messages].reverse().find(m => rowKind(m) === 'plan' && m.text.trim());
    return row ?? null;
  }, [activity.messages]);
  const showPlanConfirm = Boolean(
    !active && !activeRequest && writable && !creating
    && latestPlan && dismissedPlanId !== latestPlan.id
    && (planMode || activity.collaborationMode === 'plan'),
  );

  const composer = canCompose && (
    <div className="cx-dock-stack">
      {commandPanel && <CommandInfoCard panel={commandPanel} onClose={() => setCommandPanel(null)} />}
      {activeRequest && (
        <CodexQuestionPanel
          request={activeRequest}
          disabled={Boolean(blocked)}
          reply={args => act('respond', args)}
        />
      )}
      {showPlanConfirm && latestPlan && (
        <PlanImplementPanel
          disabled={Boolean(blocked)}
          onDismiss={() => setDismissedPlanId(latestPlan.id)}
          onImplement={() => {
            setDismissedPlanId(latestPlan.id);
            setPlanModeDirty(true);
            setPlanMode(false);
            void act('message', {
              text: '请实施上述计划。',
              ...(sendChoice?.model && { model: sendChoice.model }),
              ...(sendChoice?.effort && { effort: sendChoice.effort }),
              collaborationMode: 'default',
            });
          }}
          onRevise={feedback => {
            setDismissedPlanId(latestPlan.id);
            void act('message', {
              text: feedback,
              ...(sendChoice?.model && { model: sendChoice.model }),
              ...(sendChoice?.effort && { effort: sendChoice.effort }),
              collaborationMode: 'plan',
            });
          }}
        />
      )}
      {!activeRequest && !showPlanConfirm && (
        <CodexQueuePanel
          items={queueItems}
          disabled={Boolean(blocked)}
          onSteer={id => void act('dequeue', { messageId: id, action: 'steer' })}
          onDelete={id => void act('dequeue', { messageId: id, action: 'delete' })}
        />
      )}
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
        displayWritable={displayWritable}
        pending={pending || attachments.loading}
        busyOther={busy && !owned}
        status={status}
        error={error}
        models={models}
        selectedModel={shown.model}
        selectedEffort={shown.effort}
        onSelectModel={(model, defaultEffort) => pick(validChoice(models, { model, effort: shown.effort }) || { model, effort: defaultEffort })}
        onSelectEffort={effort => pick({ model: shown.model, effort })}
        tokenUsage={activity.tokenUsage}
        attachments={attachments.items}
        attachmentNotice={attachments.notice || attachments.items.find(a => a.status === 'error')?.error || ''}
        canAttach={canAttach}
        onAddFiles={attachments.add}
        onRemoveAttachment={attachments.remove}
        onPreviewAttachment={onPreviewLocal && (item => onPreviewLocal(item.file, item.name))}
        planMode={planMode}
        onTogglePlanMode={() => {
          setPlanModeDirty(true);
          setPlanMode(v => !v);
        }}
        slashCommands={slashCommands}
        onSlashCommand={handleSlashCommand}
      />
    </div>
  );

  return (
    <div className="cx-session">
      <ErrorNotice message={readError} />
      <ErrorNotice message={activity.notice} />
      {canRead && !readError && (connecting || (attached && activity === empty)) && (
        <div className="cx-empty">
          <LoadingStatus variant="stage" message={attached ? '正在读取会话内容…' : '正在打开 Codex 会话…'} />
        </div>
      )}
      {((canRead && attached) || (cachedRows.length > 0 && !item?.operations.includes('history'))) && (
        <>
          {activity.cursor && <LoadOlder className="cx-load-older" load={older} loading={reading} />}
          <CodexTranscript rows={activity === empty ? cachedRows : activity.messages} activeTurnId={activity.turnId} lastTurn={activity.lastTurn}
            onOpenFile={onOpenFile} call={fileCall} forkDisabled={controlBlocked}
            onFork={item?.operations.includes('fork') ? turnId => act('fork', { lastTurnId: turnId }) : undefined} />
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
