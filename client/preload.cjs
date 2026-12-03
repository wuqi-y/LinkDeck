const { contextBridge, ipcRenderer } = require('electron');

// Expose only the client actions; renderer code never receives Node or the saved token.
contextBridge.exposeInMainWorld('remoteClient', {
  getState: () => ipcRenderer.invoke('client:state'),
  sessionsEnabled: () => ipcRenderer.invoke('client:sessions-enabled'),
  setSessionsEnabled: enabled => ipcRenderer.invoke('client:set-sessions-enabled', enabled),
  plugins: () => ipcRenderer.invoke('client:plugins'),
  projects: () => ipcRenderer.invoke('client:projects'),
  connect: config => ipcRenderer.invoke('client:connect', config),
  disconnect: () => ipcRenderer.invoke('client:disconnect'),
  retry: () => ipcRenderer.invoke('client:retry'),
  onState: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('client:state', listener);
    return () => ipcRenderer.removeListener('client:state', listener);
  },
});
