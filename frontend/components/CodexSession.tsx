import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import type { AgentItem, AgentOperation } from '../../shared/agents.ts';
import { errorMessage } from '../../shared/errors.ts';
import type { CodexActivity, CodexCreateResult, CodexMessage, CodexRequest } from '../../shared/codex.ts';
import { useWorkspace, useWorkspaceState } from '../state/context.tsx';
import { Message } from './Message.tsx';
import { ErrorNotice } from './ErrorNotice.tsx';
import { LoadOlder } from './LoadOlder.tsx';
import { sessionPath } from './Directory.tsx';
import { Icon } from './Icon.tsx';
import { Popover } from './Popover.tsx';

const statuses: Record<string, string> = { idle: '等待输入', active: '正在执行', waitingOnApproval: '等待审批', waitingOnUserInput: '等待回答', systemError: '执行异常', notLoaded: '未加载', disconnected: '已断开' };
const empty: CodexActivity = { messages: [], cursor: null, runStatus: '', turnId: null, requests: [], notice: '' };
function mergeRows(previous: CodexMessage[], next: CodexMessage[], older: boolean) {
  const rows = new Map((older ? [...next, ...previous] : [...previous, ...next]).map(row => [row.id, row]));
  return [...rows.values()];
}

function RequestCard({ request, disabled, reply }: { request: CodexRequest; disabled: boolean; reply(args: Record<string, unknown>): Promise<boolean> }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const names: Record<string, string> = { accept: '允许这一次', decline: '拒绝', cancel: '取消本次执行' };
  return <article className="codex-request"><h3>{request.title}</h3>
    {request.details && <pre>{request.details}</pre>}
    {request.kind === 'approval' ? <div className="composer-actions">{request.decisions.map(decision => <button key={decision} disabled={disabled} onClick={() => void reply({ id: request.id, decision })}>{names[decision]}</button>)}</div>
      : <form onSubmit={event => { event.preventDefault(); void reply({ id: request.id, answers }).then(sent => { if (sent) setAnswers({}); }); }}>
        {request.questions.map(question => <label key={question.id}>{question.question}
          {question.options.map(option => <button key={option.label} type="button" disabled={disabled} aria-pressed={answers[question.id] === option.label} title={option.description} onClick={() => setAnswers(current => ({ ...current, [question.id]: option.label }))}>{option.label}</button>)}
          <input type={question.secret ? 'password' : 'text'} aria-label={question.question} value={answers[question.id] || ''} disabled={disabled} onChange={event => setAnswers(current => ({ ...current, [question.id]: event.target.value }))} />
        </label>)}
        <button disabled={disabled || request.questions.some(q => !answers[q.id]?.trim())}>提交回答</button>
      </form>}
  </article>;
}

