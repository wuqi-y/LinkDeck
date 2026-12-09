import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { ClientState, DesktopApi, WindowsWindowAction } from '../shared/desktop.ts';
import type { UpdateState } from '../shared/updates.ts';

// Expose only the client actions; renderer code never receives Node or the saved
// Client token. The device password is returned only when the page asks to show or copy it.
const api: DesktopApi = {
  chromeDiscovery: () => ipcRenderer.invoke('client:chrome-discovery'),
  openChromeSetup: () => ipcRenderer.invoke('client:chrome-setup'),
  connectChrome: () => ipcRenderer.invoke('client:chrome-connect'),
  disconnectChrome: () => ipcRenderer.invoke('client:chrome-disconnect'),
  about: () => ipcRenderer.invoke('client:about'),
  updateState: () => ipcRenderer.invoke('client:update-state'),
  releaseHistory: () => ipcRenderer.invoke('client:release-history'),
  checkUpdate: () => ipcRenderer.invoke('client:check-update'),
  downloadUpdate: () => ipcRenderer.invoke('client:download-update'),
  installUpdate: () => ipcRenderer.invoke('client:install-update'),
  setAutoCheckUpdate: value => ipcRenderer.invoke('client:auto-check-update', value),
  openGithub: () => ipcRenderer.invoke('client:open-github'),
  ready: () => ipcRenderer.invoke('client:ready'),
  onUpdateState: callback => {
    const listener = (_event: IpcRendererEvent, state: UpdateState) => callback(state);
    ipcRenderer.on('client:update-state', listener);
    return () => ipcRenderer.removeListener('client:update-state', listener);
  },
  platform: process.platform,
  ...(process.platform === 'win32' ? {
    windowAction: (action: WindowsWindowAction) => ipcRenderer.invoke('client:window-action', action),
  } : {}),
  getState: () => ipcRenderer.invoke('client:state'),
  sessionsEnabled: () => ipcRenderer.invoke('client:sessions-enabled'),
  setSessionsEnabled: enabled => ipcRenderer.invoke('client:set-sessions-enabled', enabled),
  plugins: () => ipcRenderer.invoke('client:plugins'),
  codexProjects: () => ipcRenderer.invoke('client:codex-projects'),
  codexSharedMode: () => ipcRenderer.invoke('client:codex-shared-mode'),
  connectCodexBackend: () => ipcRenderer.invoke('client:connect-codex-backend'),
  onCodexSetupProgress: callback => {
    const listener = (_event: IpcRendererEvent, detail: string) => callback(detail);
    ipcRenderer.on('client:codex-setup-progress', listener);
    return () => ipcRenderer.removeListener('client:codex-setup-progress', listener);
  },
  setCodexRemoteEnabled: enabled => ipcRenderer.invoke('client:set-codex-remote-enabled', enabled),
  projects: () => ipcRenderer.invoke('client:projects'),
  connect: config => ipcRenderer.invoke('client:connect', config),
  disconnect: () => ipcRenderer.invoke('client:disconnect'),
  retry: () => ipcRenderer.invoke('client:retry'),
  createTerminal: () => ipcRenderer.invoke('client:create-terminal'),
  closeTerminal: sessionId => ipcRenderer.invoke('client:close-terminal', sessionId),
  deviceCredentials: () => ipcRenderer.invoke('client:device-credentials'),
  setDevicePassword: password => ipcRenderer.invoke('client:set-device-password', password),
  regenerateDeviceId: () => ipcRenderer.invoke('client:regenerate-device-id'),
  kickWeb: (browserId, minutes) => ipcRenderer.invoke('client:kick-web', { browserId, minutes }),
  blockWeb: (browserId, matchFingerprint) => ipcRenderer.invoke('client:block-web', { browserId, matchFingerprint }),
  unblockWeb: entryId => ipcRenderer.invoke('client:unblock-web', entryId),
  onState: callback => {
    const listener = (_event: IpcRendererEvent, state: ClientState) => callback(state);
    ipcRenderer.on('client:state', listener);
    return () => ipcRenderer.removeListener('client:state', listener);
  },
};
contextBridge.exposeInMainWorld('remoteClient', api);
