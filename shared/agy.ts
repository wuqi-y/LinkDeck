export const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export const AGY_IMAGE_PREFIX = 'agy-image/';
export const AGY_IMAGE_NAME = /^media_\d{1,20}_[a-f\d]{1,64}\.(?:png|jpe?g|gif|webp)$/i;
// Kept for the standalone Antigravity sidecar, which does not load TypeScript.
export { validateAgentOperation as checkAgyCall } from './agent-policy.ts';
