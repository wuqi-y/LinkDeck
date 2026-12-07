import type { AgentItem, AgentOperation } from './agents.ts';

// Compatibility is kept at the protocol boundary; the relay stores only one
// provider catalog. Older Antigravity pages and hosts can still connect.
export function legacyCapabilities(item: Pick<AgentItem, 'kind' | 'writable'>): AgentOperation[] {
  if (item.kind === 'plugin') return item.writable ? ['panel', 'launch', 'tools', 'tool'] : [];
  const reads: AgentOperation[] = ['file', 'usage', ...(item.kind === 'chat' ? ['history', 'queue'] as AgentOperation[] : [])];
  if (!item.writable) return reads;
  return [...reads, 'models', 'upload', ...(item.kind === 'chat' ? ['message', 'stop', 'dequeue', 'respond'] as AgentOperation[] : ['create'] as AgentOperation[])];
}
