import { checkAgentCall, errorMessage } from '../../shared/agents.ts';
import type { AgentHost, AgentItem, AgentEvent, AgentCall } from '../../shared/agents.ts';
import {
  codexHome, codexProjects, codexThreads, codexHistory, codexRolloutActive, codexRolloutUserInputs,
  type CodexThread, type RolloutProbeEntry, type RolloutUserInputCacheEntry,
} from './store.ts';
import { readLocalFile, readGitSummary } from '../files/read.ts';
import { CODEX_IMAGE_PREFIX, CODEX_INLINE_PREFIX, CODEX_PROJECTLESS, codexAccess, type CodexAccess, type CodexCollaborationMode, type CodexGitSummary } from '../../shared/codex.ts';
import { MAX_FRAME_BYTES } from '../../shared/protocol.ts';
import { CodexControl, mergeUserInputRows } from './control.ts';
import type { AgentStatus } from '../agents/manager.ts';
import type { RpcFactory } from './rpc.ts';
import { uploads, type UploadStore } from '../files/upload.ts';
import { CodexClipboardImages } from './clipboard-images.ts';
import { CodexInlineImages } from './inline-images.ts';

const CATALOG_POLL_MS = 4000;
export const CODEX_READ_ONLY = 'Codex 桌面历史 · 仅查看；启用 App 直连并在 Client 允许远程操作后可继续会话';
function savedOperations(recent: boolean, connected: boolean): AgentItem['operations'] {
  const ops: AgentItem['operations'] = ['history', 'file'];
  if (connected) {
    ops.push('takeover');
    if (!recent) ops.push('fork');
  }
  return ops;
}
export class CodexHost implements AgentHost {
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private items = new Map<string, AgentItem>();
  private control?: CodexControl;
  private createControl?: () => CodexControl;
  private retryAt = 0;
  private retryDelay = CATALOG_POLL_MS;
  private refreshing?: Promise<void>;
  private gitCache = new Map<string, { at: number; value: CodexGitSummary | null }>();
  private rolloutCache = new Map<string, RolloutProbeEntry>();
  private userInputCache = new Map<string, RolloutUserInputCacheEntry>();
  private savedThreads = new Map<string, CodexThread>();
  private clipboardImages = new CodexClipboardImages();
  private inlineImages = new CodexInlineImages();
  private readonly outputRoot?: string;
  constructor(private ids: string[], private publish: (event: AgentEvent) => void, private status: AgentStatus,
    private home = codexHome, access: Partial<CodexAccess> & { codexOutputRoot?: string } = {}, factory?: RpcFactory, private files: UploadStore = uploads) {
    this.outputRoot = access.codexOutputRoot;
    const config = codexAccess(access);
    if (config.codexWriteEnabled) {
      // A replacement transport must respect sessions explicitly released by this host.
      const released = new Set<string>(), created = new Set<string>();
      this.createControl = () => new CodexControl(home, ids, () => this.disconnected(), factory,
        (threadId, runStatus) => this.updateRunStatus(threadId, runStatus), released, created);
    }
  }
  private updateRunStatus(threadId: string, status: string) {
    if (this.closed) return;
    const item = this.items.get(threadId);
    if (!item || item.kind !== 'chat' || item.runStatus === status) return;
    item.runStatus = status;
    this.publish({ type: 'agent-catalog', items: [...this.items.values()], detail: (this.control?.detail || CODEX_READ_ONLY).slice(0, 800) });
  }
  async start() { await this.poll(); }
  private disconnected() {
    if (this.closed) return;
    // Revoke write capabilities immediately; do not wait for the next catalog poll.
    for (const item of this.items.values()) {
      item.writable = false; item.operations = item.kind === 'chat' ? savedOperations(item.projectId === CODEX_PROJECTLESS.id, false) : [];
      item.runStatus = 'disconnected';
    }
    this.publish({ type: 'agent-catalog', items: [...this.items.values()], detail: (this.control?.detail || CODEX_READ_ONLY).slice(0, 800) });
    this.status(this.control?.detail || CODEX_READ_ONLY, [], 'recovering');
    this.retryAt = Date.now() + this.retryDelay;
  }
  async poll() {
    clearTimeout(this.timer);
    await this.withCatalog(async () => {
      if (this.createControl && (!this.control || this.control.health === 'recovering') && Date.now() >= this.retryAt) {
        this.control?.close();
        this.control = this.createControl();
        await this.control.start();
        if (this.closed) return;
        if (this.control.ready) this.retryDelay = CATALOG_POLL_MS;
        else {
          this.retryAt = Date.now() + this.retryDelay;
          this.retryDelay = Math.min(30_000, this.retryDelay * 2);
        }
      }
      await this.refreshCatalog();
    });
    if (!this.closed) this.timer = setTimeout(() => void this.poll(), CATALOG_POLL_MS);
  }
  private async withCatalog(action: () => Promise<void>) {
    if (this.closed) return;
    // Membership-changing writes and polling share one queue. Polling during
    // thread/start can observe an empty rollout and revoke an in-flight create.
    const current = (this.refreshing || Promise.resolve()).then(() => { if (!this.closed) return action(); });
    this.refreshing = current;
    try { await current; } finally { if (this.refreshing === current) this.refreshing = undefined; }
  }
  private async refreshCatalog() {
    try {
      const projects = await codexProjects(this.home);
      const saved = await codexThreads(this.home, this.ids);
      const live = await this.control?.refresh(projects, saved);
      const savedIds = new Set(saved.map(t => t.id));
      this.savedThreads = new Map(saved.map(t => [t.id, t]));
      for (const id of this.rolloutCache.keys()) if (!savedIds.has(id)) this.rolloutCache.delete(id);
      for (const id of this.userInputCache.keys()) if (!savedIds.has(id)) this.userInputCache.delete(id);
      const rolloutStatus = new Map<string, boolean>();
      const probeTargets = saved.filter(t => !this.control?.ready || !live?.has(t.id));
      for (let i = 0; i < probeTargets.length; i += 16) {
        await Promise.all(probeTargets.slice(i, i + 16).map(async thread => {
          rolloutStatus.set(thread.id, await codexRolloutActive(this.home, thread, this.rolloutCache));
        }));
      }
      const items: AgentItem[] = saved.map(thread => {
        const recent = thread.projectId === CODEX_PROJECTLESS.id;
        const project = recent ? CODEX_PROJECTLESS : projects.find(p => p.id === thread.projectId)!;
        return { id: thread.id, title: thread.title, project: project.name, projectId: project.id,
          kind: 'chat' as const, writable: false, operations: savedOperations(recent, Boolean(this.control?.ready)),
          ...(rolloutStatus.get(thread.id) && { runStatus: 'active' }),
          updatedAt: thread.updatedAt };
      });
      if (this.control?.ready) {
        for (const thread of live?.values() || []) {
          const recent = thread.projectId === CODEX_PROJECTLESS.id;
          const project = recent ? CODEX_PROJECTLESS : projects.find(p => p.id === thread.projectId)!;
          const index = items.findIndex(item => item.id === thread.id);
          const updatedAt = thread.updatedAt ?? (index >= 0 ? items[index].updatedAt : undefined);
          const item: AgentItem = { id: thread.id, kind: 'chat', title: thread.title, project: project.name, projectId: project.id,
            writable: thread.writable, runStatus: thread.status,
            ...(updatedAt !== undefined && Number.isSafeInteger(updatedAt) && { updatedAt }),
            operations: ['activity', 'file', ...(thread.writable ? ['message', 'steer', 'stop', 'respond', 'release', 'models', 'queue', 'dequeue', 'upload', 'compact', 'archive', 'mcp', 'status', ...(recent ? [] : ['fork'] as const)] as const : recent ? ['takeover'] as const : ['takeover', 'fork'] as const)] };
          if (index < 0) items.push(item); else items[index] = item;
        }
      }
      if (this.control) for (const project of projects.filter(p => this.ids.includes(p.id))) items.unshift({ id: project.id, kind: 'project',
        title: '新建 Codex 会话', project: project.name, projectId: project.id, writable: this.control.ready, operations: this.control.ready ? ['create', 'models', 'upload', 'mcp', 'status'] : [] });
      if (items.length > 512) throw new Error('Codex 共享目录超过 512 项，请减少共享项目');
      const position = new Map(projects.map((project, index) => [project.id, index]));
      items.sort((a, b) => (position.get(a.projectId!) ?? projects.length) - (position.get(b.projectId!) ?? projects.length));
      if (this.closed) return;
      this.items = new Map(items.map(item => [item.id, item]));
      const detail = this.control?.detail || CODEX_READ_ONLY;
      this.publish({ type: 'agent-catalog', items, detail: detail.slice(0, 800) });
      this.status(detail, [], this.control?.health ?? 'readable');
    } catch (error) {
      if (this.closed) return;
      this.items.clear();
      const detail = '读取 Codex 会话失败：' + errorMessage(error);
      this.publish({ type: 'agent-catalog', items: [], detail: detail.slice(0, 800) });
      this.status(detail, [], 'recovering');
    }
  }
  async handle(call: AgentCall) {
    if (['create', 'takeover', 'fork', 'release', 'archive'].includes(call.op)) return this.withCatalog(() => this.handleCall(call));
    return this.handleCall(call);
  }
  private async handleCall(call: AgentCall) {
    try {
      const item = this.items.get(call.sessionId);
      if (!item || this.closed) throw new Error('Codex 共享入口已关闭');
      const write = checkAgentCall(item, call.op, call.args);
      const control = this.control;
      if (control && ['create', 'message', 'steer', 'stop', 'respond', 'activity', 'takeover', 'fork', 'release', 'models', 'queue', 'dequeue', 'upload', 'compact', 'archive', 'mcp', 'status'].includes(call.op)) {
        const action = async () => {
          // The browser cannot supply a cwd, endpoint, sandbox override or arbitrary RPC.
          if (write && item.projectId === CODEX_PROJECTLESS.id && call.op !== 'takeover') {
            const saved = (await codexThreads(this.home, [CODEX_PROJECTLESS.id])).find(t => t.id === item.id);
            if (!saved || saved.cwd !== this.savedThreads.get(item.id)?.cwd) throw new Error('会话已移出共享范围');
          }
          if (call.op === 'models') return control.models();
          if (call.op === 'mcp') return control.mcpStatus();
          if (call.op === 'status') return control.threadStatus(item.id);
          if (call.op === 'upload') return this.files.chunk(call.args);
          const attachments = this.files.resolve(call.args.attachments);
          if (call.op === 'queue') return control.queue(item.id);
          if (call.op === 'dequeue') return control.dequeue(item.id, String(call.args.messageId), call.args.action === 'steer' ? 'steer' : 'delete');
          if (call.op === 'create') {
            return control.create(item.id, String(call.args.text), {
              ...(typeof call.args.model === 'string' && { model: call.args.model }),
              ...(typeof call.args.effort === 'string' && { effort: call.args.effort }),
              ...(typeof call.args.collaborationMode === 'string' && { collaborationMode: call.args.collaborationMode as CodexCollaborationMode }),
              attachments,
            });
          }
          if (call.op === 'takeover' || call.op === 'fork') {
            // Re-read authoritative membership at click time; stale catalogs cannot grant access.
            const saved = (await codexThreads(this.home, this.ids)).find(t => t.id === item.id);
            if (!saved || saved.projectId !== item.projectId) throw new Error('会话已移出共享项目');
            return call.op === 'takeover' ? control.takeover(saved) : control.fork(saved, call.args.lastTurnId as string | undefined);
          }
          if (call.op === 'release') return control.release(item.id);
          if (call.op === 'compact') return control.compact(item.id);
          if (call.op === 'archive') return control.archive(item.id);
          if (call.op === 'activity') {
            const activity = await control.activity(item.id, call.args.cursor as string | undefined);
            const savedThread = this.savedThreads.get(item.id);
            if (savedThread) {
              const qaRows = await codexRolloutUserInputs(this.home, savedThread, this.userInputCache);
              if (qaRows.length) activity.messages = mergeUserInputRows(activity.messages, qaRows);
            }
            this.inlineImages.remember(item.id, activity.messages);
            activity.messages = await this.clipboardImages.referenceRows(item.id, activity.messages);
            if (!call.args.cursor && item.projectId !== CODEX_PROJECTLESS.id) {
              const root = await control.fileRoot(item.id).catch(() => '');
              if (root) activity.git = await this.cachedGit(root);
            }
            return activity;
          }
          if (call.op === 'stop') return control.stop(item.id, String(call.args.expectedTurnId || ''));
          if (call.op === 'respond') return control.respond(item.id, call.args);
          if (call.op === 'message' && call.args.delivery === 'queue') return control.enqueue(item.id, String(call.args.text), attachments);
          return control.message(item.id, String(call.args.text), call.op === 'steer' ? String(call.args.expectedTurnId) : undefined, {
            ...(typeof call.args.model === 'string' && { model: call.args.model }),
            ...(typeof call.args.effort === 'string' && { effort: call.args.effort }),
            ...(typeof call.args.collaborationMode === 'string' && { collaborationMode: call.args.collaborationMode as CodexCollaborationMode }),
            attachments,
          });
        };
        const value = write ? await control.execute(item.id, action) : await action();
        // Confirm the mutation before a catalog read. A newly created rollout
        // can still be flushing; a read failure must not erase its acknowledged ID.
        this.result(call.requestId, value);
        // A never-started thread may disappear on unsubscribe; acknowledge before
        // catalog removal detaches its viewer and cancels outstanding requests.
        if (['create', 'takeover', 'fork', 'release', 'archive'].includes(call.op)) await this.refreshCatalog();
        return;
      }
      const thread = (await codexThreads(this.home, this.ids)).find(t => t.id === call.sessionId);
      if (call.op === 'file' && String(call.args.path).startsWith(CODEX_INLINE_PREFIX)) {
        const live = control?.ready && item.operations.includes('activity') ? control : undefined;
        if (thread?.projectId !== item.projectId) {
          if (thread || !live || item.projectId === CODEX_PROJECTLESS.id) throw new Error('会话已移出共享范围');
          await live.fileRoot(item.id);
        }
        this.result(call.requestId, await this.inlineImages.preview(item.id, call.args, {
          history: thread && (async before => (await codexHistory(this.home, thread, { before })).messages ?? []),
          live: live && (({ turnId, itemId }) => live.imageMessage(item.id, turnId, itemId)),
        }));
        return;
      }
      const clipboard = call.op === 'file' && String(call.args.path).startsWith(CODEX_IMAGE_PREFIX);
      if (call.op === 'file' && item.projectId === CODEX_PROJECTLESS.id) {
        if (thread?.projectId !== item.projectId) throw new Error('会话已移出共享范围');
        // The desktop supplies the default output folder. A recent chat's cwd can be unrelated.
        const value = clipboard ? await this.clipboardImages.preview(item.id, call.args)
          : await readLocalFile(this.outputRoot ? [this.outputRoot] : [], call.args);
        this.result(call.requestId, value); return;
      }
      if (call.op === 'file' && control?.ready && item.operations.includes('activity')) {
        // Files this browser attached open alongside project files (no Git diff).
        const roots = [await control.fileRoot(item.id), ...(call.args.view !== 'diff' ? [this.files.root] : [])];
        this.result(call.requestId, clipboard ? await this.clipboardImages.preview(item.id, call.args) : await readLocalFile(roots, call.args)); return;
      }
      if (!thread || thread.projectId !== item.projectId) throw new Error('会话已移出共享项目');
      if (call.op === 'history') {
        const page = await codexHistory(this.home, thread, call.args);
        if (page.messages) {
          this.inlineImages.remember(item.id, page.messages);
          page.messages = await this.clipboardImages.referenceRows(item.id, page.messages);
        }
        this.result(call.requestId, page); return;
      }
      const value = clipboard ? await this.clipboardImages.preview(item.id, call.args)
        : await readLocalFile([thread.cwd, ...(call.args.view !== 'diff' ? [this.files.root] : [])], call.args);
      this.result(call.requestId, value);
    } catch (error) {
      if (!this.closed) this.publish({ type: 'agent-result', requestId: call.requestId, error: errorMessage(error).slice(0, 800) });
    }
  }
  private async cachedGit(root: string): Promise<CodexGitSummary | null> {
    const cached = this.gitCache.get(root);
    if (cached && Date.now() - cached.at < 4000) return cached.value;
    try {
      const value = await readGitSummary(root);
      this.gitCache.set(root, { at: Date.now(), value });
      return value;
    } catch { return null; }
  }
  private result(requestId: string, value: unknown) {
    if (Buffer.byteLength(JSON.stringify(value)) > MAX_FRAME_BYTES - 4096) throw new Error('Codex 返回内容超过传输上限，请在本机查看');
    if (!this.closed) this.publish({ type: 'agent-result', requestId, value });
  }
  close() { this.closed = true; clearTimeout(this.timer); this.control?.close(); this.items.clear(); this.gitCache.clear(); this.rolloutCache.clear(); this.userInputCache.clear(); this.savedThreads.clear(); }
}
