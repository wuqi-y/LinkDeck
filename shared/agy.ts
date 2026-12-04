export const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
// Kept for the standalone Antigravity sidecar, which does not load TypeScript.
export { validateAgentOperation as checkAgyCall } from './agent-policy.ts';
