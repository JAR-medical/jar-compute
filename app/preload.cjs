const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jarCompute', {
  getState: () => ipcRenderer.invoke('jar:get-state'),
  getTelemetry: () => ipcRenderer.invoke('jar:get-telemetry'),
  acceptConsent: (opts) => ipcRenderer.invoke('jar:accept-consent', opts),
  signIn: () => ipcRenderer.invoke('jar:sign-in'),
  signInWithSupabase: (creds) => ipcRenderer.invoke('jar:sign-in-supabase', creds),
  signOut: () => ipcRenderer.invoke('jar:sign-out'),
  openPortal: (section) => ipcRenderer.invoke('jar:open-portal', section),
  revokeConsent: () => ipcRenderer.invoke('jar:revoke-consent'),
  stopCurrentProcess: () => ipcRenderer.invoke('jar:stop-current'),
  postpone: (presetOrMs, label) => ipcRenderer.invoke('jar:postpone', { presetOrMs, label }),
  postponeHours: (hours) => ipcRenderer.invoke('jar:postpone-hours', { hours }),
  resume: () => ipcRenderer.invoke('jar:resume'),
  updateSettings: (patch) => ipcRenderer.invoke('jar:update-settings', patch),
  runSandboxSelfTest: () => ipcRenderer.invoke('jar:sandbox-self-test'),
  openSandboxFolder: () => ipcRenderer.invoke('jar:open-sandbox-folder'),
  uninstallApp: () => ipcRenderer.invoke('jar:uninstall'),
  quitApp: () => ipcRenderer.invoke('jar:quit'),
  onStateUpdate: (cb) => {
    const listener = (_evt, snapshot) => cb(snapshot);
    ipcRenderer.on('jar:state-update', listener);
    return () => ipcRenderer.removeListener('jar:state-update', listener);
  },
  onTelemetryUpdate: (cb) => {
    const listener = (_evt, telemetry) => cb(telemetry);
    ipcRenderer.on('jar:telemetry-update', listener);
    return () => ipcRenderer.removeListener('jar:telemetry-update', listener);
  },
});
