import { useId, useState } from 'react';
import type { CodexHookRun, CodexMessage } from '../../shared/codex.ts';
import { messageMemory } from '../../shared/codex-message-metadata.ts';
import { Icon } from '../components/Icon.tsx';
import { Modal } from '../components/Modal.tsx';
import { Popover } from '../components/Popover.tsx';

export type ForkMessage = (turnId: string) => Promise<unknown>;

export function MessageActions({ row, completedAt, hooks, onFork, forkDisabled }: {
  row: CodexMessage; completedAt?: number; hooks: CodexHookRun[]; onFork?: ForkMessage; forkDisabled?: boolean;
}) {
  const [detail, setDetail] = useState<'memory' | 'hooks' | null>(null);
  const titleId = useId();
  const memory = messageMemory(row.text, row.memoryCitation).memoryCitation;
  const timestamp = row.completedAt ?? completedAt;
  const statusNames: Record<string, string> = { running: '运行中', completed: '已完成', failed: '失败', blocked: '已阻止', stopped: '已停止' };
  return <>
    <Popover label="更多消息操作" trigger={<Icon name="more" size={16} />} className="cx-message-menu">
      <button type="button" disabled={!onFork || !row.turnId || forkDisabled} onClick={() => { if (row.turnId) void onFork?.(row.turnId); }}>
        <Icon name="branch" size={16} />分支到新聊天
      </button>
      <button type="button" onClick={() => setDetail('hooks')}><Icon name="wrench" size={16} />钩子统计信息</button>
      {memory && <button type="button" onClick={() => setDetail('memory')}><Icon name="book" size={16} />{memory.entries.length} 条记忆引用</button>}
    </Popover>
    {timestamp !== undefined && <time dateTime={new Date(timestamp).toISOString()} title={new Date(timestamp).toLocaleString('zh-CN')}>
      {new Date(timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}
    </time>}
    <Modal open={detail !== null} onClose={() => setDetail(null)} labelledBy={titleId} className="cx-message-details">
      <div className="ld-modal-head"><h2 id={titleId}>{detail === 'memory' ? '记忆引用' : '钩子统计信息'}</h2>
        <button type="button" className="icon-button" aria-label="关闭" onClick={() => setDetail(null)}><Icon name="close" /></button>
      </div>
      {detail === 'memory' ? <ul className="cx-memory-list">{memory?.entries.map((entry, index) => <li key={index}>
        <code>{entry.path} · 第 {entry.lineStart}{entry.lineEnd === entry.lineStart ? '' : '–' + entry.lineEnd} 行</code>
        {entry.note && <p>{entry.note}</p>}
      </li>)}</ul> : hooks.length ? <table className="cx-hook-table">
        <thead><tr><th>事件</th><th>状态</th><th>耗时</th></tr></thead>
        <tbody>{hooks.map(run => <tr key={run.id}><td>{run.eventName}</td><td>{statusNames[run.status] || run.status}</td><td>{run.durationMs === undefined ? '未记录' : run.durationMs + ' ms'}</td></tr>)}</tbody>
      </table> : <p>此轮会话没有可用的钩子执行记录。</p>}
    </Modal>
  </>;
}
