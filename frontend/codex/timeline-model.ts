import type { CodexCommandAction, CodexItemKind, CodexMessage, CodexTurnInfo } from '../../shared/codex.ts';

/**
 * Pure transcript model mirroring the Codex App: rows split into turns, tool
 * rows grouped into collapsible runs, and finished work folded behind a
 * "用时" toggle once the final answer has started.
 */

export type Entry =
  | { type: 'row'; id: string; row: CodexMessage }
  | { type: 'group'; id: string; rows: CodexMessage[] };

export interface TurnFileEdit {
  path: string;
  dir: string;
  name: string;
  kind: string;
  additions: number;
  deletions: number;
  diff: string;
}

export function stripCitationTokens(text: string): string {
  return text.replace(/\s*\uE200[^\uE201]*\uE201/g, '');
}

export interface TurnView {
  id: string;
  /** Leading user messages. */
  lead: CodexMessage[];
  /** Everything between the user's message and the final answer, grouped. */
  work: Entry[];
  final: CodexMessage | null;
  plan: CodexMessage | null;
  edits: TurnFileEdit[];
  running: boolean;
  stopped: boolean;
  /** Work is folded behind the elapsed-time toggle. */
  folded: boolean;
  /** Live reasoning heading while the turn's latest item is a streaming thought ('' before any heading). */
  thinking: string | null;
  startedAt?: number;
  completedAt?: number;
}

const legacyKinds: Record<string, CodexItemKind> = {
  你: 'user', user: 'user', 思考: 'reasoning', 文件修改: 'fileChange', 命令: 'command', 终端: 'command',
  计划: 'plan', 工具: 'tool', 系统: 'compaction', 搜索: 'webSearch', 图像: 'imageView', 提问: 'userInput', 回答: 'userInputAnswer',
};
export function rowKind(row: CodexMessage): CodexItemKind {
  return row.kind || legacyKinds[row.role] || 'assistant';
}

const groupable = new Set<CodexItemKind>(['command', 'fileChange', 'tool', 'webSearch']);
export const isGroupable = (row: CodexMessage) => groupable.has(rowKind(row));
const running = (row: CodexMessage) => row.status === 'inProgress';

export function isExploration(actions?: CodexCommandAction[]) {
  return Boolean(actions?.length) && actions!.every(a => a.type === 'read' || a.type === 'listFiles' || a.type === 'search');
}

/** `…/skills/<name>/SKILL.md` (Codex, agents and plugin skill roots): reading it loads a tool. */
export function skillName(path?: string) {
  const parts = (path || '').split('/').filter(Boolean);
  if (parts.length < 3 || parts.at(-1)!.toLowerCase() !== 'skill.md') return null;
  const root = parts.map(part => part.toLowerCase()).lastIndexOf('skills');
  return root >= 0 && root < parts.length - 2 ? parts.at(-2)! : null;
}
const skillRead = (action: CodexCommandAction) => action.type === 'read' && skillName(action.path || action.name) !== null;

function visible(row: CodexMessage) {
  const kind = rowKind(row);
  // A streaming thought feeds the live status; a finished one folds behind "已思考".
  if (kind === 'reasoning') return running(row) || Boolean(row.text.trim());
  if (kind === 'userInput') return Boolean(row.qa?.length);
  if (kind === 'userInputAnswer') return false;
  if (kind === 'assistant' || kind === 'user') return Boolean(row.text.trim()) || Boolean(row.images?.length);
  return true;
}

