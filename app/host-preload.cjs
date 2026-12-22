const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarHost', {
  getStatus: () => ipcRenderer.invoke('jar:host-status'),
  togglePause: () => ipcRenderer.invoke('jar:host-toggle-pause'),
  stop: () => ipcRenderer.invoke('jar:host-stop'),
  retest: () => ipcRenderer.invoke('jar:host-retest'),
  setOptions: (patch) => ipcRenderer.invoke('jar:host-options', patch),
  onStatus: (cb) => {
    const listener = (_evt, payload) => cb(payload);
    ipcRenderer.on('jar:host-status', listener);
    return () => ipcRenderer.removeListener('jar:host-status', listener);
  },
});
