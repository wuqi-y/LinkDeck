declare const __PACKAGED_UPDATE_URL__: string;

export function configuredUpdateUrl() {
  return process.env.LINKDECK_UPDATE_URL ?? (typeof __PACKAGED_UPDATE_URL__ === 'string' ? __PACKAGED_UPDATE_URL__ : '');
}

export function updateBaseUrl() {
  const raw = configuredUpdateUrl();
  if (!raw) throw new Error('未配置更新地址 LINKDECK_UPDATE_URL');
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('LINKDECK_UPDATE_URL 必须是无凭据、查询参数和片段的 HTTPS 地址');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}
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
export interface UpdatePreferences { autoCheck: boolean }
export interface UpdateState {
  status: 'disabled' | 'idle' | 'checking' | 'current' | 'unavailable' | 'available' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error';
  currentVersion: string; available: ReleaseEntry | null; autoCheck: boolean;
  progress: { transferred: number; total: number } | null;
  lastCheckedAt: number | null; error: string | null;
  previousInstallError?: string;
}
export interface AboutInfo { name: string; version: string; platform: string; arch: string; githubUrl: string; packaged: boolean }
