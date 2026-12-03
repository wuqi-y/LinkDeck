import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { installSidecar, sessionsEnabled } from './sidecar-config.mjs';
import { checkAgyCall } from '../../shared/agy.mjs';
import { MAX_FRAME_BYTES } from '../../shared/protocol.mjs';
import { configDir, projects, dataDir, history, conversations } from './store.mjs';
import { deliver, endpoint } from './sidecar/ipc.mjs';
import { PluginPanels } from './plugins.mjs';
import { localUsage } from './usage.mjs';
import { readLocalFile } from './files.mjs';

async function readActivity(id, start) {
  if (!await sessionsEnabled(configDir)) return;
  const socket = await endpoint(dataDir);
  if (!socket?.userTurns) throw new Error('本机会话扩展未连接');
  return deliver(socket, { op: 'activity', id, start });
}

export class AgyHost {
  constructor({ projectIds = [], pluginIds = [] }, publish, status) {
    Object.assign(this, { projectIds, publish, status });
    this.plugins = new PluginPanels(pluginIds, { projectIds });
    this.chats = new Map();
    this.chatDetail = this.pluginDetail = '';
    this.timers = new Set();
  }

  async refreshChats() {
    const names = new Map((await projects()).filter(p => this.projectIds.includes(p.id)).map(p => [p.id, p.name]));
    let socket;
    try {
      this.chatDetail = '在 LinkDeck 桌面端的「Agent」面板中打开「允许手机新建和续聊」';
      if (await sessionsEnabled(configDir)) {
        await installSidecar(configDir);
        socket = await endpoint(dataDir);
        if (!socket) this.chatDetail = '开关已开启，等待 Mac 上的 Antigravity 连接扩展';
        else this.chatDetail = socket.userTurns ? '可新建和继续会话' : '开关已开启，正在等待 Antigravity 加载更新后的会话扩展';
      }
    } catch (error) {
      this.chatDetail = '会话扩展连接失败：' + error.message;
    }
    const items = new Map();
    for (const [projectId, project] of names) {
      const id = 'project.' + createHash('sha256').update(projectId).digest('hex');
      items.set(id, { kind: 'project', id, project, projectId, title: '新建会话', writable: Boolean(socket?.userTurns) });
    }
    for (const row of await conversations(dataDir, [...names.keys()])) {
      const updatedAt = Date.parse(row.modified);
      items.set(row.id, { id: row.id, kind: 'chat', title: (row.title || row.id).slice(0, 256),
        project: names.get(row.projectId), projectId: row.projectId, updatedAt, writable: Boolean(socket?.userTurns), runStatus: row.runStatus });
    }
    this.chats = items;
  }

  async poll(plugins) {
    try {
      if (plugins) {
        const errors = await this.plugins.refresh();
        this.pluginDetail = [`已发现 ${this.plugins.items.size} 个共享插件面板`, ...errors].join(' · ');
      } else await this.refreshChats();
    } catch (error) {
      if (plugins) {
        this.plugins.items.clear();
        this.pluginDetail = '读取插件失败：' + error.message;
        this.plugins.reports = new Map(this.plugins.ids.map(id => [id, {
          id, status: 'error', panelCount: 0, detail: this.pluginDetail.slice(0, 1200),
        }]));
      }
      else { this.chats.clear(); this.chatDetail = '读取会话失败：' + error.message; }
    }
    if (this.closed) return;
    const items = [...this.chats.values(), ...this.plugins.items.values()];
    // Keep shared projects and plugin entry points accessible when history hits the wire limit.
    items.sort((a, b) => Number(a.kind === 'chat') - Number(b.kind === 'chat'));
    let detail = [this.chatDetail, this.pluginDetail].filter(Boolean).join(' · ');
    if (items.length > 512) detail += ' · 共享入口超过 512 个，仅展示前 512 个';
    const catalog = items.slice(0, 512).map(({ id, kind, title, project, projectId, updatedAt, writable, runStatus }) => ({ id, kind, title, project, projectId, updatedAt, writable, runStatus }));
    const reports = [...this.plugins.reports.values()];
    const signature = JSON.stringify([catalog, detail, reports]);
    if (this.signature !== signature) {
      this.signature = signature;
      this.publish({ type: 'agy-catalog', items: catalog, chatDetail: this.chatDetail.slice(0, 800) });
      // Capability diagnostics belong to the local selector, not the relay catalog.
      this.status(detail, reports);
    }
    const timer = setTimeout(() => { this.timers.delete(timer); void this.poll(plugins); }, 4000);
    this.timers.add(timer);
  }

