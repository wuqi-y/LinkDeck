import type { CodexAccess } from '../../shared/codex.ts';
import { antigravity } from './antigravity.ts';
import type { AgentConfig } from './antigravity.ts';
import type { AgentDefinition } from './manager.ts';
import { CodexHost } from '../codex/host.ts';
export interface ConnectionAgents extends AgentConfig, Partial<CodexAccess> { codexProjectIds?: string[]; codexOutputRoot?: string }
export const agentDefinitions: AgentDefinition<ConnectionAgents>[] = [antigravity, {
  id: 'codex', name: 'Codex', enabled: config => config.codexRemoteEnabled !== false && Boolean(config.codexProjectIds?.length),
  create: (config, publish, status) => new CodexHost(config.codexProjectIds || [], publish, status, undefined, config),
}];
