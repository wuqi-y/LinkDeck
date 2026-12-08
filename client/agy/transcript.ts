import type { AskQuestionEntry, AskQuestionOption, ConversationRow, DisplayCall, PlanItem } from '../../shared/conversation.ts';
import type { ToolCall, TranscriptRecord } from './types.ts';
import { AGY_IMAGE_NAME, AGY_IMAGE_PREFIX } from '../../shared/agy.ts';
import { isImageMime, MAX_ATTACHMENTS } from '../../shared/attachments.ts';
// Publish visible conversation and execution details. Planner thinking, editor
// context and system instructions are not part of the displayed conversation.
export function excerpt(text: string, limit = 64000) {
  return text.length > limit ? text.slice(0, limit) + '\n…（内容已截短）' : text;
}

export function argument(args: Record<string, unknown> | undefined, key: string) {
  const value = args?.[key];
  if (typeof value !== 'string') return '';
  // Some transcript versions serialize each argument as a JSON string.
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return String(JSON.parse(value)); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  }
  return value;
}

export function parsePlan(value: unknown): PlanItem[] | undefined {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); }
    catch (error) { if (error instanceof SyntaxError) return; throw error; }
  }
  if (!Array.isArray(value)) return;
  const statuses = new Set(['pending', 'in_progress', 'done', 'skipped', 'failed']);
  const plan = value.filter(item => typeof item?.title === 'string' && item.title.trim())
    .slice(0, 100).map(item => ({ title: excerpt(item.title.trim(), 1000), status: statuses.has(item.status) ? item.status : 'pending' }));
  return plan.length ? plan : undefined;
}

export function parseAskQuestions(value: unknown): AskQuestionEntry[] | undefined {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); }
    catch (error) { if (error instanceof SyntaxError) return; throw error; }
  }
  if (!Array.isArray(value)) return;
  const entries: AskQuestionEntry[] = [];
  for (const raw of value.slice(0, 20)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.question !== 'string' || !entry.question.trim()) continue;
    const rawOptions = Array.isArray(entry.options) ? entry.options : [];
    const options: AskQuestionOption[] = rawOptions.slice(0, 50).flatMap((opt, idx) => {
      if (typeof opt === 'string') return [{ id: opt, text: excerpt(opt, 2000) }];
      if (opt && typeof opt === 'object' && !Array.isArray(opt)) {
        const o = opt as Record<string, unknown>;
        const text = typeof o.text === 'string' ? o.text : typeof o.label === 'string' ? o.label : '';
        if (!text) return [];
        const id = typeof o.id === 'string' && o.id ? o.id : String(idx);
        return [{ id: id.slice(0, 500), text: excerpt(text, 2000) }];
      }
      return [];
    });
    const selectedOptionIds = Array.isArray(entry.selectedOptionIds)
      ? entry.selectedOptionIds.filter((v): v is string => typeof v === 'string').slice(0, 50).map(v => v.slice(0, 500))
      : undefined;
    entries.push({
      question: excerpt(entry.question.trim(), 8000),
      options,
      ...(entry.isMultiSelect === true && { isMultiSelect: true }),
      ...(selectedOptionIds?.length && { selectedOptionIds }),
      ...(typeof entry.writeInResponse === 'string' && entry.writeInResponse && { writeInResponse: excerpt(entry.writeInResponse, 16000) }),
      ...(entry.skipped === true && { skipped: true }),
    });
  }
  return entries.length ? entries : undefined;
}

// This allowlist is shared by saved transcripts and live trajectory projections.
// Tool arguments also contain prompts, credentials and file bodies, so never forward them whole.
export function displayCall(tool: ToolCall, args = tool.args): DisplayCall {
  const name = excerpt(String(tool.name || '工具调用'), 128);
  const command = argument(args, 'CommandLine');
  const path = argument(args, 'Path');
  const plan = name === 'update_steps' ? parsePlan(args?.steps) : undefined;
  const focus = name === 'update_focus' ? argument(args, 'focus') : '';
  const questions = name === 'ask_question' ? parseAskQuestions(args?.questions) : undefined;
  return {
    name,
    title: excerpt(argument(args, 'toolSummary') || path.split(/[\\/]/).pop() || (questions ? `${questions.length} 个问题` : name), 220),
    ...(command && { command: excerpt(command, 16384) }),
    ...(path && { path: excerpt(path, 4096) }),
    ...(plan && { plan }),
    ...(focus && { focus: excerpt(focus, 1000) }),
    ...(questions && { questions }),
  };
}

