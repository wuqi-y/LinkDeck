export const UPDATE_BASE_URL = 'https://updates.example.org/';
export const PROJECT_URL = 'https://github.com/wuqi-y/LinkDeck';
export const UPDATE_APP_ID = 'com.linkdeck.client';
export type UpdatePlatform = 'darwin' | 'win32';
export type UpdateArch = 'arm64' | 'x64';
export interface ReleaseFile {
  platform: UpdatePlatform; arch: UpdateArch; kind: 'dmg' | 'zip' | 'exe' | 'feed';
  path: string; size: number; sha512: string;
}
export interface ReleaseEntry {
  version: string; publishedAt: string; notes: string; available: boolean; files: ReleaseFile[];
}
export interface ReleaseIndex { schema: 1; appId: typeof UPDATE_APP_ID; releases: ReleaseEntry[] }
/** Sign the exact UTF-8 payload bytes; never reserialize JSON while verifying. */
export interface SignedIndex { algorithm: 'ed25519'; payload: string; signature: string }
export interface UpdatePreferences { autoCheck: boolean; lastPromptVersion: string; lastPromptAt: number }
export interface UpdateState {
  status: 'disabled' | 'idle' | 'checking' | 'current' | 'unavailable' | 'available' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error';
  currentVersion: string; available: ReleaseEntry | null; autoCheck: boolean;
  progress: { transferred: number; total: number } | null;
  lastCheckedAt: number | null; error: string | null;
}
export interface AboutInfo { name: string; version: string; platform: string; arch: string; githubUrl: string; packaged: boolean }
