import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { object, errorMessage } from '../../shared/agents.ts';
import { requireString } from '../../shared/protocol.ts';
import { CODEX_PROJECTLESS } from '../../shared/codex.ts';
import type {
  CodexActivity, CodexCollaborationMode, CodexCommandAction, CodexCreateResult, CodexFileChangeSummary,
  CodexMcpServerStatus, CodexMessage, CodexModelInfo, CodexModelsResponse, CodexQueuedMessage,
  CodexRequest, CodexStatusReport, CodexTokenUsage,
} from '../../shared/codex.ts';
import { type CodexRpc, type RpcEvents, type RpcFactory, type RpcId } from './rpc.ts';
import { desktopTransport } from './app-rpc.ts';
import { errorCode } from '../../shared/errors.ts';
import { codexProjectForCwd, type CodexProject, type CodexThread } from './store.ts';
import { sameCodexPath as samePath } from './paths.ts';
import { appPermissionOverrides } from './permissions.ts';
import { codexInput } from './input.ts';
import { CodexAsyncQuestions, asyncQuestionReply, parseAsyncQuestionReply } from './async-questions.ts';
import type { StoredAttachment } from '../files/upload.ts';
import { codexInputImages, countLines, diffStats, relativeToProject, syntheticDiff } from './transcript.ts';
import { messageMemory, publicHookRun } from '../../shared/codex-message-metadata.ts';

export interface SendOptions { model?: string; effort?: string; attachments?: StoredAttachment[]; collaborationMode?: CodexCollaborationMode }

export { samePath };
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
type Metadata = {
  id: string; projectId: string; cwd: string; title: string; status: string; writable: boolean;
  model: string | null; reasoningEffort: string | null; gitBranch: string | null;
  updatedAt?: number;
};
type PendingRequest = { wireId: RpcId; threadId: string; turnId: string; view: CodexRequest; callId?: string };
function id(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error('app-server 会话 ID 无效');
  return value;
}
function list(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('app-server 返回的列表无效');
  return value.map(object);
}
function cursor(value: unknown) {
  return value === null ? null : requireString(value, 'app-server 游标', 4096);
}
function display(value: unknown): string { return typeof value === 'string' ? value : ''; }
function bounded(text: string) {
  let visible = text.slice(0, 6000);
  // Bound JSON-encoded bytes, including escaping, so live items plus approvals fit one relay frame.
  while (Buffer.byteLength(JSON.stringify(visible)) > 8000) visible = visible.slice(0, Math.floor(visible.length * 0.75));
  return visible === text ? text : visible + '\n[显示已截断，请在本机查看完整内容]';
}

function inputAnswers(view: CodexRequest, value: unknown) {
  const answers = object(value);
  if (Object.keys(answers).some(key => !view.questions.some(q => q.id === key))) throw new Error('回答包含未知问题');
  if (view.questions.some(q => answers[q.id] === undefined || !String(answers[q.id]).trim())) throw new Error('请回答所有问题，或点击跳过');
  return Object.fromEntries(view.questions.map(q => [q.id, { answers: [requireString(answers[q.id], '回答', 16000)] }]));
}

function commandActions(value: unknown): CodexCommandAction[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const actions: CodexCommandAction[] = [];
  for (const entry of value.slice(0, 12)) {
    const raw = object(entry);
    const type = ['read', 'listFiles', 'search', 'unknown'].includes(String(raw.type)) ? String(raw.type) as CodexCommandAction['type'] : 'unknown';
    const command = display(raw.command).slice(0, 500);
    const path = typeof raw.path === 'string' && raw.path ? raw.path.slice(0, 600) : undefined;
    const name = typeof raw.name === 'string' && raw.name ? raw.name.slice(0, 300) : undefined;
    const query = typeof raw.query === 'string' && raw.query ? raw.query.slice(0, 300) : undefined;
    actions.push({ type, command, ...(path && { path }), ...(name && { name }), ...(query && { query }) });
  }
  return actions.length ? actions : undefined;
}
function extractInputText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const entry of content) {
    const part = object(entry);
    if (part.type === 'text' && typeof part.text === 'string' && part.text) parts.push(part.text);
  }
  return parts.join('\n');
}
/** Explicit public item allowlist: raw responses, reasoning.content and injected prompts never leave the Client. */
function millis(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value < 1e12 ? value * 1000 : value) : undefined;
}
export function publicItem(value: unknown, turnId: string, cwd?: string): CodexMessage | null {
  const row = publicItemBody(value, turnId, cwd);
  if (!row) return null;
  const item = object(value), startedAt = millis(item.startedAtMs), completedAt = millis(item.completedAtMs);
  return { ...row, ...(turnId && { turnId: turnId.slice(0, 200) }), ...(startedAt && { startedAt }), ...(completedAt && { completedAt }) };
}
function publicItemBody(value: unknown, turnId: string, cwd?: string): CodexMessage | null {
  const item = object(value), key = requireString(item.id, '条目 ID', 200);
  const rowId = `${turnId}:${key}`;
  if (item.type === 'userMessage') {
    const text = extractInputText(item.content), images = codexInputImages(item.content);
    const replies = parseAsyncQuestionReply(text);
    const visible = replies ? replies.map(reply => `${reply.question}\n${reply.answer}`).join('\n\n') : text;
    return { id: rowId, role: '你', kind: 'user', text: bounded(visible), ...(images.length && { images }) };
  }
  if (item.type === 'agentMessage' && item.phase !== 'analysis') {
    const phase = item.phase === 'commentary' || item.phase === 'final_answer' ? item.phase : undefined;
    return { id: rowId, role: 'Codex', kind: 'assistant', ...messageMemory(bounded(display(item.text)), item.memoryCitation), ...(phase && { phase }) };
  }
  if (item.type === 'reasoning') {
    // STRICT PRIVACY: only public summary is exposed; raw reasoning.content must never leave the host.
    if (!Array.isArray(item.summary)) return null;
    const summary = item.summary.filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join('\n\n');
    if (!summary) return null;
    return { id: rowId, role: '思考', kind: 'reasoning', text: bounded(summary) };
  }
  if (item.type === 'commandExecution') {
    const command = display(item.command);
    const status = display(item.status);
    const actions = commandActions(item.commandActions);
    const text = [command, status, display(item.aggregatedOutput)].filter(Boolean).join('\n');
    return {
      id: rowId, role: '命令', kind: 'command', text: bounded(text),
      ...(status && { status }),
      ...(command && { command: command.slice(0, 1200) }),
      ...(typeof item.exitCode === 'number' && { exitCode: item.exitCode }),
      ...(typeof item.durationMs === 'number' && { durationMs: item.durationMs }),
      ...(actions && { actions }),
    };
  }
  if (item.type === 'fileChange') {
    const status = display(item.status);
    const changes: CodexFileChangeSummary[] = list(item.changes).slice(0, 30).map(change => {
      const rawDiff = display(change.diff);
      const kindObj = change.kind && typeof change.kind === 'object' && !Array.isArray(change.kind) ? object(change.kind) : null;
      const kind = typeof change.kind === 'string' ? change.kind : kindObj ? display(kindObj.type) : '';
      let { additions, deletions } = diffStats(rawDiff);
      let diff: string;
      if (additions === 0 && deletions === 0 && rawDiff.length > 0 && !/^@@ /m.test(rawDiff)) {
        if (kind === 'add') { additions = countLines(rawDiff); diff = syntheticDiff(rawDiff, '+', 6000); }
        else if (kind === 'delete') { deletions = countLines(rawDiff); diff = syntheticDiff(rawDiff, '-', 6000); }
        else diff = bounded(rawDiff);
      } else {
        diff = bounded(rawDiff);
      }
      return { path: relativeToProject(display(change.path), cwd), ...(kind && { kind }), diff, additions, deletions };
    });
    const text = changes.map(change => `${change.path}\n${change.diff}`).join('\n');
    return { id: rowId, role: '文件修改', kind: 'fileChange', text: bounded(text), ...(status && { status }), changes };
  }
  if (item.type === 'plan') {
    return { id: rowId, role: '计划', kind: 'plan', text: bounded(display(item.text)) };
  }
  if (item.type === 'webSearch') {
    const query = display(item.query);
    return { id: rowId, role: '搜索', kind: 'webSearch', text: bounded(query), ...(query && { query: query.slice(0, 400) }) };
  }
  if (item.type === 'imageView') {
    const filePath = display(item.path);
    return { id: rowId, role: '图像', kind: 'imageView', text: bounded(filePath), ...(filePath && { filePath: filePath.slice(0, 800) }) };
  }
  if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') {
    const status = display(item.status);
    const toolName = [display(item.server), display(item.tool)].filter(Boolean).join(' · ') || display(item.tool) || '工具调用';
    return { id: rowId, role: '工具', kind: 'tool', text: bounded(toolName), ...(status && { status }), toolName: toolName.slice(0, 200) };
  }
  if (item.type === 'contextCompaction') {
    return { id: rowId, role: '系统', kind: 'compaction', text: '上下文已自动压缩' };
  }
  return null;
}

