import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  powerMonitor,
  shell,
} from 'electron';
import { ConfigStore } from './store.mjs';
import { setAutostart } from './autostart.mjs';
import { ComputeSupervisor, computeUntilTomorrowMs } from './supervisor.mjs';
import {
  DEFAULT_MODEL_SHAPE,
  POSTPONE_PRESETS_MS,
  WORKER_STATES,
  decodeTrainingResult,
  encodeTrainingTask,
  parameterCount,
} from '../shared/protocol.mjs';
import { runSandboxedWasiJob } from '../sandbox/runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

let mainWindow = null;
let tray = null;
let supervisor = null;
let store = null;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

function resolveBundledWasmPath() {
  if (process.resourcesPath) {
    const p = path.join(process.resourcesPath, 'wasm-trainer', 'dist', 'jar-trainer.wasm');
    if (fs.existsSync(p)) return p;
  }
  return path.join(rootDir, 'wasm-trainer', 'dist', 'jar-trainer.wasm');
}

function buildTrayIcon(state) {
  // Crisp programmatic 22x22 SVG icon for macOS menu bar / Windows & Linux tray
  const dotColor =
    state === WORKER_STATES.COMPUTING
      ? '#52c4a8'
      : state === WORKER_STATES.STOPPED || state === WORKER_STATES.POSTPONED
        ? '#e5a93b'
        : '#9aa3b2';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22">
    <rect x="2" y="2" width="18" height="18" rx="5" fill="#141821" stroke="${dotColor}" stroke-width="1.8"/>
    <path d="M7.5 14.5V7.5h2.2v7H7.5zm4.8 0l2.4-7h2.1l-2.4 7h-2.1z" fill="#f3f5f8"/>
    <circle cx="16.8" cy="5.5" r="2.6" fill="${dotColor}"/>
  </svg>`;
  return nativeImage
    .createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
    .resize({ width: 18, height: 18 });
}

function formatRemaining(untilMs) {
  if (!untilMs) return '';
  const diffMin = Math.max(1, Math.ceil((untilMs - Date.now()) / 60000));
  if (diffMin < 60) return `${diffMin}m left`;
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  return m ? `${h}h ${m}m left` : `${h}h left`;
}

function statusLabelForTray(snap) {
  switch (snap.state) {
    case WORKER_STATES.AWAITING_CONSENT:
      return 'Awaiting consent';
    case WORKER_STATES.COMPUTING:
      return snap.currentJob
        ? `Computing · Round ${snap.currentJob.round}`
        : 'Computing';
    case WORKER_STATES.IDLE:
      return 'Active · Waiting for next shard';
    case WORKER_STATES.STOPPED:
      return 'Stopped by user';
    case WORKER_STATES.POSTPONED:
      return `Postponed (${formatRemaining(snap.postponeUntil)})`;
    case WORKER_STATES.PAUSED_BATTERY:
      return 'Paused (on battery)';
    case WORKER_STATES.ERROR:
      return 'Reconnecting to coordinator…';
    default:
      return snap.state;
  }
}

function refreshTray(snap) {
  if (!tray) return;
  tray.setImage(buildTrayIcon(snap.state));
  tray.setToolTip(`J.A.R. Compute — ${statusLabelForTray(snap)}`);

  const canControl = snap.consentAccepted;
  const isPaused =
    snap.state === WORKER_STATES.STOPPED || snap.state === WORKER_STATES.POSTPONED;

  const menu = Menu.buildFromTemplate([
    { label: `J.A.R. Compute — ${statusLabelForTray(snap)}`, enabled: false },
    { type: 'separator' },
    {
      label: 'Open Control Panel',
      click: () => showWindow(),
    },
    { type: 'separator' },
    {
      label: 'Stop Current Process',
      enabled: canControl && snap.state !== WORKER_STATES.STOPPED,
      click: () => supervisor.stopCurrentProcess(),
    },
    {
      label: 'Postpone 2 Hours',
      enabled: canControl,
      click: () => supervisor.postpone(POSTPONE_PRESETS_MS['2h'], '2h'),
    },
    {
      label: 'Postpone…',
      enabled: canControl,
      submenu: [
        { label: '30 minutes', click: () => supervisor.postpone(POSTPONE_PRESETS_MS['30m'], '30m') },
        { label: '1 hour', click: () => supervisor.postpone(POSTPONE_PRESETS_MS['1h'], '1h') },
        { label: '2 hours', click: () => supervisor.postpone(POSTPONE_PRESETS_MS['2h'], '2h') },
        { label: '4 hours', click: () => supervisor.postpone(POSTPONE_PRESETS_MS['4h'], '4h') },
        {
          label: 'Until tomorrow (08:00)',
          click: () => supervisor.postpone(computeUntilTomorrowMs(), 'tomorrow'),
        },
      ],
    },
    {
      label: 'Resume Computing',
      visible: canControl && isPaused,
      click: () => supervisor.resume(),
    },
    { type: 'separator' },
    {
      label: 'Start automatically at login',
      type: 'checkbox',
      checked: Boolean(snap.autostartEnabled),
      enabled: canControl,
      click: (item) => supervisor.updateSettings({ autostartEnabled: item.checked }),
    },
    { type: 'separator' },
    {
      label: 'Quit J.A.R. Compute',
      click: async () => {
        isQuitting = true;
        await supervisor.destroy();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function showWindow() {
  if (!mainWindow) {
    createWindow();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 680,
    height: 760,
    minWidth: 540,
    minHeight: 620,
    title: 'J.A.R. Compute',
    backgroundColor: '#0e1013',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('close', (event) => {
    if (!isQuitting && store?.get().consentAccepted) {
      // Keep running quietly in the menu bar / system tray after consent
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

async function runOfflineSandboxSelfTest() {
  const wasmPath = resolveBundledWasmPath();
  if (!fs.existsSync(wasmPath)) {
    return { ok: false, error: 'Bundled WASI trainer not found' };
  }
  const wasmBytes = fs.readFileSync(wasmPath);
  const shape = DEFAULT_MODEL_SHAPE;
  const pCount = parameterCount(shape);
  const weights = new Float32Array(pCount).fill(0.05);
  const numSamples = 64;
  const features = new Float32Array(numSamples * shape.inDim);
  const labels = new Uint32Array(numSamples);
  for (let s = 0; s < numSamples; s++) {
    const cls = s % shape.outDim;
    labels[s] = cls;
    for (let d = 0; d < shape.inDim; d++) {
      features[s * shape.inDim + d] = d % shape.outDim === cls ? 1.5 : -0.3;
    }
  }
  const inputBytes = encodeTrainingTask({
    ...shape,
    epochs: 15,
    learningRate: 0.2,
    l2Reg: 1e-4,
    weights,
    features,
    labels,
  });

  const run = await runSandboxedWasiJob({
    sandboxBaseDir: supervisor.sandboxBaseDir,
    wasmBytes,
    inputBytes,
    nodeExecutable: process.execPath,
  });
  const res = decodeTrainingResult(run.resultBytes);
  return {
    ok: true,
    sandboxMode: run.sandboxMode,
    durationMs: run.durationMs,
    initialLoss: Number(res.initialLoss.toFixed(4)),
    finalLoss: Number(res.finalLoss.toFixed(4)),
    finalAccuracy: Number((res.finalAccuracy * 100).toFixed(1)),
  };
}

app.on('second-instance', () => {
  showWindow();
});

app.whenReady().then(() => {
  const userDataDir = path.join(app.getPath('userData'), 'JARCompute');
  const sandboxBaseDir = path.join(userDataDir, 'sandbox');
  store = new ConfigStore(userDataDir);

  supervisor = new ComputeSupervisor({
    store,
    sandboxBaseDir,
    nodeExecutable: process.execPath,
    onAutostartChange: (enabled) => setAutostart(app, enabled),
  });

  createWindow();

  tray = new Tray(buildTrayIcon(supervisor.state));
  tray.on('click', () => {
    if (process.platform !== 'darwin') showWindow();
  });
  tray.on('double-click', () => showWindow());

  supervisor.on('state', (snap) => {
    refreshTray(snap);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('jar:state-update', snap);
    }
  });

  // Refresh postpone countdown in tray every 30s
  setInterval(() => {
    if (supervisor?.state === WORKER_STATES.POSTPONED) {
      refreshTray(supervisor.getSnapshot());
    }
  }, 30000);

  // Automatic battery awareness
  powerMonitor.on('on-battery', () => supervisor.setBatteryState(true));
  powerMonitor.on('on-ac', () => supervisor.setBatteryState(false));
  if (typeof powerMonitor.isOnBatteryPower === 'function' && powerMonitor.isOnBatteryPower()) {
    supervisor.setBatteryState(true);
  }

  // IPC handlers
  ipcMain.handle('jar:get-state', () => supervisor.getSnapshot());
  ipcMain.handle('jar:accept-consent', (_e, opts) => supervisor.acceptConsent(opts));
  ipcMain.handle('jar:revoke-consent', () => supervisor.revokeConsent());
  ipcMain.handle('jar:stop-current', () => supervisor.stopCurrentProcess());
  ipcMain.handle('jar:postpone', (_e, { presetOrMs, label }) => {
    const ms =
      presetOrMs === 'tomorrow'
        ? computeUntilTomorrowMs()
        : POSTPONE_PRESETS_MS[presetOrMs] || Number(presetOrMs) || POSTPONE_PRESETS_MS['2h'];
    return supervisor.postpone(ms, label || String(presetOrMs));
  });
  ipcMain.handle('jar:resume', () => supervisor.resume());
  ipcMain.handle('jar:update-settings', (_e, patch) => supervisor.updateSettings(patch));
  ipcMain.handle('jar:sandbox-self-test', () => runOfflineSandboxSelfTest());
  ipcMain.handle('jar:open-sandbox-folder', () => shell.openPath(supervisor.sandboxBaseDir));
  ipcMain.handle('jar:quit', async () => {
    isQuitting = true;
    await supervisor.destroy();
    app.quit();
  });

  const startedAtLogin = process.argv.includes('--autostart');
  const snap = supervisor.getSnapshot();
  refreshTray(snap);
  supervisor.start();

  // Always show the window on first run (consent required) or manual launch;
  // stay quietly in the tray when launched via login autostart after consent.
  if (!snap.consentAccepted || !startedAtLogin) {
    mainWindow.once('ready-to-show', () => mainWindow.show());
  }
});

app.on('before-quit', async () => {
  isQuitting = true;
  if (supervisor) await supervisor.destroy();
});

app.on('window-all-closed', () => {
  if (!store?.get().consentAccepted) {
    app.quit();
  }
});
