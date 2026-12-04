import type { CodexAccess, CodexEndpointDiscovery } from './codex.ts';
import type { ConnectionState } from '../client/connection.ts';
export interface ClientConfig extends CodexAccess { serverUrl: string; name: string; tokenConfigured: boolean; projectIds: string[] | null; pluginIds: string[] | null; codexProjectIds: string[] | null }
export interface ClientState extends ConnectionState { config: ClientConfig; deviceId: string }
export interface ConnectInput extends CodexAccess { serverUrl: string; name: string; token: string; projectIds: string[]; pluginIds: string[]; codexProjectIds: string[] }
export interface Choice { id: string; name: string; root?: string }
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
export interface CodexSharedMode { status: 'enabled' | 'disabled' | 'stopped' | 'unknown'; detail: string }
export interface DesktopApi {
  getState(): Promise<Result<ClientState>>;
  sessionsEnabled(): Promise<Result<boolean>>;
  setSessionsEnabled(value: boolean): Promise<Result<boolean>>;
  plugins(): Promise<Result<Choice[]>>;
  projects(): Promise<Result<Choice[]>>;
  codexProjects(): Promise<Result<Choice[]>>;
  codexEndpoint(): Promise<Result<CodexEndpointDiscovery>>;
  codexSharedMode(): Promise<Result<CodexSharedMode>>;
  setCodexSharedMode(enabled: boolean): Promise<Result<CodexSharedMode>>;
  connect(value: ConnectInput): Promise<Result<ClientState>>;
  disconnect(): Promise<Result<ClientState>>;
  retry(): Promise<Result<ClientState>>;
  onState(callback: (state: ClientState) => void): () => void;
}
declare global { interface Window { remoteClient: DesktopApi } }