function preferUserInputRow(existing: CodexMessage, incoming: CodexMessage): CodexMessage {
  const existingAnswered = Boolean(existing.qa?.some(q => Boolean(q.answer)));
  const incomingAnswered = Boolean(incoming.qa?.some(q => Boolean(q.answer)));
  const primary = incomingAnswered && !existingAnswered ? incoming
    : existingAnswered && !incomingAnswered ? existing
    : incoming.status === 'completed' && existing.status !== 'completed' ? incoming
    : existing;
  const secondary = primary === incoming ? existing : incoming;
  const startedAt = existing.startedAt !== undefined && incoming.startedAt !== undefined
    ? Math.min(existing.startedAt, incoming.startedAt)
    : existing.startedAt ?? incoming.startedAt;
  const completedAt = existing.completedAt !== undefined && incoming.completedAt !== undefined
    ? Math.max(existing.completedAt, incoming.completedAt)
    : existing.completedAt ?? incoming.completedAt;
  return {
    ...secondary,
    ...primary,
    ...(startedAt !== undefined && { startedAt }),
    ...(completedAt !== undefined && { completedAt }),
  };
}

/**
 * Merges `request_user_input` Q&A rows into their matching turns in
 * chronological order so `final_answer` stays at the tail of its turn.
 */
export function mergeUserInputRows(messages: CodexMessage[], extra: CodexMessage[]): CodexMessage[] {
  if (!messages.length || !extra.length) return messages;
  const turnIds = new Set(messages.map(m => m.turnId).filter((t): t is string => Boolean(t)));
  const result = [...messages];
  for (const candidate of extra) {
    if (candidate.kind !== 'userInput' || !candidate.qa?.length || !candidate.turnId || !turnIds.has(candidate.turnId)) continue;
    const matchIndex = result.findIndex(row => row.id === candidate.id
      || (row.kind === 'userInput' && row.turnId === candidate.turnId && Boolean(candidate.callId) && row.callId === candidate.callId));
    if (matchIndex >= 0) {
      result[matchIndex] = preferUserInputRow(result[matchIndex], candidate);
      continue;
    }
    let turnStart = -1, turnEnd = -1;
    for (let i = 0; i < result.length; i++) {
      if (result[i].turnId === candidate.turnId) {
        if (turnStart < 0) turnStart = i;
        turnEnd = i;
      }
    }
    if (turnStart < 0) continue;
    let insertAt = turnStart;
    while (insertAt <= turnEnd && result[insertAt].kind === 'user') insertAt++;
    while (insertAt <= turnEnd) {
      const row = result[insertAt];
      const rowTime = row.startedAt ?? row.completedAt;
      if (candidate.startedAt !== undefined && rowTime !== undefined) {
        if (rowTime > candidate.startedAt) break;
        if (row.phase === 'final_answer' && rowTime >= candidate.startedAt) break;
      } else if (row.phase === 'final_answer') {
        break;
      }
      insertAt++;
    }
    result.splice(insertAt, 0, candidate);
  }
  return result;
}

export class CodexControl {
  private rpc!: CodexRpc;
  private events: RpcEvents;
  private available = false;
  private unsupportedBridge = false;
  private failed = false;
  private closed = false;
  private projects: CodexProject[] = [];
  private projectless = new Map<string, string>();
  private threads = new Map<string, Metadata>();
  private unstarted = new Set<string>();
  private initialRead = new Set<string>();
  private requests = new Map<string, PendingRequest>();
  private asyncQuestions = new Map<string, CodexAsyncQuestions>();
  private incoming = new Map<RpcId, { threadId: string; token: symbol }>();
  private notices = new Map<string, string>();
  private live = new Map<string, Map<string, CodexMessage>>();
  private hookRuns = new Map<string, Map<string, CodexMessage>>();
  private userInputs = new Map<string, Map<string, CodexMessage>>();
  private reasoningParts = new Map<string, string[]>();
  private tokenUsage = new Map<string, CodexTokenUsage>();
  private turnDiffs = new Map<string, string>();
  private modelsCache?: { at: number; value: CodexModelsResponse };
  private collabCache?: { at: number; presets: Record<string, Record<string, unknown>> };
  private threadModes = new Map<string, CodexCollaborationMode>();
  private busy = new Set<string>();
  private joined = new Set<string>();
  private joining = new Map<string, Promise<void>>();
  detail = 'Codex app-server 正在连接';

