import { agentCatalog, errorMessage, providerId } from '../../shared/agents.ts';
import type { AgentHost, AgentEvent, AgentCall } from '../../shared/agents.ts';

export interface AgentDefinition<Config = unknown> {
  id: string;
  name: string;
  enabled(config: Config): boolean;
  create(config: Config, publish: (event: AgentEvent) => void, status: (detail: string, reports?: unknown[]) => void): AgentHost;
}
type Publish = (message: Record<string, unknown>) => void;
type Status = (id: string, detail: string, reports: unknown[]) => void;

/** A connection owns its hosts: reconnect never reuses a previous generation. */
export class AgentManager<Config> {
  private hosts = new Map<string, AgentHost>();
  private closed = false;
  constructor(private definitions: AgentDefinition<Config>[], private publish: Publish, private status: Status) {
    const ids = definitions.map(def => providerId(def.id));
    if (new Set(ids).size !== ids.length) throw new Error('重复的 Agent 注册');
  }

  async start(config: Config): Promise<void> {
    if (this.closed || this.hosts.size) throw new Error('Agent 管理器已启动或已关闭');
    // One broken application must not prevent another adapter from connecting.
    await Promise.all(this.definitions.filter(def => def.enabled(config)).map(async def => {
      const emit = (event: AgentEvent) => {
        if (this.closed) return;
        if (event.type === 'agent-catalog') event = { ...event, items: agentCatalog(event.items), detail: event.detail.slice(0, 800) };
        this.publish({ ...event, provider: def.id, ...(event.type === 'agent-catalog' && { name: def.name }) });
      };
      try {
        const host = def.create(config, emit, (detail, reports = []) => {
          if (!this.closed) this.status(def.id, detail, reports);
        });
        this.hosts.set(def.id, host);
        await host.start();
      } catch (error) {
        const host = this.hosts.get(def.id);
        this.hosts.delete(def.id);
        if (host) await this.closeHost(def.id, host);
        const detail = `${def.name} 启动失败：${errorMessage(error)}`;
        emit({ type: 'agent-catalog', items: [], detail });
        if (!this.closed) this.status(def.id, detail, []);
      }
    }));
  }

  async handle(provider: string, call: AgentCall): Promise<void> {
    try {
      const host = this.hosts.get(providerId(provider));
      if (this.closed || !host) throw new Error('本机已停止共享此 Agent');
      await host.handle(call);
    } catch (error) {
      if (!this.closed) this.publish({ type: 'agent-result', provider, requestId: call.requestId, error: errorMessage(error).slice(0, 800) });
    }
  }

  private async closeHost(id: string, host: AgentHost): Promise<void> {
    try { await host.close(); }
    catch (error) { this.status(id, `断开失败：${errorMessage(error)}`, []); }
  }

  close(): void {
    this.closed = true;
    for (const [id, host] of this.hosts) void this.closeHost(id, host);
    this.hosts.clear();
  }
}
