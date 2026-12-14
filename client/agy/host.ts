import type { Activity, ConversationPage } from '../../shared/conversation.ts';
import type { AgentCall, AgentItem } from '../../shared/agents.ts';
import type { ConversationSummary, SidecarCall } from './types.ts';
import type { PluginReport } from './plugins.ts';
import type { AgentConfig } from '../agents/antigravity.ts';
import type { AgentHealth } from '../agents/manager.ts';
type ChatItem = Omit<AgentItem, 'operations'>;
import { errorMessage } from '../../shared/errors.ts';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { installSidecar, sessionsEnabled } from './sidecar-config.ts';
import { AGY_IMAGE_PREFIX, AGY_PROJECTLESS, checkAgyCall } from '../../shared/agy.ts';
import { MAX_FRAME_BYTES } from '../../shared/protocol.ts';
import { configDir, projects, dataDir, history, conversations, readHistoryImage } from './store.ts';
import { deliver, endpoint } from './sidecar/ipc.ts';
import { PluginPanels } from './plugins.ts';
import { localUsage } from './usage.ts';
import { readLocalFile } from '../files/read.ts';
import { uploads } from '../files/upload.ts';

const POLL_MS = 4000;
const CATALOG_RESYNC_MS = 30_000;

async function readActivity(id: string, start: number) {
  if (!await sessionsEnabled(configDir)) return;
  const socket = await endpoint(dataDir);
  if (!socket?.userTurns) throw new Error('本机会话扩展未连接');
  return deliver<Activity[]>(socket, { op: 'activity', id, start });
}

export class AgyHost {
  readonly projectIds: string[];
  readonly plugins: PluginPanels;
  chats = new Map<string, ChatItem>();
  chatDetail = '';
  pluginDetail = '';
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private closed = false;
  private signature = '';
  private lastPublished = 0;
  private chatHealth?: AgentHealth;
  private sidecarInstalled = false;
  private canFork = false;
  private usageRequest: ReturnType<typeof localUsage> | null = null;
  private usageRefreshing = false;
  private usageRefreshAt = 0;
  private publish: (event: Record<string, unknown>) => boolean;
  private status: (detail: string, reports?: PluginReport[], health?: AgentHealth) => void;
  /** @param {{ projectIds?: string[], pluginIds?: string[] }} config */
  constructor({ projectIds = [], pluginIds = [] }: AgentConfig, publish: (event: Record<string, unknown>) => boolean, status: (detail: string, reports?: PluginReport[], health?: AgentHealth) => void) {
    this.projectIds = projectIds; this.publish = publish; this.status = status;
    this.plugins = new PluginPanels(pluginIds, { projectIds });
    this.chats = new Map();
    this.chatDetail = this.pluginDetail = '';
    this.timers = new Set();
  }

  async refreshChats() {
    const names = new Map((await projects()).filter(p => this.projectIds.includes(p.id)).map(p => [p.id, p.name]));
    let socket, chatDetail;
    let health: AgentHealth | undefined;
    try {
      chatDetail = '在 LinkDeck 桌面端的「Agent」面板中打开「允许手机新建和续聊」';
      if (await sessionsEnabled(configDir)) {
        health = 'recovering';
        // A packaged client and a development client can share one AGY profile.
        // Rewriting its manifest on every poll repeatedly restarts the extension.
        if (!this.sidecarInstalled) {
          await installSidecar(configDir);
          this.sidecarInstalled = true;
        }
        socket = await endpoint(dataDir);
        if (socket?.userTurns) health = 'writable';
        if (!socket) chatDetail = '开关已开启，等待本机 Antigravity 连接扩展';
        else chatDetail = socket.userTurns ? '可新建和继续会话' : '开关已开启，正在等待 Antigravity 加载更新后的会话扩展';
      } else this.sidecarInstalled = false;
    } catch (error) {
      health = 'recovering';
      chatDetail = '会话扩展连接失败：' + errorMessage(error);
    }
    const items = new Map<string, ChatItem>();
    for (const [projectId, project] of names) {
      const id = 'project.' + createHash('sha256').update(projectId).digest('hex');
      items.set(id, { kind: 'project', id, project, projectId, title: '新建会话', writable: Boolean(socket?.userTurns) });
    }
    // The recent group shares transcripts but has no project root or creation entry.
    if (this.projectIds.includes(AGY_PROJECTLESS.id)) names.set(AGY_PROJECTLESS.id, AGY_PROJECTLESS.name);
    for (const row of await conversations(dataDir, [...names.keys()])) {
      const updatedAt = Date.parse(row.modified);
      items.set(row.id, { id: row.id, kind: 'chat', title: (row.title || row.id).slice(0, 256),
        project: names.get(row.projectId)!, projectId: row.projectId, updatedAt, writable: Boolean(socket?.userTurns), runStatus: row.runStatus });
    }
    this.chats = items;
    this.canFork = Boolean(socket?.userTurns && socket.fork);
    this.chatDetail = chatDetail;
    this.chatHealth = health;
  }