  constructor(private home: string, private ids: string[], private changed: () => void,
    private factory: RpcFactory | undefined = undefined, private onStatus?: (threadId: string, status: string) => void,
    private released = new Set<string>(), private created = new Set<string>()) {
    this.events = {
      notification: (method, params) => { if (!this.closed && !this.failed) this.notification(method, params); },
      request: (wireId, method, params) => { if (!this.closed && !this.failed) void this.serverRequest(wireId, method, params); },
      disconnected: error => {
        if (this.closed || this.failed) return;
        this.failed = true;
        this.available = false; this.requests.clear(); this.asyncQuestions.clear(); this.incoming.clear(); this.live.clear(); this.userInputs.clear(); this.reasoningParts.clear();
        this.tokenUsage.clear(); this.turnDiffs.clear(); this.modelsCache = undefined;
        this.collabCache = undefined; this.threadModes.clear();
        this.joined.clear(); this.joining.clear();
        this.detail = `Codex 写入已断开：${error.message}；将自动重连`;
        this.changed();
      },
    };
  }
  get ready() { return this.available && !this.closed; }
  get health() {
    if (this.unsupportedBridge) return 'incompatible';
    return this.ready ? 'writable' : 'recovering';
  }
  async start() {
    if (this.closed) return;
    try {
      this.rpc = this.factory ? this.factory(this.events) : await desktopTransport(this.home, this.events);
      if (this.closed) { this.rpc.close(); return; }
      const result = await this.rpc.connect();
      const serverHome = requireString(result.codexHome, 'app-server Codex Home', 8192);
      if (!isAbsolute(serverHome) || !samePath(await realpath(serverHome), await realpath(this.home))) throw new Error('app-server 的 Codex Home 与本机共享历史不一致');
      if (this.closed || this.failed) return;
      this.available = true;
      this.detail = 'Codex 本机连接已验证 · 支持查看、继续会话、停止与审批';
    } catch (error) {
      if (this.closed) return;
      this.rpc?.close();
      const reason = errorMessage(error);
      // Electron explicitly rejects this message on newer builds. Retrying the same
      // handshake cannot restore writes; a manual reconnect can probe a changed App.
      this.unsupportedBridge = errorCode(error) === 'CODEX_SHARED_REQUIRED' || /["']mcp-request["'] is not implemented in Electron\b/i.test(reason);
      this.detail = this.unsupportedBridge
        ? '此版本已停用旧消息接口。请在 Codex 设置中点击「重启并连接新版 Codex」。'
        : `Codex 续聊不可用：${reason}；将自动重试 App 直连`;
    }
  }
  private assertReady() { if (!this.ready) throw new Error(this.detail); }
  private sharedProject(cwd: string) {
    const project = codexProjectForCwd(this.projects, cwd);
    return project && this.ids.includes(project.id) ? project : undefined;
  }
  private async project(cwd: string) {
    const project = this.sharedProject(cwd);
    // Do not silently follow a project symlink changed since local authorization.
    if (!project || !isAbsolute(cwd) || !samePath(await realpath(cwd), cwd)) throw new Error('会话已移出共享项目或项目路径发生变化');
    return project;
  }
  private setThreadStatus(threadId: string, status: string) {
    const cached = this.threads.get(threadId);
    if (!cached || cached.status === status) return;
    cached.status = status;
    if (this.ready) this.onStatus?.(threadId, status);
  }
  private parseThreadStatus(value: unknown): string {
    const status = object(value);
    if (!['idle', 'active', 'notLoaded', 'systemError'].includes(String(status.type))) throw new Error('app-server 会话状态不受支持');
    const flags = status.type === 'active' && Array.isArray(status.activeFlags) ? status.activeFlags : [];
    return flags.includes('waitingOnApproval') ? 'waitingOnApproval' : flags.includes('waitingOnUserInput') ? 'waitingOnUserInput' : String(status.type);
  }
  private threadScope(thread: Record<string, unknown>) {
    if (typeof thread.cwd !== 'string') return;
    const cwd = this.projectless.get(id(thread.id));
    // A recent chat grants access to this thread only. Its cwd is not a shared folder.
    if (cwd !== undefined) return thread.projectId == null && samePath(thread.cwd, cwd)
      ? { id: CODEX_PROJECTLESS.id, root: cwd } : undefined;
    const project = this.sharedProject(thread.cwd);
    return project && (thread.projectId == null || thread.projectId === project.appProjectId) ? project : undefined;
  }
  private async metadata(value: unknown): Promise<Metadata> {
    const thread = object(value), cwd = requireString(thread.cwd, '会话目录', 8192);
    const project = this.threadScope(thread);
    if (!project) throw new Error('会话已移出共享项目');
    if (project.id !== CODEX_PROJECTLESS.id) await this.project(cwd);
    const status = object(thread.status);
    const parsedStatus = this.parseThreadStatus(status);
    const gitInfo = thread.gitInfo && typeof thread.gitInfo === 'object' && !Array.isArray(thread.gitInfo) ? object(thread.gitInfo) : null;
    const rawTime = typeof thread.recencyAt === 'number' && Number.isFinite(thread.recencyAt) ? thread.recencyAt
      : typeof thread.updatedAt === 'number' && Number.isFinite(thread.updatedAt) ? thread.updatedAt : undefined;
    const updatedAt = rawTime !== undefined && rawTime > 0 ? Math.trunc(rawTime < 1e12 ? rawTime * 1000 : rawTime) : undefined;
    return { id: id(thread.id), projectId: project.id, cwd: project.root, title: (display(thread.name) || display(thread.preview) || 'Codex 会话').slice(0, 256),
      status: parsedStatus,
      writable: thread.canAcceptDirectInput === true && ['idle', 'active', 'systemError'].includes(String(status.type)),
      model: typeof thread.model === 'string' && thread.model ? thread.model : null,
      reasoningEffort: typeof thread.reasoningEffort === 'string' && thread.reasoningEffort ? thread.reasoningEffort : null,
      gitBranch: gitInfo && typeof gitInfo.branch === 'string' && gitInfo.branch ? gitInfo.branch : null,
      ...(updatedAt !== undefined && Number.isSafeInteger(updatedAt) && { updatedAt }) };
  }
  private async loaded() {
    const ids = new Set<string>(), cursors = new Set<string>();
    let next: string | null = null;
    for (let page = 0; page < 100; page++) {
      const result = await this.rpc.request('thread/loaded/list', { limit: 100, ...(next && { cursor: next }) });
      if (!Array.isArray(result.data)) throw new Error('app-server 已加载会话列表无效');
      for (const value of result.data) ids.add(id(value));
      next = cursor(result.nextCursor);
      if (!next) return ids;
      if (cursors.has(next)) throw new Error('app-server 重复返回游标');
      cursors.add(next);
    }
    throw new Error('app-server 已加载会话过多');
  }
  private async readThread(threadId: string) {
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await this.rpc.request('thread/read', { threadId });
        this.initialRead.delete(threadId);
        return result;
      } catch (error) {
        // Only the first read of a thread we just created may race its rollout
        // flush. Bound that read-only retry; never replay a mutation or hide failure.
        if (!this.initialRead.has(threadId) || attempt === 3 || !/rollout .* is empty/.test(errorMessage(error))) throw error;
        await delay(50 * 2 ** attempt);
      }
    }
  }
  async refresh(projects: CodexProject[], saved: CodexThread[]) {
    this.projects = projects;
    if (!this.ready) return new Map<string, Metadata>();
    const loaded = await this.loaded(), next = new Map<string, Metadata>();
    const candidates = new Set([...saved.map(t => t.id), ...this.created]);
    this.projectless = new Map(saved.filter(t => t.projectId === CODEX_PROJECTLESS.id && this.ids.includes(t.projectId)).map(t => [t.id, t.cwd]));
    for (const threadId of candidates) {
      if (this.released.has(threadId) || !loaded.has(threadId)) { this.joined.delete(threadId); continue; }
      if (this.unstarted.has(threadId) && this.threads.has(threadId)) {
        const thread = this.threads.get(threadId)!;
        await this.project(thread.cwd); next.set(threadId, thread); continue;
      }
      const result = await this.readThread(threadId);
      const raw = object(result.thread);
      // A moved thread is revoked without taking other authorized projects offline.
      if (!this.threadScope(raw)) continue;
      const thread = await this.metadata(raw);
      if (thread.id !== threadId) throw new Error('app-server 会话 ID 不匹配');
      next.set(threadId, thread);
    }
    if (!this.ready) return new Map<string, Metadata>();
    // A concurrent thread/start may complete while this catalog snapshot is in flight.
    for (const threadId of this.created) if (!candidates.has(threadId) && this.threads.has(threadId)) next.set(threadId, this.threads.get(threadId)!);
    // An unsubscribe can complete while thread/read is in flight. Never resurrect it.
    for (const threadId of this.released) next.delete(threadId);
    this.threads = next;
    for (const [key, request] of this.requests) if (!next.has(request.threadId)) this.requests.delete(key);
    for (const key of this.asyncQuestions.keys()) if (!next.has(key)) this.asyncQuestions.delete(key);
    for (const key of this.userInputs.keys()) if (!next.has(key)) this.userInputs.delete(key);
    for (const key of this.hookRuns.keys()) if (!next.has(key)) this.hookRuns.delete(key);
    return new Map(next);
  }
  private async authorize(threadId: string, write = false) {
    this.assertReady(); id(threadId);
    if (this.released.has(threadId) || !this.threads.has(threadId) || !(await this.loaded()).has(threadId)) throw new Error('会话未由指定 app-server 加载；请点击“继续会话”后再发送');
    // thread/start already returned authoritative metadata. Its rollout may not
    // exist until the first turn; do not require a disk-backed read before that turn.
    if (this.unstarted.has(threadId)) {
      const thread = this.threads.get(threadId)!;
      await this.project(thread.cwd);
      if (write && !thread.writable) throw new Error('此会话不接受直接输入');
      return thread;
    }
    const thread = await this.metadata((await this.readThread(threadId)).thread);
    if (thread.id !== threadId) throw new Error('app-server 会话 ID 不匹配');
    if (write && !thread.writable) throw new Error('此会话不接受直接输入');
    return thread;
  }
  private async join(threadId: string) {
    if (this.joined.has(threadId)) return;
    if (this.joining.has(threadId)) return this.joining.get(threadId);
    const pending = (async () => {
      // Only rejoin an already loaded thread; never restore another process's saved thread.
      await this.authorize(threadId, true);
      const resumed = await this.metadata((await this.rpc.request('thread/resume', { threadId, excludeTurns: true })).thread);
      if (resumed.id !== threadId || !resumed.writable) throw new Error('app-server 无法加入此会话');
      this.joined.add(threadId);
    })();
    this.joining.set(threadId, pending);
    try { await pending; } finally { if (this.joining.get(threadId) === pending) this.joining.delete(threadId); }
  }
  private async latestTurn(threadId: string) {
    // A thread/start has no history until its first turn is accepted. This is
    // tracked from our own creation, never inferred by swallowing a history error.
    if (this.unstarted.has(threadId)) return undefined;
    const result = await this.rpc.request('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' });
    return list(result.data)[0];
  }
  async imageMessage(threadId: string, turnId: string, itemId: string) {
    await this.authorize(threadId);
    const result = await this.rpc.request('thread/items/read', { threadId, turnId, itemIds: [itemId] });
    const item = list(result.data).map(entry => object(entry.item)).find(item => item.id === itemId && item.type === 'userMessage');
    const row = item && publicItem(item, turnId);
    if (!row?.images?.length) throw new Error('原消息中的图片已不可用');
    return row;
  }
  async activity(threadId: string, before?: string): Promise<CodexActivity> {
    const thread = await this.authorize(threadId);
    if (thread.writable) await this.join(threadId);
    const previousQuestions = this.asyncQuestions.get(threadId);
    const [result, turn] = await Promise.all([
      this.unstarted.has(threadId) ? Promise.resolve({ data: [], nextCursor: null }) : this.rpc.request('thread/items/list', { threadId, limit: 40, sortDirection: 'desc', ...(before && { cursor: before }) }),
      this.latestTurn(threadId),
    ]);
    const messages = list(result.data).reverse().flatMap(entry => {
      const row = publicItem(entry.item, requireString(entry.turnId, '轮次 ID', 200), thread.cwd); return row ? [row] : [];
    });
    const currentQuestions = this.asyncQuestions.get(threadId);
    // Live turn changes take precedence over an older in-flight history read.
    if (!before && typeof turn?.id === 'string' && (currentQuestions === previousQuestions || currentQuestions?.turnId === turn.id)) {
      await this.readAsyncQuestions(threadId, turn.id, result);
    }
    if (!before) {
      const merged = new Map(messages.map(row => [row.id, row]));
      for (const row of this.live.get(threadId)?.values() || []) {
        const saved = merged.get(row.id);
        // Utility AppServerManager notifications set omitFileDiffs; keep persisted diffs intact.
        if (saved?.kind === 'fileChange' && row.kind === 'fileChange'
          && saved.changes?.some(c => c.diff) && !row.changes?.some(c => c.diff)) continue;
        merged.set(row.id, row);
      }
      messages.splice(0, messages.length, ...merged.values());
      const recordedInputs = [...(this.userInputs.get(threadId)?.values() || [])];
      if (recordedInputs.length) {
        const combined = mergeUserInputRows(messages, recordedInputs);
        messages.splice(0, messages.length, ...combined);
      }
    }
    // Keep completed hook statistics when the live item buffer is cleared at turn completion.
    const pageTurns = new Set(messages.map(row => row.turnId));
    for (const row of this.hookRuns.get(threadId)?.values() || []) if (pageTurns.has(row.turnId)) {
      const position = messages.findIndex(message => message.turnId === row.turnId);
      messages.splice(position, 0, row);
    }
    const turnId = turn?.status === 'inProgress' ? requireString(turn.id, '轮次 ID', 200) : null;
    const lastTurn = turn && typeof turn.id === 'string' && turn.id ? {
      id: turn.id.slice(0, 200), status: display(turn.status).slice(0, 40),
      ...(millis(turn.startedAt) && { startedAt: millis(turn.startedAt) }), ...(millis(turn.completedAt) && { completedAt: millis(turn.completedAt) }),
    } : null;
    const notice = this.notices.get(threadId) || (turn?.error ? display(object(turn.error).message) : '');
    const runStatus = turnId && !['active', 'waitingOnApproval', 'waitingOnUserInput'].includes(thread.status) ? 'active' : thread.status;
    this.setThreadStatus(threadId, runStatus);
    return {
      messages, cursor: cursor(result.nextCursor), runStatus, turnId, lastTurn,
      requests: [...this.requests.values()].filter(r => r.threadId === threadId).map(r => r.view).concat(this.asyncQuestions.get(threadId)?.requests ?? []), notice,
      model: thread.model, reasoningEffort: thread.reasoningEffort, gitBranch: thread.gitBranch,
      tokenUsage: this.tokenUsage.get(threadId) ?? null,
      collaborationMode: this.threadModes.get(threadId) ?? 'default',
      ...(this.turnDiffs.has(threadId) && { turnDiff: this.turnDiffs.get(threadId) }),
    };
  }
  private async resolveCollaborationMode(mode: CodexCollaborationMode, model?: string | null, effort?: string | null) {
    let preset: Record<string, unknown> | undefined;
    try {
      if (!this.collabCache || Date.now() - this.collabCache.at >= 60_000) {
        const res = await this.rpc.request('collaborationMode/list', {});
        const presets: Record<string, Record<string, unknown>> = {};
        for (const entry of Array.isArray(res.data) ? res.data : []) {
          const item = object(entry);
          const key = typeof item.mode === 'string' ? item.mode : typeof item.name === 'string' ? item.name.toLowerCase() : '';
          if (key) presets[key] = item;
        }
        this.collabCache = { at: Date.now(), presets };
      }
      preset = this.collabCache.presets[mode];
    } catch {
      // Fall back to canonical Codex collaborationMode shape when app-server omits list.
    }
    const baseSettings = preset?.settings && typeof preset.settings === 'object' && !Array.isArray(preset.settings)
      ? { ...object(preset.settings) }
      : { developer_instructions: null };
    return {
      mode,
      settings: {
        ...baseSettings,
        ...(model ? { model } : {}),
        ...(effort ? { reasoning_effort: effort } : {}),
      },
    };
  }
  async compact(threadId: string) {
    const thread = await this.authorize(threadId, true), turn = await this.latestTurn(threadId);
    if (!['idle', 'systemError'].includes(thread.status) || turn?.status === 'inProgress') throw new Error('请先等待当前任务完成再压缩上下文');
    await this.rpc.request('thread/compact/start', { threadId });
    return { compacted: true };
  }
  async archive(threadId: string) {
    const thread = await this.authorize(threadId, true), turn = await this.latestTurn(threadId);
    if (!['idle', 'systemError'].includes(thread.status) || turn?.status === 'inProgress') throw new Error('请先停止当前任务再归档会话');
    await this.rpc.request('thread/archive', { threadId });
    this.released.add(threadId);
    this.joined.delete(threadId); this.threads.delete(threadId); this.live.delete(threadId);
    this.hookRuns.delete(threadId);
    this.asyncQuestions.delete(threadId); this.userInputs.delete(threadId);
    this.tokenUsage.delete(threadId); this.turnDiffs.delete(threadId); this.threadModes.delete(threadId);
    for (const key of this.reasoningParts.keys()) if (key.startsWith(`${threadId}:`)) this.reasoningParts.delete(key);
    for (const [key, request] of this.requests) if (request.threadId === threadId) this.requests.delete(key);
    return { archived: true };
  }
  async mcpStatus(): Promise<{ servers: CodexMcpServerStatus[] }> {
    this.assertReady();
    const res = await this.rpc.request('mcpServerStatus/list', { limit: 100 });
    const servers: CodexMcpServerStatus[] = (Array.isArray(res.data) ? res.data : []).map(entry => {
      const server = object(entry);
      const tools = server.tools && typeof server.tools === 'object' && !Array.isArray(server.tools)
        ? Object.keys(server.tools).length : Array.isArray(server.tools) ? server.tools.length : 0;
      const resources = Array.isArray(server.resources) ? server.resources.length : 0;
      return {
        name: display(server.name) || display(server.id) || 'MCP',
        ...(typeof server.authStatus === 'string' && server.authStatus && { authStatus: server.authStatus }),
        toolCount: tools,
        resourceCount: resources,
      };
    });
    return { servers };
  }
  async threadStatus(threadId: string): Promise<CodexStatusReport> {
    const thread = await this.authorize(threadId);
    let rateLimits: Record<string, unknown> | null = null;
    try {
      const res = await this.rpc.request('account/rateLimits/read', {});
      if (res.rateLimits && typeof res.rateLimits === 'object' && !Array.isArray(res.rateLimits)) rateLimits = object(res.rateLimits);
    } catch { /* optional rate-limit info */ }
    return {
      threadId: thread.id,
      model: thread.model,
      reasoningEffort: thread.reasoningEffort,
      collaborationMode: this.threadModes.get(threadId) ?? 'default',
      tokenUsage: this.tokenUsage.get(threadId) ?? null,
      rateLimits,
    };
  }
  async models(): Promise<CodexModelsResponse> {
    this.assertReady();
    if (this.modelsCache && Date.now() - this.modelsCache.at < 60_000) return this.modelsCache.value;
    const result = await this.rpc.request('model/list', { includeHidden: false });
    const models: CodexModelInfo[] = list(result.data).map(entry => {
      const efforts = Array.isArray(entry.supportedReasoningEfforts)
        ? list(entry.supportedReasoningEfforts).map(opt => ({
          reasoningEffort: display(opt.reasoningEffort),
          description: display(opt.description),
        })).filter(opt => opt.reasoningEffort)
        : [];
      return {
        id: display(entry.id) || display(entry.model),
        model: display(entry.model) || display(entry.id),
        displayName: display(entry.displayName) || display(entry.model) || display(entry.id),
        description: display(entry.description),
        isDefault: entry.isDefault === true,
        defaultReasoningEffort: display(entry.defaultReasoningEffort) || 'medium',
        supportedReasoningEfforts: efforts,
      };
    }).filter(entry => entry.model);
    const defaultModel = models.find(m => m.isDefault)?.model || models[0]?.model || '';
    const value = { models, defaultModel };
    this.modelsCache = { at: Date.now(), value };
    return value;
  }
  async queue(threadId: string): Promise<CodexQueuedMessage[]> {
    await this.authorize(threadId);
    const result = await this.rpc.request('thread/queue/list', { threadId });
    return list(result.data).map(entry => ({
      id: requireString(entry.id, '排队消息 ID', 80),
      ...(typeof entry.clientUserMessageId === 'string' && { clientUserMessageId: entry.clientUserMessageId }),
      text: extractInputText(entry.input),
    }));
  }
  async enqueue(threadId: string, text: string, attachments: StoredAttachment[] = []) {
    await this.join(threadId);
    await this.authorize(threadId, true);
    const result = await this.rpc.request('thread/queue/add', {
      threadId,
      clientUserMessageId: randomUUID(),
      input: codexInput(text, attachments),
    });
    const queued = result.queuedSubmission && typeof result.queuedSubmission === 'object' ? object(result.queuedSubmission) : null;
    return { queued: true, ...(typeof queued?.id === 'string' && { id: queued.id }) };
  }
  async dequeue(threadId: string, messageId: string, action: 'delete' | 'steer' = 'delete') {
    await this.join(threadId);
    await this.authorize(threadId, true);
    if (action === 'delete') {
      await this.rpc.request('thread/queue/delete', { threadId, queuedSubmissionId: messageId });
      return { deleted: true };
    }
    const listing = await this.rpc.request('thread/queue/list', { threadId });
    const entry = list(listing.data).find(item => item.id === messageId);
    if (!entry) throw new Error('排队消息已不存在或已发送');
    const turn = await this.latestTurn(threadId);
    if (turn?.status === 'inProgress') {
      await this.rpc.request('turn/steer', { threadId, expectedTurnId: requireString(turn.id, '轮次 ID', 200), input: entry.input });
      await this.rpc.request('thread/queue/delete', { threadId, queuedSubmissionId: messageId });
    } else {
      await this.rpc.request('thread/queue/start', { threadId, queuedSubmissionId: messageId });
    }
    return { steered: true };
  }
  async execute(threadId: string, action: () => Promise<unknown>) {
    if (this.busy.has(threadId)) throw new Error('此会话有操作等待确认，请勿重复提交');
    this.busy.add(threadId);
    try { return await action(); } finally { this.busy.delete(threadId); }
  }
  async create(projectId: string, text: string, options?: SendOptions): Promise<CodexCreateResult> {
    this.assertReady();
    const project = this.projects.find(p => p.id === projectId && this.ids.includes(p.id));
    if (!project) throw new Error('共享项目已关闭');
    await this.project(project.root);
    const result = await this.rpc.request('thread/start', {
      cwd: project.root, projectId: project.appProjectId,
      ...await appPermissionOverrides(this.home),
      ...(options?.model && { model: options.model }),
    });
    const thread = await this.metadata(result.thread);
    this.created.add(thread.id); this.threads.set(thread.id, thread); this.joined.add(thread.id);
    this.initialRead.add(thread.id);
    this.unstarted.add(thread.id);
    // Keep a successfully created thread even when its first turn fails or becomes uncertain.
    try { await this.execute(thread.id, () => this.message(thread.id, text, undefined, options)); return { sessionId: thread.id, sent: true }; }
    catch (error) { return { sessionId: thread.id, sent: false, error: errorMessage(error) }; }
  }
  async takeover(saved: Pick<CodexThread, 'id' | 'cwd' | 'projectId'>) {
    this.assertReady(); id(saved.id);
    if (saved.projectId === CODEX_PROJECTLESS.id) {
      if (!this.ids.includes(saved.projectId) || this.projectless.get(saved.id) !== saved.cwd) throw new Error('会话已移出共享项目');
    } else await this.project(saved.cwd);
    // Joining a shared desktop session must preserve its runtime configuration.
    // Supplying sandbox or approval overrides here would change the desktop's task.
    let result: Record<string, unknown>;
    try {
      result = await this.rpc.request('thread/resume', { threadId: saved.id, excludeTurns: true });
    } catch (error) {
      if (/another (app|process)|already (open|loaded)|in use|active writer|locked|ownership/i.test(errorMessage(error))) {
        throw new Error('会话仍由另一个独立进程持有。请让桌面 App 与 Client 连接同一共享服务后重试。原始错误：' + errorMessage(error), { cause: error });
      }
      throw error;
    }
    const thread = await this.metadata(result.thread);
    if (thread.id !== saved.id || thread.cwd !== saved.cwd || !thread.writable) throw new Error('无法加入此会话；请确认桌面与 Client 连接同一共享服务，且该会话允许直接输入');
    this.released.delete(thread.id);
    if (thread.projectId !== CODEX_PROJECTLESS.id) this.created.add(thread.id);
    this.threads.set(thread.id, thread); this.joined.add(thread.id);
    return { sessionId: thread.id };
  }
  async fork(saved: Pick<CodexThread, 'id' | 'cwd'>, lastTurnId?: string) {
    this.assertReady(); id(saved.id); const project = await this.project(saved.cwd);
    // Forks inherit the source chat, including its permission configuration.
    const result = await this.rpc.request('thread/fork', { threadId: saved.id, excludeTurns: true, deferGoalContinuation: true,
      ...(lastTurnId && { lastTurnId: requireString(lastTurnId, '分支轮次', 200) }) });
    const thread = await this.metadata(result.thread);
    if (thread.id === saved.id || thread.cwd !== saved.cwd || !thread.writable) throw new Error('分叉结果不匹配；未发送任何消息，请在本机核对');
    this.created.add(thread.id); this.threads.set(thread.id, thread); this.joined.add(thread.id);
    // Keep the created fork reachable even if its project assignment fails; the
    // caller must show partial success and must not retry by creating another fork.
    try { await this.rpc.request('thread/metadata/update', { threadId: thread.id, projectId: project.appProjectId }); }
    catch (error) { return { sessionId: thread.id, error: `分叉已创建，但项目归属保存失败；重连后可能不可见，未发送消息：${errorMessage(error)}` }; }
    return { sessionId: thread.id };
  }
  async release(threadId: string) {
    const thread = await this.authorize(threadId, true), turn = await this.latestTurn(threadId);
    if (!['idle', 'systemError'].includes(thread.status) || turn?.status === 'inProgress') throw new Error('请先停止任务或等待完成，再断开网页会话');
    const result = await this.rpc.request('thread/unsubscribe', { threadId });
    if (!['unsubscribed', 'notLoaded'].includes(String(result.status))) throw new Error('此连接没有持有会话订阅，未确认释放');
    this.released.add(threadId);
    this.joined.delete(threadId); this.threads.delete(threadId); this.live.delete(threadId);
    this.hookRuns.delete(threadId);
    this.asyncQuestions.delete(threadId); this.userInputs.delete(threadId);
    this.tokenUsage.delete(threadId); this.turnDiffs.delete(threadId); this.threadModes.delete(threadId);
    for (const key of this.reasoningParts.keys()) if (key.startsWith(`${threadId}:`)) this.reasoningParts.delete(key);
    for (const [key, request] of this.requests) if (request.threadId === threadId) this.requests.delete(key);
    return { released: true };
  }
  async message(threadId: string, text: string, expectedTurnId?: string, options?: SendOptions, validateTurn?: (turn: Record<string, unknown> | undefined) => void) {
    await this.join(threadId);
    const thread = await this.authorize(threadId, true), turn = await this.latestTurn(threadId);
    validateTurn?.(turn);
    const active = turn?.status === 'inProgress';
    if (expectedTurnId) {
      if (!active || turn.id !== expectedTurnId) throw new Error('运行轮次已变化，请刷新后再补充');
      await this.rpc.request('turn/steer', { threadId, expectedTurnId, input: codexInput(text, options?.attachments) });
    } else {
      if (!['idle', 'systemError'].includes(thread.status) || active) throw new Error('会话正在执行，请使用“补充当前任务”或先停止');
      const currentMode = this.threadModes.get(threadId) ?? 'default';
      const requestedMode = options?.collaborationMode;
      const collaborationMode = requestedMode && (requestedMode === 'plan' || currentMode === 'plan')
        ? await this.resolveCollaborationMode(requestedMode, options?.model ?? thread.model, options?.effort ?? thread.reasoningEffort)
        : undefined;
      await this.rpc.request('turn/start', {
        threadId, input: codexInput(text, options?.attachments),
        ...(options?.model && { model: options.model }),
        ...(options?.effort && { effort: options.effort }),
        ...(collaborationMode && { collaborationMode }),
      });
      if (requestedMode) this.threadModes.set(threadId, requestedMode);
      if (options?.model) thread.model = options.model;
      if (options?.effort) thread.reasoningEffort = options.effort;
      this.unstarted.delete(threadId);
      this.setThreadStatus(threadId, 'active');
    }
    return { accepted: true };
  }
  async stop(threadId: string, expectedTurnId: string) {
    await this.authorize(threadId, true);
    const turn = await this.latestTurn(threadId);
    if (!expectedTurnId || turn?.status !== 'inProgress' || turn.id !== expectedTurnId) throw new Error('运行轮次已变化，请刷新后再停止');
    await this.rpc.request('turn/interrupt', { threadId, turnId: expectedTurnId });
    return { accepted: true };
  }
  private questionsForTurn(threadId: string, turnId: string) {
    let questions = this.asyncQuestions.get(threadId);
    if (questions?.turnId !== turnId) {
      questions = new CodexAsyncQuestions(turnId);
      this.asyncQuestions.set(threadId, questions);
    }
    return questions;
  }
  private async readAsyncQuestions(threadId: string, turnId: string, firstPage: Record<string, unknown>) {
    const questions = this.questionsForTurn(threadId, turnId);
    const cursors = new Set<string>();
    let page = firstPage;
    // Recover an already-open native panel when joining midway through a long
    // turn. Later polls and live events maintain it without rescanning history.
    while (true) {
      if (!this.ready || this.asyncQuestions.get(threadId) !== questions) return;
      const entries = list(page.data);
      for (const entry of entries) if (entry.turnId === turnId) questions.observe(entry.item);
      if (questions.historyLoaded || page.nextCursor === null || entries.some(entry => entry.turnId !== turnId)) break;
      const next = requireString(page.nextCursor, '问题历史游标', 4096);
      if (cursors.has(next) || cursors.size >= 100) throw new Error('问题历史分页异常，请在本机处理');
      cursors.add(next);
      page = await this.rpc.request('thread/items/list', { threadId, limit: 100, sortDirection: 'desc', cursor: next });
    }
    questions.historyLoaded = true;
  }
  private notification(method: string, params: Record<string, unknown>) {
    const threadId = display(params.threadId);
    if (method === 'serverRequest/resolved') this.incoming.delete(params.requestId as RpcId);
    if (!this.threads.has(threadId)) return;
    if (method === 'turn/started') {
      this.notices.delete(threadId); this.unstarted.delete(threadId); this.turnDiffs.delete(threadId); this.setThreadStatus(threadId, 'active');
      const turn = object(params.turn);
      if (typeof turn.id === 'string') this.questionsForTurn(threadId, turn.id);
    }
    if (method === 'thread/status/changed') {
      try { this.setThreadStatus(threadId, this.parseThreadStatus(params.status)); } catch { /* ignore unsupported status */ }
      return;
    }
    if (method === 'serverRequest/resolved') for (const [key, request] of this.requests) {
      if (request.threadId === threadId && request.wireId === params.requestId) {
        this.completeUserInput(threadId, request);
        this.requests.delete(key);
      }
    }
    if (method === 'thread/tokenUsage/updated' && params.tokenUsage) {
      const usage = object(params.tokenUsage);
      const last = usage.last && typeof usage.last === 'object' ? object(usage.last) : null;
      const total = usage.total && typeof usage.total === 'object' ? object(usage.total) : null;
      const used = Number(last?.totalTokens ?? 0);
      const limit = typeof usage.modelContextWindow === 'number' && Number.isFinite(usage.modelContextWindow) ? usage.modelContextWindow : null;
      const totalTokens = Number(total?.totalTokens ?? used);
      if (Number.isFinite(used)) this.tokenUsage.set(threadId, { used, limit, total: Number.isFinite(totalTokens) ? totalTokens : used });
      return;
    }
    if (method === 'turn/diff/updated') {
      this.turnDiffs.set(threadId, bounded(display(params.diff)));
      return;
    }
    if (method === 'thread/settings/updated') {
      const cached = this.threads.get(threadId);
      if (cached) {
        if (typeof params.model === 'string') cached.model = params.model;
        if (typeof params.effort === 'string') cached.reasoningEffort = params.effort;
      }
      return;
    }
    if (method === 'turn/completed') {
      const turn = object(params.turn);
      for (const [key, request] of this.incoming) if (request.threadId === threadId) this.incoming.delete(key);
      for (const [key, request] of this.requests) if (request.threadId === threadId && request.turnId === turn.id) {
        this.completeUserInput(threadId, request);
        this.requests.delete(key);
      }
      this.live.delete(threadId);
      for (const key of this.reasoningParts.keys()) if (key.startsWith(`${threadId}:`)) this.reasoningParts.delete(key);
      this.setThreadStatus(threadId, 'idle');
    }
    const rows = this.live.get(threadId) || new Map<string, CodexMessage>();
    if (method === 'hook/started' || method === 'hook/completed') {
      const hookRun = publicHookRun(params.run), turnId = display(params.turnId);
      if (hookRun && turnId) {
        const key = turnId + ':hook:' + hookRun.id;
        const hooks = this.hookRuns.get(threadId) || new Map<string, CodexMessage>();
        hooks.set(key, { id: key, role: '钩子', kind: 'tool', text: '', turnId, hookRun });
        while (hooks.size > 200) hooks.delete(hooks.keys().next().value!);
        this.hookRuns.set(threadId, hooks);
        return;
      }
    }
    if (method === 'item/started' || method === 'item/completed') {
      const turnId = display(params.turnId), raw = object(params.item);
      const questions = this.asyncQuestions.get(threadId);
      if (turnId && (!questions || questions.turnId === turnId)) {
        try { this.questionsForTurn(threadId, turnId).observe(raw); }
        catch (error) { this.notices.set(threadId, errorMessage(error)); }
      }
      let row = publicItem(params.item, turnId, this.threads.get(threadId)?.cwd);
      // A reasoning item without a public summary yet still shows that Codex is thinking.
      if (!row && raw.type === 'reasoning' && method === 'item/started' && typeof raw.id === 'string' && raw.id && raw.id.length <= 200) {
        row = { id: `${turnId}:${raw.id}`, role: '思考', kind: 'reasoning', text: '', turnId: turnId.slice(0, 200) };
      }
      if (row) {
        const previous = rows.get(row.id), now = Date.now();
        if (method === 'item/started' && !row.status) row.status = 'inProgress';
        if (method === 'item/completed' && !row.status) row.status = 'completed';
        row.startedAt ??= previous?.startedAt ?? (method === 'item/started' ? now : undefined);
        if (method === 'item/completed') row.completedAt ??= now;
        rows.set(row.id, row);
      } else if (method === 'item/completed' && typeof raw.id === 'string') {
        rows.delete(`${turnId}:${raw.id}`);
      }
      if (method === 'item/completed') this.reasoningParts.delete(`${threadId}:${turnId}:${display(raw.id)}`);
    } else if (method === 'item/agentMessage/delta') {
      const key = `${display(params.turnId)}:${display(params.itemId)}`, previous = rows.get(key);
      // Deltas alone do not establish a public message phase; wait for item/started.
      if (previous?.role === 'Codex') rows.set(key, { ...previous, text: bounded(previous.text + display(params.delta)) });
    } else if (method === 'item/reasoning/summaryPartAdded' || method === 'item/reasoning/summaryTextDelta') {
      // STRICT PRIVACY: only public summaryTextDelta is accepted; reasoning/textDelta (raw content) is ignored.
      const turnId = display(params.turnId), itemId = display(params.itemId);
      if (!turnId || !itemId) return;
      const partKey = `${threadId}:${turnId}:${itemId}`;
      const parts = this.reasoningParts.get(partKey) || [];
      const index = typeof params.summaryIndex === 'number' && params.summaryIndex >= 0 && params.summaryIndex < 32 ? params.summaryIndex : 0;
      while (parts.length <= index) parts.push('');
      if (method === 'item/reasoning/summaryTextDelta') parts[index] += display(params.delta);
      this.reasoningParts.set(partKey, parts);
      const summaryText = parts.filter(part => part.trim().length > 0).join('\n\n');
      if (summaryText) {
        const key = `${turnId}:${itemId}`, previous = rows.get(key);
        rows.set(key, { id: key, role: '思考', kind: 'reasoning', status: 'inProgress', text: bounded(summaryText), turnId: turnId.slice(0, 200),
          startedAt: previous?.startedAt ?? Date.now() });
      }
    } else if (method === 'item/commandExecution/outputDelta') {
      const key = `${display(params.turnId)}:${display(params.itemId)}`, previous = rows.get(key);
      if (previous?.kind === 'command') rows.set(key, { ...previous, text: bounded(previous.text + display(params.delta)) });
    } else if (method === 'item/plan/delta') {
      const key = `${display(params.turnId)}:${display(params.itemId)}`, previous = rows.get(key);
      if (previous?.kind === 'plan') rows.set(key, { ...previous, text: bounded(previous.text + display(params.delta)) });
    }
    while (rows.size > 40) rows.delete(rows.keys().next().value!);
    if (rows.size) this.live.set(threadId, rows);
  }
  private async serverRequest(wireId: RpcId, method: string, params: Record<string, unknown>) {
    if ([...this.requests.values()].some(r => r.wireId === wireId) || this.incoming.has(wireId)) return;
    const threadId = display(params.threadId);
    // The shared backend fans requests out to local clients. Only the desktop
    // handles its dynamic tools and approvals outside our joined project threads.
    if (!this.threads.has(threadId) || !(this.joined.has(threadId) || this.joining.has(threadId))
      || !['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/tool/requestUserInput'].includes(method)) return;
    const token = Symbol();
    this.incoming.set(wireId, { threadId, token });
    try {
      if (this.requests.size + this.incoming.size > 32) throw new Error('待处理请求过多');
      await this.authorize(threadId, true);
      const turnId = requireString(params.turnId, '审批轮次', 200);
      const view: CodexRequest = { id: randomUUID(), kind: 'approval', title: '', details: '', decisions: [], questions: [] };
      if (method === 'item/commandExecution/requestApproval') {
        view.title = '命令执行审批'; view.details = JSON.stringify(params, null, 2);
        const decisions = params.availableDecisions ?? ['accept', 'decline', 'cancel'];
        if (!Array.isArray(decisions)) throw new Error('审批选项无效');
        view.decisions = ['accept', 'decline', 'cancel'].filter(choice => decisions.includes(choice));
      } else if (method === 'item/fileChange/requestApproval') {
        view.title = '文件修改审批';
        const result = await this.rpc.request('thread/items/read', { threadId, turnId, itemIds: [requireString(params.itemId, '条目 ID', 200)] });
        const item = list(result.data).map(entry => object(entry.item)).find(item => item.id === params.itemId && item.type === 'fileChange');
        if (!item) throw new Error('无法读取待审批修改，请在本机处理');
        view.details = JSON.stringify({ reason: params.reason, grantRoot: params.grantRoot, changes: item.changes }, null, 2);
        // grantRoot has session-wide semantics; remote approval only grants one action.
        view.decisions = params.grantRoot ? ['decline', 'cancel'] : ['accept', 'decline', 'cancel'];
      } else if (method === 'item/tool/requestUserInput') {
        view.kind = 'input'; view.title = 'Codex 需要你的回答';
        view.questions = list(params.questions).map(q => ({ id: requireString(q.id, '问题 ID', 200),
          ...(typeof q.header === 'string' && q.header && { header: q.header.slice(0, 200) }),
          question: requireString(q.question, '问题', 8000),
          options: q.options == null ? [] : list(q.options).map(o => ({ label: requireString(o.label, '选项', 2000), description: display(o.description) })), secret: q.isSecret === true }));
        if (!view.questions.length || view.questions.length > 20 || new Set(view.questions.map(q => q.id)).size !== view.questions.length) throw new Error('问题数量或 ID 无效');
      }
      // Never show truncated permission details next to an Accept button.
      const pendingBytes = [...this.requests.values()].reduce((size, request) => size + Buffer.byteLength(JSON.stringify(request.view)), 0);
      if (Buffer.byteLength(JSON.stringify(view)) + pendingBytes > 128 * 1024) throw new Error('审批内容过大，请在本机处理');
      const turn = await this.latestTurn(threadId);
      if (turn?.status !== 'inProgress' || turn.id !== turnId) throw new Error('审批轮次已结束');
      if (!this.ready || this.incoming.get(wireId)?.token !== token) return;
      const callId = method === 'item/tool/requestUserInput'
        ? (typeof params.itemId === 'string' && params.itemId ? params.itemId.slice(0, 200) : String(wireId))
        : undefined;
      this.requests.set(view.id, { wireId, threadId, turnId, view, ...(callId && { callId }) });
      if (method === 'item/tool/requestUserInput' && callId) {
        this.recordUserInput(threadId, turnId, callId, view);
      }
    } catch (error) {
      if (this.threads.has(threadId)) this.notices.set(threadId, errorMessage(error));
      // Keep the desktop's prompt actionable if we cannot present it locally.
    } finally { if (this.incoming.get(wireId)?.token === token) this.incoming.delete(wireId); }
  }
  async respond(threadId: string, args: Record<string, unknown>) {
    await this.authorize(threadId, true);
    const request = this.requests.get(String(args.id));
    if (!request) return this.respondAsyncQuestion(threadId, args);
    if (request.threadId !== threadId) throw new Error('审批已过期或不属于此会话');
    const turn = await this.latestTurn(threadId);
    if (this.requests.get(request.view.id) !== request || turn?.status !== 'inProgress' || turn.id !== request.turnId) throw new Error('审批轮次已结束');
    let result: unknown;
    if (request.view.kind === 'approval') {
      if (!request.view.decisions.includes(String(args.decision))) throw new Error('此审批不接受该决定');
      result = { decision: args.decision };
    } else if (args.skip === true) {
      result = { answers: {} };
    } else {
      result = { answers: inputAnswers(request.view, args.answers) };
    }
    // Claim before writing the frame: concurrent clicks can finish the turn check together.
    this.requests.delete(request.view.id);
    await this.rpc.respond(request.wireId, result);
    if (request.view.kind === 'input') {
      const answerMap = args.skip === true ? undefined : object(object(result).answers);
      this.completeUserInput(threadId, request, answerMap);
    }
    return { submitted: true };
  }
  private async respondAsyncQuestion(threadId: string, args: Record<string, unknown>) {
    // Refresh authoritative items before writing: the desktop may have answered
    // this question already, or a newer turn may have replaced it.
    await this.activity(threadId);
    const questions = this.asyncQuestions.get(threadId);
    const request = questions?.requests.find(request => request.id === args.id);
    if (!questions || !request) throw new Error('询问已过期或不属于此会话');
    const validateTurn = (turn: Record<string, unknown> | undefined) => {
      const current = questions.requests.find(view => view.id === request.id);
      if (turn?.id !== questions.turnId || this.asyncQuestions.get(threadId) !== questions
        || JSON.stringify(current?.questions) !== JSON.stringify(request.questions)) throw new Error('询问已过期或发生变化，请刷新后重试');
    };
    const turn = await this.latestTurn(threadId);
    validateTurn(turn);
    if (args.skip !== true) {
      const text = asyncQuestionReply(request, inputAnswers(request, args.answers));
      // Recheck after message() awaits authorization and current-turn metadata:
      // a desktop answer arriving during those reads must win over this send.
      await this.message(threadId, text, turn?.status === 'inProgress' ? questions.turnId : undefined, undefined, validateTurn);
    }
    // Skipping only dismisses the async panel; it must not interrupt the agent
    // or invent a user answer. Failed sends leave the questions available.
    questions.resolve(request);
    return { submitted: true };
  }
  private recordUserInput(threadId: string, turnId: string, callId: string, view: CodexRequest) {
    const rows = this.userInputs.get(threadId) || new Map<string, CodexMessage>();
    const rowId = `${turnId}:userInput:${callId}`;
    const existing = rows.get(rowId);
    rows.set(rowId, {
      id: rowId,
      role: '提问',
      kind: 'userInput',
      status: 'inProgress',
      text: bounded(view.questions.map(q => q.question).join('\n')),
      qa: view.questions.map(q => ({
        id: q.id,
        ...(q.header && { header: q.header }),
        question: q.question,
        ...(q.options.length && { options: q.options }),
      })),
      callId,
      turnId: turnId.slice(0, 200),
      startedAt: existing?.startedAt ?? Date.now(),
    });
    while (rows.size > 40) rows.delete(rows.keys().next().value!);
    this.userInputs.set(threadId, rows);
  }
  private completeUserInput(threadId: string, request: PendingRequest, answers?: Record<string, unknown>) {
    if (request.view.kind !== 'input' || !request.callId) return;
    const rows = this.userInputs.get(threadId);
    const rowId = `${request.turnId}:userInput:${request.callId}`;
    const row = rows?.get(rowId);
    if (!row || !row.qa?.length) return;
    const qa = row.qa.map(item => {
      const raw = item.id && answers ? answers[item.id] : undefined;
      const entry = raw && typeof raw === 'object' && !Array.isArray(raw) ? object(raw) : null;
      const listVal = entry && Array.isArray(entry.answers) ? entry.answers.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
      const answer = listVal.join('、') || item.answer;
      return answer ? { ...item, answer } : item;
    });
    rows!.set(rowId, { ...row, qa, status: 'completed', completedAt: Date.now() });
  }
  async fileRoot(threadId: string) {
    const thread = await this.authorize(threadId);
    if (thread.projectId === CODEX_PROJECTLESS.id) throw new Error('此会话未共享项目目录');
    return thread.cwd;
  }
  close() {
    this.detail = 'Codex 写入已断开';
    this.closed = true; this.available = false; this.requests.clear(); this.asyncQuestions.clear(); this.incoming.clear();
    this.live.clear(); this.hookRuns.clear(); this.userInputs.clear(); this.reasoningParts.clear(); this.tokenUsage.clear(); this.turnDiffs.clear();
    this.modelsCache = undefined; this.collabCache = undefined; this.threadModes.clear(); this.rpc?.close();
  }
}
