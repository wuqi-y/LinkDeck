import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { CodexFileChangeSummary, CodexImage, CodexQuestionAnswer } from '../../shared/codex.ts';
import { samePath, type HistoryRow } from '../storage/jsonl.ts';
import { messageMemory, publicHookRun } from '../../shared/codex-message-metadata.ts';
import { inlineImage } from './inline-images.ts';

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

export function codexInputImages(content: unknown, recordEnd?: number): CodexImage[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap(entry => {
    const part = record(entry);
    if (part?.type === 'local_image' || part?.type === 'localImage') {
      return typeof part.path === 'string' && part.path.length <= 4096 && !/[\0\r\n]/.test(part.path) && isAbsolute(part.path) ? [{ path: part.path }] : [{}];
    }
    return part?.type === 'image' ? [inlineImage(part.image_url ?? part.url, recordEnd)] : [];
  }).slice(0, 20);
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

function parseRequestUserInputCall(payload: Record<string, unknown>, offset: number, at: number): HistoryRow | null {
  if (payload.type !== 'function_call' || payload.name !== 'request_user_input' || typeof payload.arguments !== 'string') return null;
  let parsed: unknown;
  try { parsed = JSON.parse(payload.arguments); } catch { return null; }
  const args = record(parsed);
  if (!args || !Array.isArray(args.questions)) return null;
  const qa: CodexQuestionAnswer[] = [];
  for (const rawQ of args.questions.slice(0, 20)) {
    const q = record(rawQ);
    if (!q || typeof q.question !== 'string' || !q.question.trim()) continue;
    const options = Array.isArray(q.options)
      ? q.options.map(record).filter((o): o is Record<string, unknown> => Boolean(o && typeof o.label === 'string')).map(o => ({
        label: String(o.label).slice(0, 2000),
        ...(typeof o.description === 'string' && o.description && { description: o.description.slice(0, 2000) }),
      }))
      : undefined;
    qa.push({
      ...(typeof q.id === 'string' && q.id && { id: q.id.slice(0, 200) }),
      ...(typeof q.header === 'string' && q.header && { header: q.header.slice(0, 200) }),
      question: q.question.slice(0, 8000),
      ...(options?.length && { options }),
    });
  }
  if (!qa.length) return null;
  const meta = record(payload.internal_chat_message_metadata_passthrough);
  const turnId = typeof meta?.turn_id === 'string' && meta.turn_id ? meta.turn_id.slice(0, 200) : undefined;
  const callId = typeof payload.call_id === 'string' ? payload.call_id.slice(0, 200) : typeof payload.id === 'string' ? payload.id.slice(0, 200) : '';
  return {
    offset,
    role: '提问',
    kind: 'userInput',
    text: qa.map(q => q.question).join('\n').slice(0, 4000),
    qa,
    ...(callId && { callId }),
    ...(turnId && { turnId }),
    ...(Number.isFinite(at) && { at }),
  };
}

function parseRequestUserInputOutput(payload: Record<string, unknown>, offset: number, at: number): HistoryRow | null {
  if (payload.type !== 'function_call_output' || typeof payload.output !== 'string' || !payload.output.includes('"answers"')) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(payload.output); } catch { return null; }
  const obj = record(parsed), rawAnswers = record(obj?.answers);
  if (!rawAnswers) return null;
  const answers: Record<string, string[]> = {};
  for (const [key, val] of Object.entries(rawAnswers).slice(0, 20)) {
    const entry = record(val);
    if (entry && Array.isArray(entry.answers)) {
      answers[key.slice(0, 200)] = entry.answers.filter((a): a is string => typeof a === 'string').map(a => a.slice(0, 8000));
    } else if (Array.isArray(val)) {
      answers[key.slice(0, 200)] = val.filter((a): a is string => typeof a === 'string').map(a => a.slice(0, 8000));
    }
  }
  const callId = typeof payload.call_id === 'string' ? payload.call_id.slice(0, 200) : '';
  if (!callId) return null;
  const meta = record(payload.internal_chat_message_metadata_passthrough);
  const turnId = typeof meta?.turn_id === 'string' && meta.turn_id ? meta.turn_id.slice(0, 200) : undefined;
  return {
    offset,
    role: '回答',
    kind: 'userInputAnswer',
    text: '',
    answers,
    callId,
    ...(turnId && { turnId }),
    ...(Number.isFinite(at) && { at }),
  };
}

