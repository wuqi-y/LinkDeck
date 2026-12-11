import { agentCatalog, errorMessage, providerId } from '../../shared/agents.ts';
import type { AgentHost, AgentEvent, AgentCall } from '../../shared/agents.ts';

export type AgentHealth = 'readable' | 'writable' | 'recovering' | 'incompatible';
export type AgentStatus = (detail: string, reports?: unknown[], health?: AgentHealth) => void;

export interface AgentDefinition<Config = unknown> {
  id: string;
  name: string;
  enabled(config: Config): boolean;
  create(config: Config, publish: (event: AgentEvent) => boolean, status: AgentStatus): AgentHost;
}
type Publish = (message: Record<string, unknown>) => boolean;
type Status = (id: string, detail: string, reports: unknown[], health?: AgentHealth) => void;

/** A connection owns its hosts: reconnect never reuses a previous generation. */
export class AgentManager<Config> {
  private hosts = new Map<string, AgentHost>();
  private revisions = new Map<string, symbol>();
  private started = false;
  private closed = false;
  constructor(private definitions: AgentDefinition<Config>[], private publish: Publish, private status: Status) {
    const ids = definitions.map(def => providerId(def.id));
    if (new Set(ids).size !== ids.length) throw new Error('重复的 Agent 注册');
  }

  async start(config: Config): Promise<void> {
    if (this.closed || this.started) throw new Error('Agent 管理器已启动或已关闭');
    this.started = true;
    // One broken application must not prevent another adapter from connecting.
    await Promise.all(this.definitions.filter(def => def.enabled(config)).map(def => this.configure(def.id, config)));
  }

  async configure(id: string, config: Config): Promise<void> {
    const def = this.definitions.find(def => def.id === providerId(id));
    if (this.closed || !def) throw new Error('Agent 管理器已关闭或 Provider 不存在');
    const revision = Symbol(), previous = this.hosts.get(id);
    this.revisions.set(id, revision);
    this.hosts.delete(id);
    const current = () => !this.closed && this.revisions.get(id) === revision;
    const emit = (event: AgentEvent) => {
      if (!current()) return false;
      if (event.type === 'agent-catalog') event = { ...event, items: agentCatalog(event.items), detail: event.detail.slice(0, 800) };
      return this.publish({ ...event, provider: id, ...(event.type === 'agent-catalog' && { name: def.name }) });
    };
    // Revoke the relay catalog before awaiting shutdown. Late reads and results
    // from the old host must never restore access after the local switch is off.
    const enabled = def.enabled(config), detail = enabled ? `${def.name} 正在连接` : `${def.name} 远程访问已关闭`;
    emit({ type: 'agent-catalog', items: [], detail });
    this.status(id, detail, []);
    if (previous) await this.closeHost(id, previous, current);
    if (!current() || !enabled) return;
    try {
      const host = def.create(config, emit, (detail, reports = [], health) => { if (current()) this.status(id, detail, reports, health); });
      this.hosts.set(id, host);
      await host.start();
    } catch (error) {
      if (!current()) return;
      const host = this.hosts.get(id);
      this.hosts.delete(id);
      if (host) await this.closeHost(id, host, current);
      const detail = `${def.name} 启动失败：${errorMessage(error)}`;
      emit({ type: 'agent-catalog', items: [], detail });
      if (current()) this.status(id, detail, []);
    }
  }

  async handle(provider: string, call: AgentCall): Promise<void> {
    const revision = this.revisions.get(provider);
    try {
      const host = this.hosts.get(providerId(provider));
      if (this.closed || !host) throw new Error('本机已停止共享此 Agent');
      await host.handle(call);
    } catch (error) {
      if (!this.closed && this.revisions.get(provider) === revision) this.publish({ type: 'agent-result', provider, requestId: call.requestId, error: errorMessage(error).slice(0, 800) });
    }
  }

  private async closeHost(id: string, host: AgentHost, current = () => !this.closed): Promise<void> {
    try { await host.close(); }
    catch (error) { if (current()) this.status(id, `断开失败：${errorMessage(error)}`, []); }
  }

  close(): void {
    this.closed = true;
    for (const [id, host] of this.hosts) void this.closeHost(id, host);
    this.hosts.clear();
  }
}
