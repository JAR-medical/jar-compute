const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarCompute', {
  getState: () => ipcRenderer.invoke('jar:get-state'),
  acceptConsent: (opts) => ipcRenderer.invoke('jar:accept-consent', opts),
  revokeConsent: () => ipcRenderer.invoke('jar:revoke-consent'),
  stopCurrentProcess: () => ipcRenderer.invoke('jar:stop-current'),
  postpone: (presetOrMs, label) => ipcRenderer.invoke('jar:postpone', { presetOrMs, label }),
  resume: () => ipcRenderer.invoke('jar:resume'),
  updateSettings: (patch) => ipcRenderer.invoke('jar:update-settings', patch),
  runSandboxSelfTest: () => ipcRenderer.invoke('jar:sandbox-self-test'),
  openSandboxFolder: () => ipcRenderer.invoke('jar:open-sandbox-folder'),
  quitApp: () => ipcRenderer.invoke('jar:quit'),
  onStateUpdate: (cb) => {
    const listener = (_evt, snapshot) => cb(snapshot);
    ipcRenderer.on('jar:state-update', listener);
    return () => ipcRenderer.removeListener('jar:state-update', listener);
  },
});
