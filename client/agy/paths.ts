import { join } from 'node:path';
import { homedir } from 'node:os';

// The standalone installer/sidecar needs paths without loading host adapters.
export const configDir = process.env.AGY_CONFIG_DIR || join(homedir(), '.gemini/config');
export const dataDir = process.env.AGY_DATA_DIR || join(homedir(), '.gemini/antigravity');
