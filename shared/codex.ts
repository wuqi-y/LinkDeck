/** Endpoints are local configuration, never supplied by the remote browser. */
export function localCodexUrl(value: string): string {
  if (value === 'unix://' || /^unix:\/\/\/[^\0\r\n?#]+$/.test(value)) return value;
  const url = new URL(value);
  if (url.protocol !== 'ws:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port
    || url.username || url.password || url.search || url.hash || !['/', '/rpc'].includes(url.pathname)) {
    throw new Error('仅支持 unix://、unix:///绝对路径，或无凭据、无查询参数的 ws://127.0.0.1:端口[/rpc] / ws://[::1]:端口[/rpc]');
  }
  return url.href;
}
export interface CodexAccess { codexWriteEnabled: boolean; codexEndpoint: string }
export interface CodexEndpointDiscovery { endpoint: string; detail: string }
export function codexAccess(data: Record<string, unknown>): CodexAccess {
  if (data.codexWriteEnabled !== undefined && typeof data.codexWriteEnabled !== 'boolean') throw new Error('Codex 写入开关格式无效');
  if (data.codexEndpoint !== undefined && (typeof data.codexEndpoint !== 'string' || data.codexEndpoint.length > 2048)) throw new Error('Codex 地址格式无效');
  const codexWriteEnabled = data.codexWriteEnabled === true;
  const endpoint = typeof data.codexEndpoint === 'string' ? data.codexEndpoint.trim() : '';
  // Empty selects the existing shared daemon, never a new inference process.
  return { codexWriteEnabled, codexEndpoint: endpoint ? localCodexUrl(endpoint) : '' };
}
export type CodexItemKind = 'user' | 'assistant' | 'reasoning' | 'command' | 'fileChange' | 'plan' | 'webSearch' | 'imageView' | 'tool' | 'compaction';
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
}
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
export interface CodexQuestion { id: string; question: string; options: { label: string; description: string }[]; secret: boolean }
export interface CodexRequest {
  id: string; kind: 'approval' | 'input'; title: string; details: string;
  decisions: string[]; questions: CodexQuestion[];
}
export interface CodexActivity {
  messages: CodexMessage[]; cursor: string | null; runStatus: string;
  turnId: string | null; requests: CodexRequest[]; notice: string;
  model?: string | null;
  reasoningEffort?: string | null;
  gitBranch?: string | null;
  tokenUsage?: CodexTokenUsage | null;
  turnDiff?: string;
  git?: CodexGitSummary | null;
}
export interface CodexCreateResult { sessionId: string; sent: boolean; error?: string }
