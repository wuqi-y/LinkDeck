import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { CodexFileChangeSummary } from '../../shared/codex.ts';
import { samePath, type HistoryRow } from '../storage/jsonl.ts';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function visibleText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content.flatMap(part => {
    const value = record(part);
    return value && ['text', 'Text'].includes(String(value.type)) && typeof value.text === 'string' ? [value.text] : [];
  }).join('\n');
}

export function countLines(text: string): number {
  if (!text) return 0;
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (!trimmed) return text.includes('\n') ? 1 : 0;
  let lines = 1;
  for (let i = 0; i < trimmed.length; i++) if (trimmed.charCodeAt(i) === 10) lines++;
  return lines;
}

export function diffStats(diff: string): { additions: number; deletions: number } {
  let additions = 0, deletions = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions++;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
  }
  return { additions, deletions };
}

export function syntheticDiff(content: string, prefix: '+' | '-', limit = 4000): string {
  const n = countLines(content);
  if (!n) return '';
  const header = prefix === '+' ? `@@ -0,0 +1,${n} @@` : `@@ -1,${n} +0,0 @@`;
  const trimmed = content.endsWith('\n') ? content.slice(0, -1) : content;
  const lines = [header, ...trimmed.split('\n').map(line => prefix + line)];
  const full = lines.join('\n');
  if (full.length <= limit) return full;
  return full.slice(0, limit) + '\n[显示已截断，请在本机查看完整内容]';
}

export function relativeToProject(filePath: string, cwd?: string): string {
  if (!cwd || !filePath || !isAbsolute(filePath)) return filePath;
  const base = resolve(cwd);
  const target = resolve(filePath);
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (!samePath(target.slice(0, prefix.length), prefix)) return filePath;
  const rel = relative(base, target);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return filePath;
  return rel.replaceAll('\\', '/');
}

function parseFileChanges(rawChanges: unknown, cwd?: string): CodexFileChangeSummary[] {
  const entries: { rawPath: string; entry: Record<string, unknown> }[] = [];
  if (Array.isArray(rawChanges)) {
    for (const item of rawChanges.slice(0, 30)) {
      const entry = record(item);
      if (entry && typeof entry.path === 'string') entries.push({ rawPath: entry.path, entry });
    }
  } else {
    const map = record(rawChanges);
    if (map) {
      for (const [rawPath, rawEntry] of Object.entries(map).slice(0, 30)) {
        const entry = record(rawEntry);
        if (entry) entries.push({ rawPath, entry });
      }
    }
  }
  const changes: CodexFileChangeSummary[] = [];
  for (const { rawPath, entry } of entries) {
    const kindObj = record(entry.kind);
    const kind = typeof entry.type === 'string' ? entry.type : typeof entry.kind === 'string' ? entry.kind : kindObj && typeof kindObj.type === 'string' ? kindObj.type : '';
    const chosen = typeof entry.move_path === 'string' && entry.move_path ? entry.move_path : rawPath;
    const path = relativeToProject(chosen, cwd);
    if (!path) continue;
    let additions = 0;
    let deletions = 0;
    let diff: string;
    if (kind === 'add' && typeof entry.content === 'string') {
      additions = countLines(entry.content);
      diff = syntheticDiff(entry.content, '+', 4000);
    } else if (kind === 'delete' && typeof entry.content === 'string') {
      deletions = countLines(entry.content);
      diff = syntheticDiff(entry.content, '-', 4000);
    } else {
      const rawDiff = typeof entry.unified_diff === 'string' ? entry.unified_diff : typeof entry.diff === 'string' ? entry.diff : '';
      const stats = diffStats(rawDiff);
      additions = stats.additions;
      deletions = stats.deletions;
      if (additions === 0 && deletions === 0 && rawDiff.length > 0 && !/^@@ /m.test(rawDiff)) {
        if (kind === 'add') { additions = countLines(rawDiff); diff = syntheticDiff(rawDiff, '+', 4000); }
        else if (kind === 'delete') { deletions = countLines(rawDiff); diff = syntheticDiff(rawDiff, '-', 4000); }
        else diff = rawDiff.length > 4000 ? rawDiff.slice(0, 4000) + '\n[显示已截断，请在本机查看完整内容]' : rawDiff;
      } else {
        diff = rawDiff.length > 4000 ? rawDiff.slice(0, 4000) + '\n[显示已截断，请在本机查看完整内容]' : rawDiff;
      }
    }
    changes.push({ path, ...(kind && { kind }), diff, additions, deletions });
  }
  return changes;
}

// Only user-visible events are exported. response_item/turn_context/session_meta
// can contain injected instructions, encrypted reasoning and account metadata.
export function codexRow(value: unknown, offset: number, mode: 'legacy' | 'paginated' = 'paginated', cwd?: string): HistoryRow | null {
  const event = record(value), payload = record(event?.payload);
  if (event?.type !== 'event_msg' || !payload) return null;
  const at = typeof event.timestamp === 'string' ? Date.parse(event.timestamp) : NaN;
  const turnId = mode === 'paginated' && typeof payload.turn_id === 'string' && payload.turn_id ? payload.turn_id.slice(0, 200) : undefined;
  let role = '', text = '', phase: 'commentary' | 'final_answer' | undefined;
  if (mode === 'legacy' && payload.type === 'user_message' && typeof payload.message === 'string') { role = '你'; text = payload.message; }
  else if (mode === 'legacy' && payload.type === 'agent_message' && typeof payload.message === 'string') { role = 'Codex'; text = payload.message; }
  else if (mode === 'paginated' && payload.type === 'item_completed') {
    const item = record(payload.item);
    if (!item) return null;
    if (item.type === 'FileChange') {
      if (typeof item.status === 'string' && ['declined', 'failed', 'cancelled'].includes(item.status)) return null;
      const changes = parseFileChanges(item.changes, cwd);
      if (!changes.length) return null;
      return {
        offset,
        role: '文件修改',
        kind: 'fileChange',
        text: changes.map(c => c.path).join('\n').slice(0, 4000),
        changes,
        ...(turnId && { turnId }),
        ...(Number.isFinite(at) && { at }),
      };
    }
    if (item.type === 'UserMessage') { role = '你'; text = visibleText(item.content); }
    else if (item.type === 'AgentMessage' && item.phase !== 'analysis') {
      role = 'Codex';
      text = visibleText(item.content);
      if (item.phase === 'commentary' || item.phase === 'final_answer') phase = item.phase;
    } else if (item.type === 'Reasoning' && Array.isArray(item.summary)) {
      const summary = item.summary.filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join('\n\n');
      if (summary) { role = '思考'; text = summary; }
    } else if (item.type === 'CommandExecution') {
      role = '命令';
      text = [item.command, item.aggregated_output].filter(v => typeof v === 'string').join('\n');
    } else if (item.type === 'Plan' && typeof item.text === 'string') { role = '计划'; text = item.text; }
    else if (item.type === 'ContextCompaction') { role = '系统'; text = '上下文已自动压缩'; }
  }
  if (!role || !text) return null;
  return {
    offset,
    role,
    text: text.length > 64_000 ? text.slice(0, 64_000) + '\n[内容过长，请在 Codex 桌面端查看完整记录]' : text,
    ...(turnId && { turnId }),
    ...(phase && { phase }),
    ...(Number.isFinite(at) && { at }),
  };
}
