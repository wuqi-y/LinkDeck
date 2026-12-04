import type { HistoryRow } from '../storage/jsonl.ts';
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

// Only user-visible events are exported. response_item/turn_context/session_meta
// can contain injected instructions, encrypted reasoning and account metadata.
export function codexRow(value: unknown, offset: number, mode: 'legacy' | 'paginated' = 'paginated'): HistoryRow | null {
  const event = record(value), payload = record(event?.payload);
  if (event?.type !== 'event_msg' || !payload) return null;
  let role = '', text = '';
  if (mode === 'legacy' && payload.type === 'user_message' && typeof payload.message === 'string') { role = '你'; text = payload.message; }
  else if (mode === 'legacy' && payload.type === 'agent_message' && typeof payload.message === 'string') { role = 'Codex'; text = payload.message; }
  else if (mode === 'paginated' && payload.type === 'item_completed') {
    const item = record(payload.item);
    if (!item) return null;
    if (item.type === 'UserMessage') { role = '你'; text = visibleText(item.content); }
    else if (item.type === 'AgentMessage' && item.phase !== 'analysis') { role = 'Codex'; text = visibleText(item.content); }
    else if (item.type === 'Reasoning' && Array.isArray(item.summary)) {
      const summary = item.summary.filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join('\n\n');
      if (summary) { role = '思考'; text = summary; }
    } else if (item.type === 'CommandExecution') {
      role = '命令';
      text = [item.command, item.aggregated_output].filter(v => typeof v === 'string').join('\n');
    } else if (item.type === 'Plan' && typeof item.text === 'string') { role = '计划'; text = item.text; }
    else if (item.type === 'ContextCompaction') { role = '系统'; text = '上下文已自动压缩'; }
  }
  if (!role || !text) return null;
  const at = typeof event.timestamp === 'string' ? Date.parse(event.timestamp) : NaN;
  return { offset, role, text: text.length > 64_000 ? text.slice(0, 64_000) + '\n[内容过长，请在 Codex 桌面端查看完整记录]' : text,
    ...(Number.isFinite(at) && { at }) };
}
