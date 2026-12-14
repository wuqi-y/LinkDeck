import type { CodexHookRun, CodexMemoryCitation } from './codex.ts';

/** Keep public citation fields, including the tags embedded by older rollouts. */
export function messageMemory(text: string, value?: unknown): { text: string; memoryCitation?: CodexMemoryCitation } {
  const block = /<oai-mem-citation>([\s\S]*?)<\/oai-mem-citation>/g;
  const embedded = [...text.matchAll(block)].map(match => match[1]).join('\n');
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const entries: CodexMemoryCitation['entries'] = Array.isArray(raw.entries) ? raw.entries.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    if (typeof item.path !== 'string' || !Number.isSafeInteger(item.lineStart) || !Number.isSafeInteger(item.lineEnd)
      || Number(item.lineStart) < 1 || Number(item.lineEnd) < Number(item.lineStart)) return [];
    return [{ path: item.path.slice(0, 4096), lineStart: Number(item.lineStart), lineEnd: Number(item.lineEnd), note: typeof item.note === 'string' ? item.note.slice(0, 2000) : '' }];
  }).slice(0, 100) : [];
  if (!entries.length) for (const match of embedded.matchAll(/^(.+?):(\d+)-(\d+)\|note=\[(.*?)\]\s*$/gm)) {
    const [, path, start, end, note] = match;
    if (Number(start) > 0 && Number(end) >= Number(start)) entries.push({ path, lineStart: Number(start), lineEnd: Number(end), note });
  }
  const threadIds = Array.isArray(raw.threadIds) ? raw.threadIds.filter((id): id is string => typeof id === 'string').slice(0, 100) : [];
  return { text: text.replace(block, '').trimEnd(), ...(entries.length && { memoryCitation: { entries, threadIds } }) };
}

/** Commands and hook output can contain private input. Statistics expose only these fields. */
export function publicHookRun(value: unknown): CodexHookRun | undefined {
  if (!value || typeof value !== 'object') return;
  const run = value as Record<string, unknown>;
  if (typeof run.id !== 'string' || typeof run.eventName !== 'string' || typeof run.status !== 'string') return;
  return { id: run.id.slice(0, 200), eventName: run.eventName.slice(0, 100), status: run.status.slice(0, 80),
    ...(typeof run.durationMs === 'number' && Number.isFinite(run.durationMs) && run.durationMs >= 0 && { durationMs: run.durationMs }) };
}