  async poll(plugins: boolean) {
    try {
      if (plugins) {
        const errors = await this.plugins.refresh();
        this.pluginDetail = [`已发现 ${this.plugins.items.size} 个共享插件面板`, ...errors].join(' · ');
      } else await this.refreshChats();
    } catch (error) {
      if (plugins) {
        this.plugins.items.clear();
        this.pluginDetail = '读取插件失败：' + errorMessage(error);
        this.plugins.reports = new Map(this.plugins.ids.map(id => [id, {
          id, status: 'error', panelCount: 0, detail: this.pluginDetail.slice(0, 1200),
        }]));
      }
      else { this.chatHealth = 'recovering'; this.chats.clear(); this.chatDetail = '读取会话失败：' + errorMessage(error); }
    }
    if (this.closed) return;
    try {
      this.publishCatalog();
    } catch (error) {
      this.signature = '';
      this.status('会话目录同步失败，将自动重试：' + errorMessage(error), [...this.plugins.reports.values()], 'recovering');
    }
    if (this.closed) return;
    const timer = setTimeout(() => { this.timers.delete(timer); void this.poll(plugins); }, POLL_MS);
    this.timers.add(timer);
  }

  private publishCatalog() {
    const items = [...this.chats.values(), ...this.plugins.items.values()];
    // Keep shared projects and plugin entry points accessible when history hits the wire limit,
    // and retain running and most recent chats first within the 512-item budget.
    items.sort((a, b) => {
      const aChat = Number(a.kind === 'chat'), bChat = Number(b.kind === 'chat');
      if (aChat !== bChat) return aChat - bChat;
      if (!aChat) return 0;
      const aRun = Number(a.runStatus === 'CASCADE_RUN_STATUS_RUNNING');
      const bRun = Number(b.runStatus === 'CASCADE_RUN_STATUS_RUNNING');
      if (aRun !== bRun) return bRun - aRun;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    let detail = [this.chatDetail, this.pluginDetail].filter(Boolean).join(' · ');
    if (items.length > 512) detail += ' · 共享入口超过 512 个，仅展示前 512 个';
    const catalog = items.slice(0, 512).map(({ id, kind, title, project, projectId, updatedAt, writable, runStatus }) => ({ id, kind, title, project, projectId, updatedAt, writable, runStatus }));
    const reports = [...this.plugins.reports.values()];
    const signature = JSON.stringify([catalog, detail, reports, this.canFork]);
    // Periodically resend the snapshot so a stale Web catalog can converge even without local edits.
    if (this.signature === signature && Date.now() - this.lastPublished < CATALOG_RESYNC_MS) return;
    if (this.publish({ type: 'agy-catalog', items: catalog, chatDetail: this.chatDetail.slice(0, 800), canFork: this.canFork }) === false) {
      throw new Error('中转连接不可用');
    }
    this.lastPublished = Date.now();
    this.signature = signature;
    this.status(detail, reports, this.chatHealth ?? 'readable');
  }

  start() {
    if (this.projectIds.length) void this.poll(false);
    if (this.plugins.ids.length) void this.poll(true);
  }

  async addLiveActivity(page: ConversationPage, chat: ConversationSummary, read = readActivity) {
    page.runStatus = chat.runStatus;
    const start = Math.max(0, chat.lastInput || 0, (chat.stepCount || 0) - 160);
    try {
      const steps = await read(chat.id, start);
      if (!steps || this.closed) return;
      const times = new Map(steps.map(step => {
        const timing = { ...step };
        delete timing.row;
        return [step.index, timing];
      }));
      for (const row of page.messages || []) Object.assign(row, times.get(row.index!));
      page.live = { start: steps[0]?.index ?? start, end: steps.length ? steps.at(-1)!.index + 1 : start,
        rows: steps.flatMap(step => step.row ? [step.row] : []),
        ...(steps.some(step => step.truncated) && { truncated: true }) };
    } catch (error) {
      // Keep saved history readable, but surface a missing live feed explicitly.
      page.timingError = '实时输出暂不可用：' + errorMessage(error);
    }
  }

  readUsage(refresh: boolean | undefined, read = localUsage): ReturnType<typeof localUsage> {
    if (this.closed) return Promise.reject(new Error('共享入口已关闭'));
    if (this.usageRequest) {
      if (!refresh || this.usageRefreshing) return this.usageRequest;
      // An explicit refresh still runs if it arrived during a cache-only read,
      // including when that read found no cached data yet.
      return this.usageRequest.then(() => this.readUsage(true, read), () => this.readUsage(true, read));
    }
    const update = refresh === true && (!this.usageRefreshAt || Date.now() - this.usageRefreshAt >= 30_000);
    this.usageRefreshing = update;
    this.usageRequest = read(dataDir, update).then(value => {
      if (update) this.usageRefreshAt = Date.now();
      return value;
    }).finally(() => { this.usageRequest = null; this.usageRefreshing = false; });
    return this.usageRequest;
  }

  async handle({ sessionId, requestId, op, args = {} }: AgentCall) {
    try {
      const item = this.chats.get(sessionId) ?? this.plugins.items.get(sessionId);
      if (!item || this.closed) throw new Error('共享入口已关闭');
      checkAgyCall(item, op, args);
      if (op === 'fork' && (!item.writable || typeof args.lastTurnId !== 'string' || !/^(0|[1-9]\d{0,9})$/.test(args.lastTurnId))) {
        throw new Error('当前会话不可分叉或回复步骤无效');
      }
      const historyImage = op === 'file' && String(args.path).startsWith(AGY_IMAGE_PREFIX);
      let value;
      if (item.kind === 'plugin') value = await this.plugins.call(sessionId, op, args);
      else {
        let chat;
        let project;
        if (item.kind === 'project' || op === 'file' && item.projectId !== AGY_PROJECTLESS.id) {
          project = (await projects()).find(p => p.id === item.projectId && this.projectIds.includes(p.id));
          if (!project) throw new Error('共享项目已关闭');
        }
        if (item.kind === 'chat') {
          chat = (await conversations(dataDir, [item.projectId!])).find(row => row.id === sessionId);
          if (!chat) throw new Error('会话已移出共享项目');
        }
        if (op === 'upload') {
          // Stored privately on this Mac; a later message references it by ID.
          if (!await sessionsEnabled(configDir)) throw new Error('LinkDeck 桌面端已关闭「允许手机新建和续聊」');
          value = await uploads.chunk(args);
        } else if (historyImage) {
          if (!chat || args.view !== 'preview') throw new Error('会话图片只支持在所属会话中预览');
          value = await readHistoryImage(dataDir, chat.id, String(args.path), args);
        } else if (op === 'file') {
          // Projectless chats can only use the default temporary file reader here.
          const roots = [...(project?.roots ?? [])];
          if (project && chat) roots.push(join(dataDir, 'brain', chat.id));
          // Files this browser attached open like project files (no Git diff).
          if (project && args.view !== 'diff') roots.push(uploads.root);
          value = await readLocalFile(roots, args);
        } else if (op === 'usage') {
          // Concurrent viewers share one native refresh. Polling only reads local
          // cache; it must never become another source of quota API traffic.
          value = await this.readUsage(args.refresh === true);
        } else if (op === 'history') {
          value = await history(dataDir, sessionId, args);
          // An unchanged file says nothing about an in-progress model response.
          // Older pages are immutable history and must not replace the live tail.
          if (!args.before && item.writable) await this.addLiveActivity(value, chat!);
        } else {
          const socket = await endpoint(dataDir);
          // Recheck after probing: an old catalog or a still-running sidecar cannot grant a write.
          if (!await sessionsEnabled(configDir)) throw new Error('LinkDeck 桌面端已关闭「允许手机新建和续聊」');
          if (!socket || this.closed) throw new Error('本机会话扩展未连接');
          // The project comes from the host catalog, never from the phone's arguments.
          const payload: SidecarCall = { op, id: chat?.id };
          const attachments = op === 'create' || op === 'message'
            ? uploads.resolve(args.attachments).map(({ path, name, mime, image }) => ({ path, name, mime, image })) : [];
          if (attachments.length && !socket.media) throw new Error('会话扩展尚未加载附件支持，请稍后重试或重启 Antigravity');
          if (attachments.length) payload.attachments = attachments;
          if (op === 'create') Object.assign(payload, { projectId: item.projectId, text: args.text, model: args.model });
          else if (op === 'message') Object.assign(payload, { lastInput: chat?.lastInput, text: args.text, model: args.model, delivery: args.delivery });
          else if (op === 'fork') {
            if (!socket.fork) throw new Error('当前 AGY 扩展已切换到旧版本，请检查是否同时运行了多个版本的 LinkDeck');
            payload.stepIndex = Number(args.lastTurnId);
            payload.projectId = item.projectId;
          }
          else if (op === 'models' && chat) payload.lastInput = chat.lastInput;
          else if (op === 'dequeue') payload.messageId = String(args.messageId);
          else if (op === 'respond') {
            if (!socket.interactions) throw new Error('会话扩展尚未加载询问交互支持，请稍后重试或重启 Antigravity');
            Object.assign(payload, { stepIndex: args.stepIndex, responses: args.responses, ...(args.cancelled === true && { cancelled: true }) });
          }
          value = await deliver(socket, payload);
        }
      }
      const result = { type: 'agy-result', requestId, value };
      if (Buffer.byteLength(JSON.stringify(result)) > MAX_FRAME_BYTES - 256) throw new Error('响应超过传输上限');
      if (!this.closed) this.publish(result);
    } catch (error) {
      if (!this.closed) this.publish({ type: 'agy-result', requestId, error: errorMessage(error).slice(0, 800) });
    }
  }

  close() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.chats.clear();
    this.plugins.close().catch(e => this.status('插件断开失败：' + errorMessage(e)));
  }
}