function pairUserInputs(rows: CodexMessage[]): CodexMessage[] {
  const answerMap = new Map<string, Record<string, string[]>>();
  for (const row of rows) {
    if (rowKind(row) === 'userInputAnswer' && row.callId && row.answers) {
      answerMap.set(row.callId, row.answers);
    }
  }
  return rows.map(row => {
    if (rowKind(row) !== 'userInput' || !row.qa?.length) return row;
    const answers = row.callId ? answerMap.get(row.callId) : undefined;
    const qa = row.qa.map((item, idx) => {
      const vals = item.id && answers?.[item.id] ? answers[item.id] : answers ? Object.values(answers)[idx] : undefined;
      const answer = vals?.filter(Boolean).join('、') || item.answer;
      return answer ? { ...item, answer } : item;
    });
    const answered = Boolean(answers) || qa.some(item => Boolean(item.answer));
    return { ...row, qa, status: answered ? 'completed' : 'inProgress' };
  });
}
function segment(rows: CodexMessage[]) {
  const turns: { id: string; rows: CodexMessage[] }[] = [];
  for (const row of rows) {
    const current = turns.at(-1);
    const user = rowKind(row) === 'user';
    const sameTurn = current && (row.turnId
      ? current.id === row.turnId
      : !(user && current.rows.some(r => rowKind(r) !== 'user')));
    if (sameTurn) current.rows.push(row);
    else turns.push({ id: row.turnId || `local:${row.id}`, rows: [row] });
  }
  return turns;
}

/**
 * Consecutive tools form one group. A thought between two tools stays inside
 * their group (it neither ends the run nor counts toward its summary); a thought
 * before or after a run stands alone.
 */
export function groupEntries(rows: CodexMessage[]): Entry[] {
  const entries: Entry[] = [];
  let group: CodexMessage[] = [], thoughts: CodexMessage[] = [];
  const flush = () => {
    if (group.length) {
      const only = group[0];
      entries.push(group.length === 1 && !(rowKind(only) === 'fileChange' && (only.changes?.length || 0) > 1)
        ? { type: 'row', id: only.id, row: only }
        : { type: 'group', id: `group:${only.id}`, rows: group });
      group = [];
    }
    for (const row of thoughts) entries.push({ type: 'row', id: row.id, row });
    thoughts = [];
  };
  for (const row of rows) {
    const kind = rowKind(row);
    if (groupable.has(kind)) { group.push(...thoughts, row); thoughts = []; continue; }
    if (kind === 'reasoning' && group.length) { thoughts.push(row); continue; }
    flush();
    entries.push({ type: 'row', id: row.id, row });
  }
  flush();
  return entries;
}

function finalAnswer(rows: CodexMessage[], active: boolean) {
  const last = rows.at(-1);
  if (!last || rowKind(last) !== 'assistant') return null;
  if (last.phase === 'final_answer') return last;
  // Older models omit the phase; a finished turn's closing message is its answer.
  return !active && last.phase !== 'commentary' ? last : null;
}

const MAX_EDIT_DIFF_CHARS = 120_000;