/** The page keeps its draft across transport loss. Only an acknowledged send clears it. */
export function CodexSession({ item, attached, deviceId, sessionId, preserveScroll, composerTarget }: { item?: AgentItem; attached: boolean; deviceId: string; sessionId: string; preserveScroll?: () => void; composerTarget?: HTMLElement | null }) {
  const workspace = useWorkspace(), navigate = useNavigate(), location = useLocation();
  const owned = useWorkspaceState(s => s.owned), busy = useWorkspaceState(s => s.busy);
  const seed = location.state as { draft?: string; error?: string } | null;
  const [draft, setDraft] = useState(seed?.draft || ''), [error, setError] = useState(seed?.error || '');
  const [readError, setReadError] = useState(''), [pending, setPending] = useState(false), [reading, setReading] = useState(false);
  const [activity, setActivity] = useState<CodexActivity>(empty);
  const input = useRef<HTMLTextAreaElement>(null), restoreFocus = useRef(false);
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    // Reset before measuring so deleting lines shrinks the composer again.
    element.style.height = 'auto';
    element.style.height = `${Math.min(240, Math.max(58, element.scrollHeight))}px`;
    if (!pending && restoreFocus.current) { element.focus(); restoreFocus.current = false; }
  }, [draft, pending, composerTarget]);
  const snapshot = useRef(empty), epoch = useRef(0), mounted = useRef(true), actionPending = useRef(false);
  const canRead = Boolean(item?.operations.includes('activity'));
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    // Consume the handoff once; navigating back must not restore a draft already sent.
    if (seed?.draft || seed?.error) navigate(location.pathname, { replace: true, state: null });
  }, []);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; epoch.current++; }; }, []);
  useEffect(() => {
    epoch.current++; snapshot.current = empty; setActivity(empty); setReading(false); setReadError('');
  }, [attached, canRead, sessionId]);
  useEffect(() => {
    if (!attached || !canRead) return;
    let active = true, timer: ReturnType<typeof setTimeout>;
    const generation = epoch.current;
    const read = async () => {
      try {
        const value = await workspace.call<CodexActivity>('activity');
        if (!active || generation !== epoch.current) return;
        const previous = snapshot.current;
        snapshot.current = { ...value, messages: mergeRows(previous.messages, value.messages, false), cursor: previous.messages.length ? previous.cursor : value.cursor };
        setActivity(snapshot.current); setReadError('');
      } catch (error) { if (active && generation === epoch.current) setReadError(errorMessage(error)); }
      finally { if (active) timer = setTimeout(() => void read(), 1500); }
    };
    void read(); return () => { active = false; clearTimeout(timer); };
  }, [attached, canRead, sessionId, workspace, refresh]);
  const older = async () => {
    const before = snapshot.current.cursor, generation = epoch.current;
    if (reading || !before) return true;
    setReading(true);
    try {
      const page = await workspace.call<CodexActivity>('activity', { cursor: before });
      if (!mounted.current || generation !== epoch.current) return true;
      preserveScroll?.();
      snapshot.current = { ...snapshot.current, messages: mergeRows(snapshot.current.messages, page.messages, true), cursor: page.cursor };
      setActivity(snapshot.current);
      return true;
    } catch (error) { if (mounted.current && generation === epoch.current) setReadError(errorMessage(error)); return false; }
    finally { if (mounted.current && generation === epoch.current) setReading(false); }
  };
  const act = async (op: AgentOperation, args: Record<string, unknown>) => {
    if (actionPending.current) return false;
    const selection = workspace.store.getState().selection;
    actionPending.current = true; setPending(true); setError('');
    try {
      const value = await workspace.call<CodexCreateResult>(op, args);
      if (!mounted.current || workspace.store.getState().selection !== selection) return false;
      if (op === 'create') {
        navigate(sessionPath(deviceId, 'codex', value.sessionId), { state: value.sent ? null : { draft, error: `会话已创建；首条消息未确认：${value.error || '请在本机核对后再发送'}` } });
      } else if (op === 'fork') {
        navigate(sessionPath(deviceId, 'codex', value.sessionId), { state: { draft, ...(value.error && { error: value.error }) } });
      } else if (op === 'release') workspace.release();
      else if (op === 'message' || op === 'steer') { setDraft(''); restoreFocus.current = true; }
      setRefresh(value => value + 1); return true;
    } catch (error) {
      if (mounted.current && workspace.store.getState().selection === selection) setError(errorMessage(error));
      return false;
    } finally { actionPending.current = false; if (mounted.current) setPending(false); }
  };
  const writable = attached && item?.writable, blocked = pending || !writable || (busy && !owned);
  const active = Boolean(activity.turnId), creating = item?.kind === 'project';
  const canTakeover = item?.operations.includes('takeover');
  const controlBlocked = !attached || pending || (busy && !owned);
  const canCompose = creating || canTakeover || item?.operations.includes('message') || Boolean(draft);
  const canSend = !blocked && Boolean(draft.trim()) && (creating || Boolean(activity.runStatus) && !readError);
  const status = attached ? creating ? writable ? '新会话将在所选项目中运行' : '写入未连接，请在 Client 启用远程操作并保存重连' : statuses[activity.runStatus || item?.runStatus || ''] || '正在读取状态' : '连接已断开';
  const hasActions = item?.operations.includes('release') || owned;
  const composer = canCompose && <div className="composer-wrapper">
    <ErrorNotice message={error} />
    <form className="codex-composer" onSubmit={event => {
      event.preventDefault();
      if (canSend) void act(creating ? 'create' : active ? 'steer' : 'message', { text: draft, ...(active && { expectedTurnId: activity.turnId }) });
    }}>
      <label className="sr-only" htmlFor="codex-message">{creating ? '新会话任务' : active ? '补充当前任务' : '发送消息'}</label>
      <textarea ref={input} id="codex-message" rows={2} value={draft} disabled={pending} onChange={event => setDraft(event.target.value)} onKeyDown={event => {
        // IME confirmation and Shift+Enter must never submit an unfinished draft.
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault(); event.currentTarget.form?.requestSubmit();
      }} placeholder={canTakeover ? '加入会话后，和 Codex 一起工作' : active ? '补充要求，调整当前任务…' : '和 Codex 一起工作'} />
      <div className="composer-actions">
        {hasActions && <Popover className="composer-menu" label="会话控制" trigger={<Icon name="plus" size={23} />}>
          <p className="menu-label">会话控制</p>
          {item?.operations.includes('release') && <button type="button" disabled={Boolean(blocked) || active || !activity.runStatus || Boolean(readError)} onClick={() => void act('release', {})}>断开网页会话</button>}
          {owned && <button type="button" disabled={pending} onClick={() => workspace.release()}>释放网页控制</button>}
        </Popover>}
        <span className={`composer-access ${writable ? 'writable' : ''}`} title={status}>{writable ? '可编辑' : '只读'}</span>
        <span className="composer-context" title={item?.project}>{item?.project}</span>
        <span className="composer-agent">Codex</span>
        {active && item?.operations.includes('stop') && <button className="stop-button icon-button" type="button" aria-label="停止执行" title="停止执行" disabled={Boolean(blocked)} onClick={() => void act('stop', { expectedTurnId: activity.turnId })}><span className="stop-square" /><span className="sr-only">停止执行</span></button>}
        {(!active || Boolean(draft.trim())) && <button className="primary send-button" aria-label={creating ? '新建并发送' : active ? '补充当前任务' : '发送消息'} title="发送（Enter）；换行（Shift + Enter）" disabled={!canSend}>
          {pending ? <span className="pending-spinner" /> : <Icon name="arrow" size={22} />}
        </button>}
      </div>
    </form>
    <div className="composer-footnote" role="status"><span className={active ? 'run-status active' : 'run-status'}>{status}</span>{busy && !owned && <span>另一个页面正在控制此会话</span>}</div>
  </div>;
  return <div className="codex-session">
    <ErrorNotice message={readError} />
    <ErrorNotice message={activity.notice} />
    {canRead && attached && <>
      {activity.cursor && <LoadOlder load={older} loading={reading} />}
      <div className="transcript" aria-live="polite">{activity.messages.map(row => <Message key={row.id} role={row.role} text={row.text} />)}</div>
      {activity.requests.map(request => <RequestCard key={request.id} request={request} disabled={Boolean(blocked)} reply={args => act('respond', args)} />)}
    </>}
    {canTakeover && <aside className="takeover-panel"><div><strong>继续此会话</strong><p>加入本机共享服务中的原会话，保留桌面的会话设置。桌面与网页须连接同一个服务。</p></div><div className="composer-actions">
      <button type="button" disabled={controlBlocked} onClick={() => void act('takeover', {})}>{pending ? '正在处理…' : '继续会话'}</button>
      {item?.operations.includes('fork') && <button type="button" disabled={controlBlocked} onClick={() => void act('fork', {})}>分叉继续</button>}
    </div></aside>}
    {composerTarget ? createPortal(composer, composerTarget) : composer}
    {!canCompose && error && <ErrorNotice message={error} />}
  </div>;
}
