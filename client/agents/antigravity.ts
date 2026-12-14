import { AgyHost } from '../agy/host.ts';
import { legacyCapabilities } from '../../shared/legacy-agy.ts';
import type { AgentDefinition } from './manager.ts';
import type { AgentCall, AgentItem } from '../../shared/agents.ts';

export interface AgentConfig {
  projectIds?: string[];
  pluginIds?: string[];
}

export const antigravity: AgentDefinition<AgentConfig> = {
  id: 'agy', name: 'Antigravity',
  enabled: config => Boolean(config.projectIds?.length || config.pluginIds?.length),
  create(config, publish, status) {
    const host = new AgyHost(config, (event: Record<string, unknown>) => {
      if (event.type === 'agy-catalog') return publish({ type: 'agent-catalog',
        items: (event.items as AgentItem[]).map(item => {
          const operations = legacyCapabilities(item);
          if (event.canFork === true && item.kind === 'chat' && item.writable) operations.push('fork');
          return { ...item, operations };
        }), detail: String(event.chatDetail || '') });
      if (event.type === 'agy-result') return publish({ type: 'agent-result', requestId: String(event.requestId), value: event.value, ...(event.error ? { error: String(event.error) } : {}) });
      throw new Error('未知的 Antigravity 事件');
    }, status);
    return { start: () => host.start(), handle: (call: AgentCall) => host.handle(call), close: () => host.close() };
  },
};
