import type { ConversationRow, DisplayCall, PlanItem } from '../../shared/conversation.ts';
import type { ToolCall, TranscriptRecord } from './types.ts';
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

// This allowlist is shared by saved transcripts and live trajectory projections.
// Tool arguments also contain prompts, credentials and file bodies, so never forward them whole.
export function displayCall(tool: ToolCall, args = tool.args): DisplayCall {
  const name = excerpt(String(tool.name || '工具调用'), 128);
  const command = argument(args, 'CommandLine');
  const path = argument(args, 'Path');
  const plan = name === 'update_steps' ? parsePlan(args?.steps) : undefined;
  const focus = name === 'update_focus' ? argument(args, 'focus') : '';
  return {
    name,
    title: excerpt(argument(args, 'toolSummary') || path.split(/[\\/]/).pop() || name, 220),
    ...(command && { command: excerpt(command, 16384) }),
    ...(path && { path: excerpt(path, 4096) }),
    ...(plan && { plan }),
    ...(focus && { focus: excerpt(focus, 1000) }),
  };
}

export function transcriptRow(input: unknown, offset: number): ConversationRow | undefined | '' | 0 {
  const row = input as TranscriptRecord;
  const body = typeof row.content === 'string' ? row.content.trim() : '';
  const base = { offset, index: row.step_index, at: Date.parse(row.created_at || '') || undefined };
  switch (row.type) {
    case 'USER_INPUT': {
      const text = (body.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1] ?? body.split('<ADDITIONAL_METADATA>')[0]).trim();
      return text && { ...base, role: '你', text: excerpt(text) };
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
