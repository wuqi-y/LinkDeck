import { requireId, requireString } from './protocol.ts';
import { validateAgentOperation } from './agent-policy.ts';

export const AGENT_OPERATIONS = ['history', 'file', 'usage', 'models', 'queue', 'message', 'create', 'stop', 'dequeue', 'tool', 'launch', 'panel', 'tools', 'activity', 'steer', 'respond', 'takeover', 'fork', 'release', 'upload', 'compact', 'archive', 'mcp', 'status'] as const;
export const AGENT_LEASE_OPERATIONS: readonly string[] = ['message', 'create', 'stop', 'dequeue', 'steer', 'respond', 'takeover', 'fork', 'release', 'upload', 'compact', 'archive'];
export type AgentOperation = typeof AGENT_OPERATIONS[number];
export type AgentKind = 'chat' | 'project' | 'plugin';
export interface AgentItem {
  id: string;
  kind: AgentKind;
  project: string;
  projectId?: string;
  title: string;
  writable: boolean;
  operations: AgentOperation[];
  runStatus?: string;
  updatedAt?: number;
}
export interface AgentCatalog {
  id: string;
  name: string;
  detail: string;
  items: AgentItem[];
}
export interface AgentCall {
  requestId: string;
  sessionId: string;
  op: AgentOperation;
  args: Record<string, unknown>;
}
export type AgentEvent =
  | { type: 'agent-catalog'; items: AgentItem[]; detail: string }
  | { type: 'agent-result'; requestId: string; value?: unknown; error?: string };
export interface AgentHost {
  start(): void | Promise<void>;
  handle(call: AgentCall): void | Promise<void>;
  close(): void | Promise<void>;
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('参数无效');
  return value as Record<string, unknown>;
}

export function providerId(value: unknown): string {
  const id = requireId(value, 'Agent ID');
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(id) || id === 'terminal') throw new Error('Agent ID 无效');
  return id;
}

export function agentCatalog(value: unknown): AgentItem[] {
  if (!Array.isArray(value) || value.length > 512) throw new Error('Agent 目录过大');
  const seen = new Set<string>();
  return value.map(entry => {
    const item = object(entry);
    const id = requireId(item.id);
    if (seen.has(id) || !['chat', 'project', 'plugin'].includes(String(item.kind)) || typeof item.writable !== 'boolean') throw new Error('Agent 会话格式无效');
    if (!Array.isArray(item.operations) || item.operations.length > AGENT_OPERATIONS.length || item.operations.some(op => !AGENT_OPERATIONS.includes(op))) throw new Error('Agent 能力声明无效');
    seen.add(id);
    return {
      id, kind: item.kind as AgentKind,
      project: requireString(item.project, '项目', 200),
      title: requireString(item.title, '标题', 256),
      writable: item.writable, operations: [...new Set(item.operations)] as AgentOperation[],
      ...(item.projectId != null && { projectId: requireString(item.projectId, '项目 ID', 160) }),
      ...(item.runStatus != null && { runStatus: requireString(item.runStatus, '执行状态', 80) }),
      ...(Number.isSafeInteger(item.updatedAt) && { updatedAt: item.updatedAt as number }),
    };
  });
}

// Capabilities describe what an adapter implements. They never bypass the host's
// project authorization or the relay's exclusive write lease.
export function checkAgentCall(item: AgentItem, op: unknown, input: unknown = {}): boolean {
  const write = validateAgentOperation(item, op, object(input));
  if (!item.operations.includes(op as AgentOperation)) throw new Error('此 Agent 不支持该操作');
  return write;
}

export { errorMessage } from './errors.ts';
