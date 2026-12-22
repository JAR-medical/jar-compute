const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dictationBar', {
  onState: (cb) => ipcRenderer.on('bar:state', (_e, state) => cb(state)),
  onNotice: (cb) => ipcRenderer.on('bar:notice', (_e, notice) => cb(notice)),
  onRecord: (cb) => ipcRenderer.on('bar:record', (_e, request) => cb(request)),
  reply: (message) => ipcRenderer.send('bar:reply', message),
  action: (action, id) => ipcRenderer.send('bar:action', { action, id }),
  hit: (over) => ipcRenderer.send('bar:hit', over),
  layout: (rects) => ipcRenderer.send('bar:layout', rects),
});
