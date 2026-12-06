import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { ClientState, DesktopApi } from '../shared/desktop.ts';

// Expose only the client actions; renderer code never receives Node or the saved token.
const api: DesktopApi = {
  getState: () => ipcRenderer.invoke('client:state'),
  sessionsEnabled: () => ipcRenderer.invoke('client:sessions-enabled'),
  setSessionsEnabled: enabled => ipcRenderer.invoke('client:set-sessions-enabled', enabled),
  plugins: () => ipcRenderer.invoke('client:plugins'),
  codexProjects: () => ipcRenderer.invoke('client:codex-projects'),
  codexSharedMode: () => ipcRenderer.invoke('client:codex-shared-mode'),
  connectCodexBackend: () => ipcRenderer.invoke('client:connect-codex-backend'),
  setCodexRemoteEnabled: enabled => ipcRenderer.invoke('client:set-codex-remote-enabled', enabled),
  projects: () => ipcRenderer.invoke('client:projects'),
  connect: config => ipcRenderer.invoke('client:connect', config),
  disconnect: () => ipcRenderer.invoke('client:disconnect'),
  retry: () => ipcRenderer.invoke('client:retry'),
  onState: callback => {
    const listener = (_event: IpcRendererEvent, state: ClientState) => callback(state);
    ipcRenderer.on('client:state', listener);
    return () => ipcRenderer.removeListener('client:state', listener);
  },
};
contextBridge.exposeInMainWorld('remoteClient', api);