// Only user-visible events are exported. response_item/turn_context/session_meta
// can contain injected instructions, encrypted reasoning and account metadata.
export function codexRow(value: unknown, offset: number, mode: 'legacy' | 'paginated' = 'paginated', cwd?: string, recordEnd?: number): HistoryRow | null {
  const event = record(value), payload = record(event?.payload);
  if (!event || !payload) return null;
  const at = typeof event.timestamp === 'string' ? Date.parse(event.timestamp) : NaN;
  if (mode === 'paginated' && event.type === 'response_item') {
    return parseRequestUserInputCall(payload, offset, at) || parseRequestUserInputOutput(payload, offset, at);
  }
  if (event.type !== 'event_msg') return null;
  const hookRun = payload.type === 'hook_completed' || payload.type === 'hook_started' ? publicHookRun(payload.run) : undefined;
  if (hookRun && typeof payload.turn_id === 'string') return { offset, role: '钩子', kind: 'tool', text: '', turnId: payload.turn_id, hookRun };
  const turnId = mode === 'paginated' && typeof payload.turn_id === 'string' && payload.turn_id ? payload.turn_id.slice(0, 200) : undefined;
  let role = '', text = '', phase: 'commentary' | 'final_answer' | undefined;
  let memoryValue: unknown;
  let images: CodexImage[] = [];
  if (mode === 'legacy' && payload.type === 'user_message' && typeof payload.message === 'string') {
    role = '你'; text = payload.message;
    const local = Array.isArray(payload.local_images) ? payload.local_images : [];
    const embedded = Array.isArray(payload.images) ? payload.images : [];
    images = codexInputImages([
      ...local.slice(0, 20).map(path => ({ type: 'local_image', path })),
      ...embedded.slice(0, 20).map(url => ({ type: 'image', url })),
    ], recordEnd);
  }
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
    if (item.type === 'UserMessage') { role = '你'; text = visibleText(item.content); images = codexInputImages(item.content, recordEnd); }
    else if (item.type === 'AgentMessage' && item.phase !== 'analysis') {
      role = 'Codex';
      text = visibleText(item.content);
      memoryValue = item.memory_citation;
      if (item.phase === 'commentary' || item.phase === 'final_answer') phase = item.phase;
    } else if (item.type === 'Reasoning' && Array.isArray(item.summary)) {
      const summary = item.summary.filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join('\n\n');
      if (summary) { role = '思考'; text = summary; }
    } else if (item.type === 'CommandExecution') {
      role = '命令';
      text = [item.command, item.aggregated_output].filter(v => typeof v === 'string').join('\n');
    } else if (item.type === 'Plan' && typeof item.text === 'string') {
      return {
        offset,
        role: '计划',
        kind: 'plan',
        text: item.text.length > 64_000 ? item.text.slice(0, 64_000) + '\n[内容过长，请在 Codex 桌面端查看完整记录]' : item.text,
        ...(turnId && { turnId }),
        ...(Number.isFinite(at) && { at }),
      };
    } else if (item.type === 'ContextCompaction') { role = '系统'; text = '上下文已自动压缩'; }
  }
  if (!role || (!text && !images.length)) return null;
  const memory = role === 'Codex' ? messageMemory(text, memoryValue) : undefined;
  text = memory?.text ?? text;
  return {
    offset,
    role,
    text: text.length > 64_000 ? text.slice(0, 64_000) + '\n[内容过长，请在 Codex 桌面端查看完整记录]' : text,
    ...(images.length && { images }),
    ...(turnId && { turnId }),
    ...(phase && { phase }),
    ...(memory?.memoryCitation && { memoryCitation: memory.memoryCitation }),
    ...(Number.isFinite(at) && { at }),
  };
}
