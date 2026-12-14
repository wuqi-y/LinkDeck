// Shares recent chats and the desktop's default Codex output directory.
export const CODEX_PROJECTLESS = { id: 'codex.projectless', name: '未选择项目的会话' } as const;

/** Endpoints are local configuration, never supplied by the remote browser. */
export function localCodexUrl(value: string): string {
  if (value === 'app://') return value;
  if (value === 'unix://' || /^unix:\/\/\/[^\0\r\n?#]+$/.test(value)) return value;
  const url = new URL(value);
  if (url.protocol !== 'ws:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port
    || url.username || url.password || url.search || url.hash || !['/', '/rpc'].includes(url.pathname)) {
    throw new Error('仅支持 app://、unix://、unix:///绝对路径，或无凭据、无查询参数的 ws://127.0.0.1:端口[/rpc] / ws://[::1]:端口[/rpc]');
  }
  return url.href;
}
export interface CodexAccess { codexRemoteEnabled: boolean; codexWriteEnabled: boolean }
export function codexAccess(data: Record<string, unknown>): CodexAccess {
  if (data.codexRemoteEnabled !== undefined && typeof data.codexRemoteEnabled !== 'boolean') throw new Error('Codex 远程访问开关格式无效');
  if (data.codexWriteEnabled !== undefined && typeof data.codexWriteEnabled !== 'boolean') throw new Error('Codex 写入开关格式无效');
  // The Client always writes through the App's own connection (app://). A legacy
  // saved codexEndpoint is ignored and dropped on the next save.
  // Older configurations already share selected history. Preserve that grant;
  // an explicit false revokes all Codex access without losing project choices.
  return { codexRemoteEnabled: data.codexRemoteEnabled !== false, codexWriteEnabled: data.codexWriteEnabled === true };
}
export type CodexItemKind = 'user' | 'assistant' | 'reasoning' | 'command' | 'fileChange' | 'plan' | 'webSearch' | 'imageView' | 'tool' | 'compaction' | 'userInput' | 'userInputAnswer';
export type CodexCollaborationMode = 'default' | 'plan';
export interface CodexQuestionAnswer {
  id?: string;
  header?: string;
  question: string;
  answer?: string;
  options?: { label: string; description?: string }[];
}
export interface CodexMcpServerStatus {
  name: string;
  authStatus?: string;
  toolCount: number;
  resourceCount: number;
}
export interface CodexStatusReport {
  threadId: string;
  model?: string | null;
  reasoningEffort?: string | null;
  collaborationMode?: CodexCollaborationMode;
  tokenUsage?: CodexTokenUsage | null;
  rateLimits?: Record<string, unknown> | null;
}
export interface CodexCommandAction {
  type: 'read' | 'listFiles' | 'search' | 'unknown';
  command: string;
  path?: string;
  name?: string;
  query?: string;
}
export interface CodexFileChangeSummary {
  path: string;
  kind?: string;
  diff: string;
  additions: number;
  deletions: number;
}
export interface CodexImage { path?: string }
export interface CodexMemoryCitation {
  entries: { path: string; lineStart: number; lineEnd: number; note: string }[];
  threadIds: string[];
}
export interface CodexHookRun {
  id: string;
  eventName: string;
  status: string;
  durationMs?: number;
}
export const CODEX_IMAGE_PREFIX = 'codex-image:';
export const CODEX_INLINE_PREFIX = CODEX_IMAGE_PREFIX + 'inline/';
export interface CodexMessage {
  id: string;
  role: string;
  text: string;
  kind?: CodexItemKind;
  status?: string;
  command?: string;
  exitCode?: number;
  durationMs?: number;
  actions?: CodexCommandAction[];
  changes?: CodexFileChangeSummary[];
  filePath?: string;
  query?: string;
  toolName?: string;
  callId?: string;
  qa?: CodexQuestionAnswer[];
  answers?: Record<string, string[]>;
  /** Local attachments and embedded images share the chunked preview API. */
  images?: CodexImage[];
  memoryCitation?: CodexMemoryCitation;
  hookRun?: CodexHookRun;
  /** Turn that produced the row; history rows without one are segmented by user messages. */
  turnId?: string;
  /** Assistant message phase as reported by the model; absent means unknown. */
  phase?: 'commentary' | 'final_answer';
  /** Item lifecycle, Unix milliseconds. */
  startedAt?: number;
  completedAt?: number;
}
export interface CodexTurnInfo { id: string; status: string; startedAt?: number; completedAt?: number }
export interface CodexReasoningEffortOption { reasoningEffort: string; description: string }
export interface CodexModelInfo {
  id: string;
  model: string;
  displayName: string;
  description: string;
  isDefault: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: CodexReasoningEffortOption[];
}
export interface CodexModelsResponse { models: CodexModelInfo[]; defaultModel: string }
export interface CodexQueuedMessage { id: string; clientUserMessageId?: string; text: string }
export interface CodexTokenUsage { used: number; limit: number | null; total: number }
export interface CodexGitChange { path: string; status: string; additions: number; deletions: number }
export interface CodexGitSummary { branch: string; additions: number; deletions: number; files: CodexGitChange[] }
export interface CodexQuestion { id: string; header?: string; question: string; options: { label: string; description: string }[]; secret: boolean }
export interface CodexRequest {
  id: string; kind: 'approval' | 'input'; title: string; details: string;
  decisions: string[]; questions: CodexQuestion[];
}
export interface CodexActivity {
  messages: CodexMessage[]; cursor: string | null; runStatus: string;
  turnId: string | null; requests: CodexRequest[]; notice: string;
  /** Latest turn of the thread, for elapsed time and stop state. */
  lastTurn?: CodexTurnInfo | null;
  model?: string | null;
  reasoningEffort?: string | null;
  gitBranch?: string | null;
  tokenUsage?: CodexTokenUsage | null;
  turnDiff?: string;
  git?: CodexGitSummary | null;
  collaborationMode?: CodexCollaborationMode;
}
export interface CodexCreateResult { sessionId: string; sent: boolean; error?: string }

function codexAttachmentPreamble(text: string) {
  const header = /^\s*# Files mentioned by the user:[ \t]*\r?\n/.exec(text);
  if (!header) return null;
  const content = text.slice(header[0].length);
  // The first request heading ends the generated preamble. Later headings
  // belong to the user's message and must remain intact.
  const request = /^## My request(?: for Codex)?:[ \t]*(?:\r?\n|$)/m.exec(content);
  const prefix = request ? content.slice(0, request.index) : content;
  const files = [...prefix.matchAll(/^## (.+?): ((?:\/|[a-z]:[\\/]|\\\\|file:\/\/).+?)(?: \(lines? [^)]*\))?\r?$/gim)]
    .map(([, name, path]) => ({ name, path }));
  if (!files.length) return null;
  return { files, request: request ? content.slice(request.index + request[0].length).trim() : null };
}

/** Use the desktop attachment preamble for file chips and show only the request as text. */
export function splitMentionedFiles(text: string) {
  const preamble = codexAttachmentPreamble(text);
  if (!preamble || preamble.request === null) return { files: [], text };
  return { files: preamble.files, text: preamble.request };
}

/**
 * The sidebar title the Codex App shows: its own thread name when it has one,
 * else the first request with the attached-file preamble removed.
 */
export function codexThreadTitle(name: unknown, title: unknown, fallback: string) {
  for (const value of [name, title]) {
    if (typeof value !== 'string') continue;
    const preamble = codexAttachmentPreamble(value);
    const request = preamble ? preamble.request ?? '' : value;
    const text = request.replace(/\s+/g, ' ').trim() || preamble?.files.map(file => file.name).join('、');
    if (text) return text.slice(0, 256);
  }
  return fallback;
}