  start() {
    if (this.projectIds.length) void this.poll(false);
    if (this.plugins.ids.length) void this.poll(true);
  }

  async addLiveActivity(page, chat, read = readActivity) {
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
      for (const row of page.messages || []) Object.assign(row, times.get(row.index));
      page.live = { start: steps[0]?.index ?? start, end: steps.length ? steps.at(-1).index + 1 : start,
        rows: steps.flatMap(step => step.row ? [step.row] : []),
        ...(steps.some(step => step.truncated) && { truncated: true }) };
    } catch (error) {
      // Keep saved history readable, but surface a missing live feed explicitly.
      page.timingError = '实时输出暂不可用：' + error.message;
    }
  }

  readUsage(refresh, read = localUsage) {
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

  async handle({ sessionId, requestId, op, args = {} }) {
    try {
      const item = this.chats.get(sessionId) ?? this.plugins.items.get(sessionId);
      if (!item || this.closed) throw new Error('共享入口已关闭');
      checkAgyCall(item, op, args);
      let value;
      if (item.kind === 'plugin') value = await this.plugins.call(sessionId, op, args);
      else {
        let chat;
        let project;
        if (item.kind === 'project' || op === 'file') {
          project = (await projects()).find(p => p.id === item.projectId && this.projectIds.includes(p.id));
          if (!project) throw new Error('共享项目已关闭');
        }
        if (item.kind === 'chat') {
          chat = (await conversations(dataDir, [item.projectId])).find(row => row.id === sessionId);
          if (!chat) throw new Error('会话已移出共享项目');
        }
        if (op === 'file') {
          // Source is read only for a viewer's click, never during catalog or
          // history polling. Roots come from local sharing configuration.
          const roots = [...project.roots];
          if (chat) roots.push(join(dataDir, 'brain', chat.id));
          value = await readLocalFile(roots, args);
        } else if (op === 'usage') {
          // Concurrent viewers share one native refresh. Polling only reads local
          // cache; it must never become another source of quota API traffic.
          value = await this.readUsage(args.refresh);
        } else if (op === 'history') {
          value = await history(dataDir, sessionId, args);
          // An unchanged file says nothing about an in-progress model response.
          // Older pages are immutable history and must not replace the live tail.
          if (!args.before && item.writable) await this.addLiveActivity(value, chat);
        } else {
          const socket = await endpoint(dataDir);
          // Recheck after probing: an old catalog or a still-running sidecar cannot grant a write.
          if (!await sessionsEnabled(configDir)) throw new Error('LinkDeck 桌面端已关闭「允许手机新建和续聊」');
          if (!socket || this.closed) throw new Error('本机会话扩展未连接');
          // The project comes from the host catalog, never from the phone's arguments.
          const payload = { op, id: chat?.id };
          if (op === 'create') Object.assign(payload, { projectId: item.projectId, text: args.text, model: args.model });
          else if (op === 'message') Object.assign(payload, { lastInput: chat?.lastInput, text: args.text, model: args.model, delivery: args.delivery });
          else if (op === 'dequeue') payload.messageId = args.messageId;
          value = await deliver(socket, payload);
        }
      }
      const result = { type: 'agy-result', requestId, value };
      if (Buffer.byteLength(JSON.stringify(result)) > MAX_FRAME_BYTES - 256) throw new Error('响应超过传输上限');
      if (!this.closed) this.publish(result);
    } catch (error) {
      if (!this.closed) this.publish({ type: 'agy-result', requestId, error: error.message.slice(0, 800) });
    }
  }

  close() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.chats.clear();
    this.plugins.close().catch(e => this.status('插件断开失败：' + e.message));
  }
}
