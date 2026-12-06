import { useEffect, useRef, useState } from 'react';
import { FileViewer } from './FileViewer.tsx';
import { Link, useParams } from 'react-router';
import { useWorkspace, useWorkspaceState } from '../state/context.tsx';
import { emptyHistory, mergeHistory } from '../state/history.ts';
import { errorMessage } from '../../shared/agents.ts';
import { Message } from './Message.tsx';
import { CodexSession } from './CodexSession.tsx';
import { ErrorNotice } from './ErrorNotice.tsx';
import { LoadOlder } from './LoadOlder.tsx';
import { useConversationScroll } from '../ui/conversation-scroll.ts';
import { useMedia } from '../ui/preferences.ts';
import { useClipboard } from '../ui/clipboard.ts';
import { Icon } from './Icon.tsx';
import { Popover } from './Popover.tsx';
import { sessionPath } from './Directory.tsx';

export function Conversation() {
  const { deviceId, provider, sessionId } = useParams();
  const workspace = useWorkspace();
  const content = useRef<HTMLDivElement>(null);
  const { preserveScroll, awayFromBottom, scrollToBottom } = useConversationScroll(content, `${deviceId}/${provider}/${sessionId}`);
  const [composerTarget, setComposerTarget] = useState<HTMLDivElement | null>(null);
  const wide = useMedia('(min-width: 1200px)');
  const [infoOpen, setInfoOpen] = useState(wide);
  const infoButton = useRef<HTMLButtonElement>(null);
  const { copy, copied, error: copyError } = useClipboard();
  useEffect(() => { setInfoOpen(wide); }, [wide]);
  useEffect(() => {
    if (!infoOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('.popover-trigger[aria-expanded=true], dialog[open]')) {
        setInfoOpen(false); infoButton.current?.focus();
      }
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [infoOpen]);
  const devices = useWorkspaceState(s => s.devices);
  const attached = useWorkspaceState(s => s.attached);
  const device = devices.find(d => d.id === deviceId);
  const agent = device?.agents.find(a => a.id === provider);
  const item = agent?.items.find(s => s.id === sessionId);
  const project = agent?.items.find(entry => entry.kind === 'project' && (item?.projectId ? entry.projectId === item.projectId : entry.project === item?.project));
  const [history, setHistory] = useState(emptyHistory);
  const snapshot = useRef(emptyHistory);
  const { messages, before } = history;
  const requestRevision = useRef(0);
  const updateHistory = (value: unknown, older = false) => {
    snapshot.current = mergeHistory(snapshot.current, value, older);
    setHistory(snapshot.current);
  };
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (deviceId && provider && sessionId) workspace.select({ deviceId, provider, sessionId });
    return () => workspace.select(null);
  }, [workspace, deviceId, provider, sessionId]);
  useEffect(() => {
    // Revocation/disconnect clears rendered history as well as pending requests.
    snapshot.current = emptyHistory; setHistory(emptyHistory);
    requestRevision.current++; setError(''); setReading(false);
  }, [deviceId, provider, sessionId, attached, item?.operations.includes('history')]);
  useEffect(() => {
    if (!attached || !item?.operations.includes('history')) return;
    let active = true, timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const revision = requestRevision.current;
        const page = await workspace.call('history', { ...(snapshot.current.version && { version: snapshot.current.version }) });
        if (!active || revision !== requestRevision.current) return;
        updateHistory(page);
        setError('');
      } catch (error) { if (active) setError(errorMessage(error)); }
      finally { if (active) timer = setTimeout(() => void refresh(), 3000); }
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [workspace, attached, deviceId, provider, sessionId, item?.operations.includes('history')]);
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
    } catch (error) { if (workspace.store.getState().selection === selection) setError(errorMessage(error)); return false; }
    finally { setReading(false); }
  };
  const title = item?.kind === 'project' ? '新聊天' : item?.title || '等待共享会话';
  const capability = item?.kind === 'project' ? '在所选项目下创建 Codex 会话。' : item?.writable ? '已连接 · 可继续对话' : item?.operations.includes('takeover') ? '已保存的会话记录 · 接管后可继续对话' : '此入口提供已保存的会话记录。请在 Client 启用远程操作。';
  return <section className="conversation">
    <header className="conversation-header"><div className="conversation-title"><Icon name="folder" /><h1 title={title}>{title}</h1></div><div className="conversation-toolbar">
      <Popover label="更多会话操作" trigger={<span className="ellipsis" aria-hidden="true">···</span>}>
        <button onClick={() => void copy(window.location.href, '会话链接已复制')}><Icon name="copy" />复制会话链接</button>
        {project && deviceId && provider && <Link to={sessionPath(deviceId, provider, project.id)}><Icon name="compose" />在此项目新建聊天</Link>}
      </Popover>
      <button ref={infoButton} className={`icon-button ${infoOpen ? 'selected' : ''}`} aria-label="会话信息" aria-expanded={infoOpen} aria-controls="conversation-details" title="会话信息" onClick={() => setInfoOpen(value => !value)}><Icon name="sliders" /></button>
    </div></header>
    {(copied || copyError) && <p className={`conversation-feedback ${copyError ? 'error' : ''}`} role={copyError ? 'alert' : 'status'}>{copyError || copied}</p>}
    <div className={`conversation-layout ${infoOpen ? 'details-open' : ''}`}>
      <div className="conversation-stage">
        <div className="conversation-scroll" tabIndex={0} aria-label="聊天消息">
          <div ref={content} className="conversation-content">
            {!item && <p className="empty-conversation">会话尚未共享或设备已离线。可以返回目录选择其他会话。</p>}
            {item && !item.writable && !item.operations.includes('takeover') && <p className="capability-note">{capability}</p>}
            <ErrorNotice message={error} />
            {attached && before !== null && <LoadOlder load={older} loading={reading} />}
            <div className="transcript" aria-live="polite">{attached && item?.operations.includes('history') && messages.map(row => <Message key={row.offset} role={row.role} text={row.text} />)}</div>
            {attached && item?.operations.includes('history') && !messages.length && !error && <p className="empty-conversation">此会话暂无可展示的记录。</p>}
            {item?.kind === 'project' && <div className="new-conversation"><Icon name="folder" size={30} /><h2>{item.project}</h2><p>和 Codex 一起工作</p></div>}
            {provider === 'codex' && deviceId && sessionId && <CodexSession key={`${deviceId}/${sessionId}`} item={item} attached={attached} deviceId={deviceId} sessionId={sessionId} preserveScroll={preserveScroll} composerTarget={composerTarget} />}
          </div>
        </div>
        <div className="composer-dock">
          {awayFromBottom && <button className="scroll-to-bottom icon-button" aria-label="回到最新消息" title="回到最新消息" onClick={scrollToBottom}><Icon name="arrow" style={{ transform: 'rotate(180deg)' }} /></button>}
          <div className="composer-slot" ref={setComposerTarget} />
        </div>
      </div>
      {infoOpen && <aside id="conversation-details" className="conversation-details" aria-label="会话信息">
        <header><span>会话信息</span><button className="icon-button" aria-label="关闭会话信息" onClick={() => setInfoOpen(false)}><Icon name="close" size={18} /></button></header>
        <div className="detail-project"><Icon name="folder" /><span>{item?.project || '工作空间'}</span></div>
        <div className="detail-section"><h2>连接</h2><dl><div><dt>设备</dt><dd>{device?.name || '离线'}</dd></div><div><dt>Agent</dt><dd>{agent?.name || provider}</dd></div><div><dt>状态</dt><dd>{attached ? '已连接' : '未连接'}</dd></div></dl><p className="capability-note">{capability}</p></div>
        {attached && item?.operations.includes('file') && <div className="detail-section"><h2>项目文件</h2><FileViewer key={`${deviceId}/${provider}/${sessionId}`} /></div>}
        {agent?.detail && <details className="connection-detail"><summary>连接详情</summary><p>{agent.detail}</p></details>}
      </aside>}
    </div>
  </section>;
}
