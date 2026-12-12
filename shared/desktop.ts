import type { CodexAccess } from './codex.ts';
import type { ConnectionState } from '../client/connection.ts';
import type { BlockEntry } from './web-access.ts';
import type { AboutInfo, ReleaseEntry, UpdateState } from './updates.ts';
import type { ChromeDiscovery } from './browser.ts';
export function connectionIssue(state?: ConnectionState | null) {
  if (state?.reconnecting) return { label: '中转自动重连中', detail: state.detail };
  if (state?.relay !== 'online') return;
  for (const [id, agent] of Object.entries(state.agents)) {
    if (agent.health === 'recovering') return { label: `${id === 'agy' ? 'Antigravity' : id === 'codex' ? 'Codex' : id} 正在恢复`, detail: agent.detail };
  }
  if (state.iterm2?.status === 'error') return { label: 'iTerm2 连接异常', detail: state.iterm2.detail };
}

export interface ClientConfig extends CodexAccess { serverUrl: string; name: string; tokenConfigured: boolean; projectIds: string[] | null; pluginIds: string[] | null; codexProjectIds: string[] | null }
export interface ClientState extends ConnectionState {
  config: ClientConfig; deviceId: string; identityNotice?: string;
  /** Blocked browsers and running lockouts after a kick; expired entries are left out. */
  blocklist: BlockEntry[];
}
/** What a Web page needs to add this device. Read on demand; not part of the broadcast state. */
export interface DeviceCredentials { deviceId: string; password: string }
export interface ConnectInput extends CodexAccess { serverUrl: string; name: string; token: string; projectIds: string[]; pluginIds: string[]; codexProjectIds: string[] }
export interface Choice { id: string; name: string; root?: string }
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
export interface CodexSharedMode { status: 'enabled' | 'disabled' | 'stopped' | 'unknown'; detail: string; sharedBackend?: boolean }
export type WindowsWindowAction = 'close' | 'minimize' | 'toggle-maximize';
export interface DesktopApi {
  chromeDiscovery(): Promise<Result<ChromeDiscovery>>;
  openChromeSetup(): Promise<Result<void>>;
  connectChrome(): Promise<Result<ClientState>>;
  disconnectChrome(): Promise<Result<ClientState>>;
  about(): Promise<Result<AboutInfo>>;
  updateState(): Promise<Result<UpdateState>>;
  releaseHistory(): Promise<Result<ReleaseEntry[]>>;
  checkUpdate(): Promise<Result<UpdateState>>;
  downloadUpdate(): Promise<Result<UpdateState>>;
  installUpdate(): Promise<Result<UpdateState>>;
  setAutoCheckUpdate(value: boolean): Promise<Result<UpdateState>>;
  openGithub(): Promise<Result<void>>;
  ready(): Promise<Result<void>>;
  onUpdateState(callback: (state: UpdateState) => void): () => void;
  /** Host OS from the sandboxed preload; absent in tests and plain browsers. */
  platform?: string;
  windowAction?(action: WindowsWindowAction): Promise<Result<void>>;
  getState(): Promise<Result<ClientState>>;
  sessionsEnabled(): Promise<Result<boolean>>;
  setSessionsEnabled(value: boolean): Promise<Result<boolean>>;
  plugins(): Promise<Result<Choice[]>>;
  projects(): Promise<Result<Choice[]>>;
  codexProjects(): Promise<Result<Choice[]>>;
  codexSharedMode(): Promise<Result<CodexSharedMode>>;
  connectCodexBackend(): Promise<Result<CodexSharedMode>>;
  onCodexSetupProgress?(callback: (detail: string) => void): () => void;
  setCodexRemoteEnabled(enabled: boolean): Promise<Result<ClientState>>;
  connect(value: ConnectInput): Promise<Result<ClientState>>;
  disconnect(): Promise<Result<ClientState>>;
  retry(): Promise<Result<ClientState>>;
  /** Opens a session hosted by the Client and returns its ID. */
  createTerminal(): Promise<Result<string>>;
  closeTerminal(sessionId: string): Promise<Result<ClientState>>;
  deviceCredentials(): Promise<Result<DeviceCredentials>>;
  /** Saves a new device password; null generates a random one. Pages using the old one lose access. */
  setDevicePassword(password: string | null): Promise<Result<ClientState>>;
  regenerateDeviceId(): Promise<Result<ClientState>>;
  /** Disconnects a browser from this device; with minutes > 0 it cannot come back until they pass. */
  kickWeb(browserId: string, minutes: number): Promise<Result<ClientState>>;
  /** Blocks a connected browser until unblocked; optionally also browsers with the same fingerprint. */
  blockWeb(browserId: string, matchFingerprint: boolean): Promise<Result<ClientState>>;
  unblockWeb(entryId: string): Promise<Result<ClientState>>;
  onState(callback: (state: ClientState) => void): () => void;
}
declare global { interface Window { remoteClient: DesktopApi } }