export function summarizeTurnEdits(rows: CodexMessage[]): TurnFileEdit[] {
  const map = new Map<string, { kind: string; additions: number; deletions: number; diffs: string[]; diffLen: number }>();
  for (const row of rows) {
    if (rowKind(row) !== 'fileChange' || !row.changes?.length) continue;
    if (row.status && ['declined', 'failed', 'cancelled'].includes(row.status)) continue;
    for (const change of row.changes) {
      if (!change.path) continue;
      const existing = map.get(change.path);
      const nextKind = change.kind || 'update';
      if (!existing) {
        const diffs = change.diff ? [change.diff.slice(0, MAX_EDIT_DIFF_CHARS)] : [];
        map.set(change.path, {
          kind: nextKind,
          additions: change.additions || 0,
          deletions: change.deletions || 0,
          diffs,
          diffLen: diffs[0]?.length || 0,
        });
      } else {
        existing.additions += change.additions || 0;
        existing.deletions += change.deletions || 0;
        if (nextKind === 'delete') existing.kind = 'delete';
        else if (!(existing.kind === 'add' && nextKind === 'update')) existing.kind = nextKind;
        if (change.diff && existing.diffLen < MAX_EDIT_DIFF_CHARS) {
          const remaining = MAX_EDIT_DIFF_CHARS - existing.diffLen - (existing.diffs.length ? 1 : 0);
          if (remaining > 0) {
            const slice = change.diff.slice(0, remaining);
            existing.diffs.push(slice);
            existing.diffLen += slice.length + (existing.diffs.length > 1 ? 1 : 0);
          }
        }
      }
    }
  }
  return [...map.entries()]
    .map(([path, entry]) => {
      const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
      const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
      const name = slash >= 0 ? path.slice(slash + 1) : path;
      return {
        path,
        dir,
        name,
        kind: entry.kind,
        additions: entry.additions,
        deletions: entry.deletions,
        diff: entry.diffs.join('\n'),
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function buildTurns(rows: CodexMessage[], activeTurnId: string | null, lastTurn?: CodexTurnInfo | null): TurnView[] {
  return segment(pairUserInputs(rows).filter(visible)).map(({ id, rows: allRows }) => {
    const active = Boolean(activeTurnId) && id === activeTurnId;
    const latest = allRows.at(-1);
    const thinking = active && latest && rowKind(latest) === 'reasoning' ? reasoningHeading(latest.text) : null;
    // The streaming thought is shown as the live status rather than a row.
    const turnRows = allRows.filter(row => rowKind(row) !== 'reasoning' || !(active && running(row)));
    let lead = 0;
    while (lead < turnRows.length && rowKind(turnRows[lead]) === 'user') lead++;
    const rest = turnRows.slice(lead);
    const final = finalAnswer(rest, active);
    const plan = [...allRows].reverse().find(r => rowKind(r) === 'plan' && r.text.trim()) ?? null;
    const workRows = (final ? rest.slice(0, -1) : rest).filter(r => r !== plan);
    const info = lastTurn?.id === id ? lastTurn : undefined;
    const stopped = info?.status === 'interrupted';
    const starts = allRows.map(r => r.startedAt ?? r.completedAt).filter((v): v is number => typeof v === 'number');
    const ends = allRows.map(r => r.completedAt ?? r.startedAt).filter((v): v is number => typeof v === 'number');
    const startedAt = info?.startedAt ?? (starts.length ? Math.min(...starts) : undefined);
    const completedAt = active ? undefined : info?.completedAt ?? (ends.length ? Math.max(...ends) : undefined);
    return {
      id, lead: turnRows.slice(0, lead), work: groupEntries(workRows), final, plan, edits: summarizeTurnEdits(allRows), running: active, stopped,
      folded: Boolean(final) && !stopped && workRows.length > 0, thinking,
      ...(startedAt !== undefined && { startedAt }),
      ...(completedAt !== undefined && { completedAt }),
    };
  });
}

// ---- Labels (zh-CN strings from the Codex App) ----

export function formatElapsed(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  if (h) return m ? `${h}小时 ${m}分钟` : `${h}小时`;
  if (m) return s ? `${m}分钟 ${s}秒` : `${m}分钟`;
  return `${s}秒`;
}

/** Collapsed header of a finished thought (Codex App reasoningItem). */
export function thoughtLabel(row: CodexMessage) {
  const { startedAt, completedAt } = row;
  const elapsed = startedAt !== undefined && completedAt !== undefined ? completedAt - startedAt : 0;
  return elapsed >= 1000 ? `已思考 ${formatElapsed(elapsed)}` : '已完成思考';
}

export function workedForLabel(turn: TurnView, now: number) {
  const end = turn.running ? now : turn.completedAt;
  const time = turn.startedAt !== undefined && end !== undefined && end >= turn.startedAt ? formatElapsed(end - turn.startedAt) : '';
  if (turn.stopped) return time ? `你已停止，已用时 ${time}` : '你已停止';
  if (turn.running) return time ? `处理中，已用时 ${time}` : '处理中';
  return time ? `用时 ${time}` : '已完成';
}

export type ActivityIcon = 'console' | 'book' | 'wrench' | 'search' | 'folder' | 'pencil';

function actionIcon(action: CodexCommandAction): ActivityIcon {
  if (action.type === 'read') return skillRead(action) ? 'wrench' : 'book';
  if (action.type === 'search') return 'search';
  if (action.type === 'listFiles') return 'folder';
  return 'console';
}

/** Icon of one activity row; an exploration shows its current (live) or first action. */
export function rowIcon(row: CodexMessage): ActivityIcon {
  const kind = rowKind(row);
  if (kind === 'command') {
    if (!isExploration(row.actions)) return 'console';
    return actionIcon(running(row) ? row.actions!.at(-1)! : row.actions![0]);
  }
  if (kind === 'fileChange') return 'pencil';
  if (kind === 'webSearch') return 'search';
  return 'wrench';
}

type PartKind = 'loadedTools' | 'tools' | 'files' | 'explore' | 'commands' | 'web';
interface Part { kind: PartKind; count: number; row: CodexMessage }

/** Summary parts in the Codex App order, each with the first row that produced it. */
function summaryParts(rows: CodexMessage[]) {
  const found = new Map<PartKind, { paths: Set<string>; count: number; row: CodexMessage }>();
  const add = (kind: PartKind, row: CodexMessage, path?: string) => {
    const part = found.get(kind) || { paths: new Set<string>(), count: 0, row };
    if (path) part.paths.add(path); else part.count++;
    found.set(kind, part);
  };
  for (const row of rows) {
    const kind = rowKind(row);
    if (kind === 'fileChange') {
      if (row.changes?.length) for (const change of row.changes) add('files', row, change.path);
      else add('files', row);
    } else if (kind === 'command') {
      if (!isExploration(row.actions)) { add('commands', row); continue; }
      for (const action of row.actions!) {
        if (skillRead(action)) add('loadedTools', row, action.path || action.name);
        else add('explore', row);
      }
    } else if (kind === 'webSearch') add('web', row);
    else if (kind === 'tool') add('tools', row);
  }
  const order: PartKind[] = ['loadedTools', 'tools', 'files', 'explore', 'commands', 'web'];
  return order.flatMap((kind): Part[] => {
    const part = found.get(kind);
    return part ? [{ kind, count: part.paths.size + part.count, row: part.row }] : [];
  });
}

function partLabel({ kind, count }: Part, leading: boolean) {
  const one = count === 1;
  if (kind === 'loadedTools') return one ? '加载了一个工具' : '加载了工具';
  if (kind === 'tools') return one ? '调用了一个工具' : '调用了工具';
  if (kind === 'files') return one ? '编辑了一个文件' : leading ? '编辑了文件' : '编辑了多个文件';
  if (kind === 'explore') return leading ? '已读取文件' : '读取文件';
  if (kind === 'commands') return '运行了命令';
  return '已搜索网页';
}

/**
 * Collapsed label of a finished tool group, e.g. "加载了工具读取文件运行了命令".
 * The App joins parts with the zh-CN "unit" list pattern, which has no separator.
 */
export function groupSummary(rows: CodexMessage[]) {
  return summaryParts(rows).map((part, index) => partLabel(part, index === 0)).join('') || '已完成';
}

/** The settled group header shows the icon of the row behind its first summary part. */
export function groupIcon(rows: CodexMessage[]): ActivityIcon {
  const first = summaryParts(rows)[0];
  if (!first) return 'wrench';
  if (first.kind === 'loadedTools') return 'wrench';
  if (first.kind === 'explore') {
    const action = first.row.actions?.find(a => !skillRead(a));
    return action ? actionIcon(action) : 'book';
  }
  return rowIcon(first.row);
}

const basename = (path?: string) => (path ? path.split('/').filter(Boolean).at(-1) || path : '');

function actionLine(action: CodexCommandAction, live: boolean) {
  if (action.type === 'read') {
    const skill = skillName(action.path || action.name);
    if (skill) return live ? `正在读取 ${skill} 技能` : `已读取${skill}技能`;
    return `${live ? '正在读取' : '已读取'} ${action.name || basename(action.path) || '文件'}`;
  }
  if (action.type === 'listFiles') {
    if (live) return action.path ? `正在列出 ${action.path} 中的文件` : '正在列出文件';
    return action.path ? `已列出 ${action.path} 中的文件` : '已列出的文件';
  }
  if (action.type === 'search') {
    const query = action.query ? `“${action.query}”` : '';
    if (live) return query ? (action.path ? `正在 ${action.path} 中搜索${query}` : `正在搜索${query}`) : '正在搜索文件';
    return query ? (action.path ? `已在 ${action.path} 中搜索${query}` : `已对${query}进行搜索`) : '已搜索文件';
  }
  return live ? `正在运行 ${action.command}` : `已运行 ${action.command}`;
}

export function explorationLines(row: CodexMessage) {
  return (row.actions || []).map(action => ({ action, icon: actionIcon(action), text: actionLine(action, running(row)) }));
}

/** Last **bold** or heading line of a streaming summary: what Codex is thinking about now. */
export function reasoningHeading(text: string) {
  let best = '', at = -1;
  for (const m of text.matchAll(/\*\*([^*\n]+)\*\*/g)) if (m.index! > at) { at = m.index!; best = m[1]; }
  for (const m of text.matchAll(/^#{1,6}\s+(.+)$/gm)) if (m.index! > at) { at = m.index!; best = m[1]; }
  return best.trim();
}

/** Present-tense header for the item Codex is working on (Codex App "active" header). */
export function liveLabel(row: CodexMessage) {
  const kind = rowKind(row);
  if (kind === 'command') {
    if (!isExploration(row.actions)) return row.command ? `正在运行 ${row.command}` : '正在运行命令';
    const action = row.actions!.at(-1)!;
    if (action.type === 'read') {
      const skill = skillName(action.path || action.name);
      return skill ? `正在读取 ${skill} 技能` : `正在读取 ${action.name || basename(action.path) || '文件'}`;
    }
    if (action.type === 'listFiles') return action.path ? `正在列出 ${basename(action.path)} 文件夹中的文件` : '正在列出文件';
    if (action.query) return `正在搜索 ${action.query}`;
    return action.path ? `正在搜索 ${basename(action.path)} 文件夹中的文件` : '正在搜索文件';
  }
  if (kind === 'fileChange') return '正在编辑文件';
  if (kind === 'webSearch') return row.query ? `正在搜索 ${row.query}` : '正在搜索网页';
  if (kind === 'tool') return row.toolName ? `正在调用 ${row.toolName}` : '正在调用工具';
  return '处理中';
}

export interface LiveHeader { key: string; label: string; icon: ActivityIcon | null; between: boolean }

/**
 * Header of the group that owns the live status: a streaming thought's heading
 * wins, then the running item; otherwise Codex is between tools ("处理中").
 */
export function liveHeader(rows: CodexMessage[], thinking: string | null): LiveHeader {
  if (thinking) return { key: `thinking:${thinking}`, label: thinking, icon: null, between: false };
  const current = [...rows].reverse().find(running);
  if (current) {
    const label = liveLabel(current);
    return { key: `active:${current.id}:${label}`, label, icon: rowIcon(current), between: false };
  }
  return { key: 'between', label: '处理中', icon: null, between: true };
}

/** The desktop composer prefixes attached files; show them as chips and the request as text. */
export function splitMentionedFiles(text: string) {
  if (!text.startsWith('# Files mentioned by the user:')) return { files: [] as { name: string; path: string }[], text };
  const parts = text.split(/## My request(?: for Codex)?:\n?/);
  if (parts.length < 2) return { files: [], text };
  const files = [...parts[0].matchAll(/^## (.+?): (\/.+?)(?: \(lines? [^)]*\))?$/gm)].map(m => ({ name: m[1], path: m[2] }));
  return { files, text: parts.at(-1)!.trim() };
}
