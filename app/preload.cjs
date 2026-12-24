const { contextBridge, ipcRenderer } = require('electron');

const VOICE_CALLS = {
  state: 'state', history: 'history', status: 'status', models: 'models', settings: 'settings', shortcut: 'shortcut', capture: 'capture', practice: 'practice',
  cancelLogin: 'cancel-login', verify: 'verify', signIn: 'sign-in', useKey: 'use-key', signOut: 'sign-out', save: 'save', remove: 'remove', entry: 'entry', clearHistory: 'clear-history',
  export: 'export', dashboard: 'dashboard', addWords: 'add-words', copy: 'copy', exportNote: 'export-note', exportNotes: 'export-notes', backup: 'backup', restore: 'restore',
  transcribe: 'transcribe', stopTranscribing: 'stop-transcribing', permission: 'permission', refresh: 'refresh', dictate: 'dictate',
};
const VOICE_EVENTS = ['state', 'history-changed', 'key', 'capture', 'open'];

contextBridge.exposeInMainWorld('jarVoice', {
  ...Object.fromEntries(Object.entries(VOICE_CALLS).map(([name, channel]) => [name, (arg) => ipcRenderer.invoke(`voice:${channel}`, arg)])),
  /** Returns a function that stops listening. */
  on: (event, cb) => {
    if (!VOICE_EVENTS.includes(event)) throw new Error(`Unknown event: ${event}`);
    const listener = (_evt, payload) => cb(payload);
    ipcRenderer.on(`voice:${event}`, listener);
    return () => ipcRenderer.removeListener(`voice:${event}`, listener);
  },
});

contextBridge.exposeInMainWorld('jarCompute', {
  update: (install) => ipcRenderer.invoke('jar:update', install === true),
  controls: () => ipcRenderer.invoke('jar:controls'),
  activate: () => ipcRenderer.invoke('jar:activate'),
  openModule: () => ipcRenderer.invoke('jar:open-module'),
  openPortal: (section) => ipcRenderer.invoke('jar:open-portal', section),
  uninstallApp: () => ipcRenderer.invoke('jar:uninstall'),
});
