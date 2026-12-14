import { object } from '../../shared/agents.ts';
import type { CodexFileChangeSummary, CodexImage, CodexQuestionAnswer } from '../../shared/codex.ts';
export interface Message {
  offset: number;
  role: string;
  text: string;
  at?: number;
  kind?: string;
  turnId?: string;
  phase?: 'commentary' | 'final_answer';
  changes?: CodexFileChangeSummary[];
  callId?: string;
  qa?: CodexQuestionAnswer[];
  answers?: Record<string, string[]>;
  images?: CodexImage[];
  memoryCitation?: import('../../shared/codex.ts').CodexMemoryCitation;
  hookRun?: import('../../shared/codex.ts').CodexHookRun;
}
export interface History { messages: Message[]; before: number | null; end: number; version: string }
export const emptyHistory: History = { messages: [], before: null, end: 0, version: '' };
function replaced(previous: string, next: string) {
  if (!previous) return false;
  const [inode, size] = previous.split(':'), [nextInode, nextSize] = next.split(':');
  return inode !== nextInode || Number(nextSize) < Number(size) || (size === nextSize && previous !== next);
}
export function mergeHistory(current: History, value: unknown, older = false): History {
  const page = object(value);
  if (page.unchanged === true) return current;
  if (!Array.isArray(page.messages) || typeof page.version !== 'string' || !Number.isSafeInteger(page.end)
    || (page.before !== null && (!Number.isSafeInteger(page.before) || Number(page.before) < 1))) throw new Error('历史分页格式无效');
  const rows = page.messages.map(entry => {
    const row = object(entry);
    if (!Number.isSafeInteger(row.offset) || Number(row.offset) < 0 || typeof row.role !== 'string' || typeof row.text !== 'string') throw new Error('历史记录格式无效');
    return row as unknown as Message;
  });
  if (older && (replaced(current.version, page.version) || page.end !== current.before)) throw new Error('会话记录已变化，请刷新后重新加载历史');
  const reset = replaced(current.version, page.version) || Number(page.before) > current.end;
  const messages = new Map<number, Message>((reset ? [] : current.messages).map(row => [row.offset, row]));
  if (!older) for (const offset of messages.keys()) if (offset >= Number(page.before)) messages.delete(offset);
  for (const row of rows) messages.set(row.offset, row);
  return {
    messages: [...messages.values()].sort((a, b) => a.offset - b.offset),
    before: older || !current.version || reset ? page.before as number | null : current.before,
    end: older ? current.end : page.end as number,
    version: older ? current.version : page.version,
  };
}
