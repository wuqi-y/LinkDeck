import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { object } from '../../shared/agents.ts';
import { errorCode } from '../../shared/errors.ts';
import { requireString } from '../../shared/protocol.ts';

/** New chats follow the current App owner's explicit local choice. Existing
 * chats keep their own settings; a remote browser cannot supply this override. */
export async function appPermissionOverrides(home: string): Promise<Record<string, unknown>> {
  let raw: string;
  try { raw = await readFile(join(home, '.codex-global-state.json'), 'utf8'); }
  catch (error) { if (errorCode(error) === 'ENOENT') return {}; throw error; }
  const state = object(JSON.parse(raw)), owner = state['electron-renderer-content-owner'];
  if (owner == null) return {};
  if (typeof owner !== 'string' || !owner) throw new Error('Codex App 当前账户标识无效');
  const atoms = state[`electron-owner-atoms:${owner}`];
  if (atoms == null) return {};
  const value = object(atoms)['permission-selection-by-host-id:local'];
  // Legacy agent-mode values can be derived from config, not user choices.
  // Omission deliberately lets the daemon apply its own current defaults.
  if (value == null) return {};
  const selection = object(value);
  if (selection.kind === 'server-default') return {};
  if (selection.kind === 'profile') return { permissions: requireString(selection.profileId, 'Codex 权限配置', 2000) };
  if (selection.kind !== 'agent-mode') throw new Error('Codex App 权限选择不受支持，请在 App 中选择明确的权限模式');
  switch (selection.agentMode) {
    case 'full-access': return { permissions: ':danger-full-access', approvalPolicy: 'never', approvalsReviewer: 'user' };
    case 'read-only': return { permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' };
    case 'auto': return { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'user' };
    case 'guardian-approvals': return { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'guardian_subagent' };
    case 'granular': return { permissions: ':workspace', approvalPolicy: { granular: {
      sandbox_approval: false, rules: false, skill_approval: false, request_permissions: true, mcp_elicitations: true,
    } }, approvalsReviewer: 'user' };
    default: throw new Error('Codex App 权限模式不受支持，请在 App 中选择明确的权限模式');
  }
}