function userImages(media: TranscriptRecord['media'], id?: string) {
  if (!id || !Array.isArray(media)) return [];
  const images = new Set<string>();
  for (const item of media) {
    if (!item?.mime_type || !isImageMime(item.mime_type) || typeof item.uri !== 'string') continue;
    const [name, folder, parent, root] = item.uri.split(/[\\/]/).reverse();
    if (!AGY_IMAGE_NAME.test(name)) continue;
    // Native saves can retain a temporary URI even after copying the attachment
    // into the turn's conversation directory. Only that local copy is shared.
    const saved = folder === '.user_uploaded' && parent?.toLowerCase() === id.toLowerCase() && root === 'brain';
    const temporary = folder === 'tempmediaStorage' && parent === 'brain';
    if (saved || temporary) images.add(AGY_IMAGE_PREFIX + name);
    if (images.size === MAX_ATTACHMENTS) break;
  }
  return [...images];
}

export function transcriptRow(input: unknown, offset: number, id?: string): ConversationRow | undefined | '' | 0 {
  const row = input as TranscriptRecord;
  const body = typeof row.content === 'string' ? row.content.trim() : '';
  const base = { offset, index: row.step_index, at: Date.parse(row.created_at || '') || undefined };
  switch (row.type) {
    case 'USER_INPUT': {
      const text = (body.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1] ?? body.split('<ADDITIONAL_METADATA>')[0]).trim();
      const images = userImages(row.media, id);
      return (text || images.length) && { ...base, role: '你', text: excerpt(text), ...(images.length && { images }) };
    }
    case 'PLANNER_RESPONSE': {
      const calls = (row.tool_calls || []).map(tool => displayCall(tool));
      return (body || calls.length) && { ...base, role: 'agy', text: excerpt(body), calls };
    }
    case 'SYSTEM_MESSAGE': {
      const message = body.match(/<SYSTEM_MESSAGE>\s*\[Message\] [^\n]*?sender=(\S+) [^\n]*?content=([\s\S]*?)(?:<\/SYSTEM_MESSAGE>|$)/);
      if (!message) return;
      // Background notifications can include entire terminal logs after the first line.
      const text = message[1] === 'system' ? message[2].trim() : message[2].split('\n')[0];
      return { ...base, role: 'system', title: message[1] === 'system' ? 'Message from System' : '后台任务通知', text: excerpt(text, 4096) };
    }
    case 'NOTIFICATION':
    case 'USER_NOTIFICATION':
      return body && { ...base, role: 'system', title: '通知', text: excerpt(body) };
    case 'GENERIC': {
      const timing = /^Created At: ([^\n]+)\n(?:Completed At: ([^\n]+)\n)?/.exec(body);
      if (!timing) return;
      const summary = body.slice(timing[0].length).replace(/^(?:Created At|Completed At): [^\n]+\n/gm, '').trimStart();
      const exit = /^Command exited with code (-?\d+)\./.exec(summary);
      const edit = /^Made \d+ replacements? in (.+?) starting at line \d+ \(\+(\d+)\/-(\d+) lines?\)\./.exec(summary);
      return { ...base, role: 'result', at: Date.parse(timing[1]) || base.at, end: Date.parse(timing[2] || '') || undefined,
        state: row.status, background: /^Tool is running as a background task/.test(summary),
        output: excerpt(summary, 32768),
        ...(exit && { exitCode: Number(exit[1]) }),
        ...(edit && { file: excerpt(edit[1], 600), added: +edit[2], removed: +edit[3] }) };
    }
  }
}
