import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  powerMonitor,
  shell,
} from 'electron';
import { ConfigStore } from './store.mjs';
import { setAutostart } from './autostart.mjs';
import { ComputeSupervisor, computeUntilTomorrowMs } from './supervisor.mjs';
import { collectResourceTelemetry } from './telemetry.mjs';
import { performCleanUninstall } from './uninstall.mjs';
import {
  DEFAULT_MODEL_SHAPE,
  POSTPONE_PRESETS_MS,
  WORKER_STATES,
  decodeTrainingResult,
  encodeTrainingTask,
  parameterCount,
} from '../shared/protocol.mjs';
import { runSandboxedWasiJob } from '../shared/sandbox-runner.mjs';
import { DEFAULT_SUPABASE_URL, DEFAULT_SUPABASE_PUBLISHABLE_KEY, JAR_MEDICAL_PORTAL_URL } from '../shared/supabase-auth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const rawAssetsDir = path.join(__dirname, 'assets');
const unpackedAssetsDir = rawAssetsDir.replace('app.asar', 'app.asar.unpacked');
const assetsDir = fs.existsSync(unpackedAssetsDir) ? unpackedAssetsDir : rawAssetsDir;

let mainWindow = null;
let tray = null;
let supervisor = null;
let store = null;
let userDataDir = null;
let isQuitting = false;
let telemetryTimer = null;
let updates = null;
let updateStatus = 'Automatic updates disabled';

function appendAppLog(line) {
  if (!userDataDir) return;
  try {
    fs.appendFileSync(
      path.join(userDataDir, 'app.log'),
      `[${new Date().toISOString()}] ${line}\n`
    );
  } catch {}
}

process.on('uncaughtException', (err) => {
  appendAppLog(`UNCAUGHT: ${err?.stack || err}`);
});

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

function loadTrayIcon(state) {
  let variant = 'standby';
  if (state === WORKER_STATES.COMPUTING) {
    variant = 'active';
  } else if (state === WORKER_STATES.STOPPED) {
    variant = 'stopped';
  } else if (state === WORKER_STATES.POSTPONED || state === WORKER_STATES.PAUSED_BATTERY) {
    variant = 'paused';
  }

  // Real pre-rendered official J.A.R. Medical PNGs (Electron auto-loads @2x on Retina!)
  const pngPath = path.join(assetsDir, `tray-${variant}.png`);
  if (fs.existsSync(pngPath)) {
    const img = nativeImage.createFromPath(pngPath);
    if (!img.isEmpty()) {
      return process.platform === 'darwin' ? img.resize({ width: 18, height: 18 }) : img;
    }
  }
  const fallback = nativeImage.createFromPath(path.join(assetsDir, 'icon.png'));
  return fallback.resize({ width: 18, height: 18 });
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
  if (snap.consentAccepted && !snap.signedIn) return snap.signingIn ? 'Signing in' : 'JAR Medical sign-in required';
  switch (snap.state) {
    case WORKER_STATES.AWAITING_CONSENT:
      return 'Consent required';
    case WORKER_STATES.COMPUTING:
      if (snap.currentJob?.jobType === 'transcribe') {
        return 'Transcribing audio (isolated)';
      }
      return snap.currentJob
        ? `Research running · Round ${snap.currentJob.round}/${snap.currentJob.totalRounds}`
        : 'Research running';
    case WORKER_STATES.IDLE:
      return 'Standby (low CPU · no active project)';
    case WORKER_STATES.STOPPED:
      return 'Stopped by user';
    case WORKER_STATES.POSTPONED:
      return `Paused (${formatRemaining(snap.postponeUntil)})`;
    case WORKER_STATES.PAUSED_BATTERY:
      return 'Paused (on battery)';
    default:
      return snap.state;
  }
}

async function promptAndUninstall() {
  const res = await dialog.showMessageBox(mainWindow || undefined, {
    type: 'warning',
    title: 'Uninstall J.A.R. Compute',
    message: 'Remove J.A.R. Compute from this computer?',
    detail:
      'This will immediately stop any compute task, disable login autostart, delete the isolated sandbox folder and local settings, and remove the app.',
    buttons: ['Cancel', 'Uninstall J.A.R. Compute'],
    defaultId: 0,
    cancelId: 0,
  });

  if (res.response !== 1) return { ok: false, cancelled: true };

  isQuitting = true;
  stopTelemetryLoop();
  updates?.stop();
  const outcome = await performCleanUninstall({
    electronApp: app,
    shell,
    supervisor,
    userDataDir,
  });

  if (outcome.actions?.length) {
    await dialog.showMessageBox({
      type: 'info',
      title: 'J.A.R. Compute Uninstalled',
      message: 'J.A.R. Compute has been cleaned up.',
      detail: outcome.actions.join('\n'),
      buttons: ['OK'],
    });
  }

  app.quit();
  return outcome;
}

function refreshTray(snap) {
  if (!tray) return;
  tray.setImage(loadTrayIcon(snap.state));
  tray.setToolTip(`J.A.R. Compute — ${statusLabelForTray(snap)}`);

  const canControl = snap.consentAccepted && snap.signedIn;
  const isPaused =
    snap.state === WORKER_STATES.STOPPED || snap.state === WORKER_STATES.POSTPONED;

  const menu = Menu.buildFromTemplate([
    { label: `J.A.R. Compute — ${statusLabelForTray(snap)}`, enabled: false },
    { type: 'separator' },
    {
      label: 'Open Dashboard',
      click: () => showWindow(),
    },
    { type: 'separator' },
    {
      label: 'Stop Current Process',
      enabled: canControl && snap.state !== WORKER_STATES.STOPPED,
      click: () => supervisor.stopCurrentProcess(),
    },
    {
      label: 'Pause for 4 Hours',
      enabled: canControl,
      click: () => supervisor.postpone(POSTPONE_PRESETS_MS['4h'], '4h'),
    },
    {
      label: 'Pause for 12 Hours',
      enabled: canControl,
      click: () => supervisor.postpone(POSTPONE_PRESETS_MS['12h'], '12h'),
    },
    {
      label: 'Pause for…',
      enabled: canControl,
      submenu: [
        { label: '1 hour', click: () => supervisor.postpone(POSTPONE_PRESETS_MS['1h'], '1h') },
        { label: '4 hours', click: () => supervisor.postpone(POSTPONE_PRESETS_MS['4h'], '4h') },
        { label: '12 hours', click: () => supervisor.postpone(POSTPONE_PRESETS_MS['12h'], '12h') },
        { label: '24 hours', click: () => supervisor.postpone(POSTPONE_PRESETS_MS['24h'], '24h') },
        {
          label: 'Until tomorrow (08:00)',
          click: () => supervisor.postpone(computeUntilTomorrowMs(), 'tomorrow'),
        },
        { type: 'separator' },
        { label: 'Custom hours (open Dashboard)…', click: () => showWindow() },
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
    {
      label: updateStatus, enabled: false,
    },
    {
      label: 'Check for updates', enabled: Boolean(updates),
      click: () => updates?.check(),
    },
    {
      label: 'Uninstall J.A.R. Compute…',
      click: () => promptAndUninstall(),
    },
    { type: 'separator' },
    {
      label: 'Quit J.A.R. Compute',
      click: async () => {
        isQuitting = true;
        stopTelemetryLoop();
        await supervisor.destroy();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function stopTelemetryLoop() {
  if (telemetryTimer) {
    clearTimeout(telemetryTimer);
    telemetryTimer = null;
  }
}

async function emitTelemetryAndReschedule() {
  stopTelemetryLoop();
  if (isQuitting || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) {
    return; // Zero background telemetry overhead when window is closed to tray!
  }
  try {
    const snap = supervisor.getSnapshot();
    if (!snap.signedIn) return;
    const data = await collectResourceTelemetry({
      electronApp: app,
      activeWorkerPid: snap.activeWorkerPid,
      cpuLimitPercent: snap.cpuLimitPercent,
      memLimitMb: snap.currentJob?.maxMemMb || 512,
    });
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      mainWindow.webContents.send('jar:telemetry-update', data);
    }
    const nextMs = snap.state === WORKER_STATES.COMPUTING ? 1500 : 5000;
    telemetryTimer = setTimeout(() => emitTelemetryAndReschedule(), nextMs);
  } catch {}
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow({ showWhenReady: true });
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  emitTelemetryAndReschedule();
}

function createWindow({ showWhenReady = true } = {}) {
  const appIcon = nativeImage.createFromPath(path.join(assetsDir, 'icon.png'));
  mainWindow = new BrowserWindow({
    width: 740,
    height: 820,
    minWidth: 580,
    minHeight: 640,
    title: 'J.A.R. Compute',
    icon: appIcon.isEmpty() ? undefined : appIcon,
    backgroundColor: '#0e1013',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (showWhenReady) {
    mainWindow.once('ready-to-show', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
        emitTelemetryAndReschedule();
      }
    });
  }

  mainWindow.on('show', () => emitTelemetryAndReschedule());
  mainWindow.on('hide', () => stopTelemetryLoop());

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    appendAppLog(`did-fail-load: ${code} ${desc}`);
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && store?.get().consentAccepted) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

async function runOfflineSandboxSelfTest() {
  const wasmPath = resolveBundledWasmPath();
  if (!fs.existsSync(wasmPath)) {
    return { ok: false, error: 'Bundled WASI trainer not found' };
  }
  const wasmBytes = fs.readFileSync(wasmPath);
  const shape = DEFAULT_MODEL_SHAPE;
  const pCount = parameterCount(shape);
  const weights = new Float32Array(pCount);
  for (let i = 0; i < pCount; i++) {
    weights[i] = (((i * 2654435761) >>> 0) % 1000) / 1000 * 0.4 - 0.2;
  }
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

app.on('second-instance', () => showWindow());
app.on('activate', () => showWindow());

app.whenReady().then(() => {
  userDataDir = path.join(app.getPath('userData'), 'JARCompute');
  const sandboxBaseDir = path.join(userDataDir, 'sandbox');
  store = new ConfigStore(userDataDir, { desktop: true });

  if (process.platform === 'darwin' && app.dock) {
    const dockIcon = nativeImage.createFromPath(path.join(assetsDir, 'icon.png'));
    if (!dockIcon.isEmpty()) app.dock.setIcon(dockIcon);
  }

  supervisor = new ComputeSupervisor({
    store,
    sandboxBaseDir,
    nodeExecutable: process.execPath,
    supabaseUrl: DEFAULT_SUPABASE_URL,
    supabasePublishableKey: DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    onAutostartChange: (enabled) => setAutostart(app, enabled),
    openSignInUrl: async (value) => {
      const url = new URL(value);
      if (url.origin !== 'https://office.jar-medical.tech' || url.username || url.password) {
        throw new Error('Sign-in must use office.jar-medical.tech.');
      }
      await shell.openExternal(url.href);
    },
  });

  const loginSettings =
    process.platform === 'darwin' || process.platform === 'win32'
      ? app.getLoginItemSettings()
      : {};
  const startedAtLogin =
    process.argv.includes('--autostart') ||
    Boolean(loginSettings.wasOpenedAtLogin || loginSettings.wasOpenedAsHidden);
  const initialSnap = supervisor.getSnapshot();
  const shouldShow = !initialSnap.signedIn || !startedAtLogin;

  createWindow({ showWhenReady: shouldShow });

  tray = new Tray(loadTrayIcon(supervisor.state));
  tray.on('click', () => {
    if (process.platform !== 'darwin') showWindow();
  });
  tray.on('double-click', () => showWindow());

  supervisor.on('state', (snap) => {
    refreshTray(snap);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('jar:state-update', snap);
    }
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      emitTelemetryAndReschedule();
    }
  });

  // Refresh postpone countdown in tray every 30s (does nothing when not postponed)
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

  // Expiry must also lock a paused or stopped dashboard.
  setInterval(() => {
    const { workerToken, workerExpiresAt } = store.get();
    if (workerToken && workerExpiresAt <= Date.now()) void supervisor.signOut();
  }, 1000);

  function authenticated(channel, handler) {
    ipcMain.handle(channel, (...args) => {
      if (!supervisor.getSnapshot().signedIn) throw new Error('Sign in to J.A.R. Compute first.');
      return handler(...args);
    });
  }

  // IPC handlers
  ipcMain.handle('jar:get-state', () => supervisor.getSnapshot());
  authenticated('jar:get-telemetry', () => {
    const snap = supervisor.getSnapshot();
    return collectResourceTelemetry({
      electronApp: app,
      activeWorkerPid: snap.activeWorkerPid,
      cpuLimitPercent: snap.cpuLimitPercent,
      memLimitMb: snap.currentJob?.maxMemMb || 512,
    });
  });
  ipcMain.handle('jar:accept-consent', (_e, opts) => supervisor.acceptConsent(opts));
  ipcMain.handle('jar:revoke-consent', () => supervisor.revokeConsent());
  ipcMain.handle('jar:sign-in', () => supervisor.signIn());
  ipcMain.handle('jar:sign-in-supabase', (_e, creds) => supervisor.signInWithSupabase(creds));
  ipcMain.handle('jar:sign-out', () => supervisor.signOut());
  ipcMain.handle('jar:open-portal', async (_e, section) => {
    const allowedHashes = new Set(['', 'signin', 'register', 'forgot']);
    const clean = String(section || '').replace(/^#/, '');
    if (!allowedHashes.has(clean)) throw new Error('Unsupported portal section.');
    const target = clean ? `${JAR_MEDICAL_PORTAL_URL}#${clean}` : JAR_MEDICAL_PORTAL_URL;
    await shell.openExternal(target);
  });
  authenticated('jar:stop-current', () => supervisor.stopCurrentProcess());
  authenticated('jar:postpone', (_e, { presetOrMs, label }) => {
    const ms =
      presetOrMs === 'tomorrow'
        ? computeUntilTomorrowMs()
        : POSTPONE_PRESETS_MS[presetOrMs] || Number(presetOrMs) || POSTPONE_PRESETS_MS['4h'];
    return supervisor.postpone(ms, label || String(presetOrMs));
  });
  authenticated('jar:postpone-hours', (_e, { hours }) => supervisor.postponeHours(hours));
  authenticated('jar:resume', () => supervisor.resume());
  authenticated('jar:update-settings', (_e, patch) => supervisor.updateSettings(patch));
  authenticated('jar:sandbox-self-test', () => runOfflineSandboxSelfTest());
  authenticated('jar:open-sandbox-folder', () => shell.openPath(supervisor.sandboxBaseDir));
  ipcMain.handle('jar:uninstall', () => promptAndUninstall());
  ipcMain.handle('jar:quit', async () => {
    isQuitting = true;
    stopTelemetryLoop();
    await supervisor.destroy();
    app.quit();
  });

  refreshTray(initialSnap);
  supervisor.start();
  if (app.isPackaged) {
    import('./updates.bundle.cjs').then(({ default: updater }) => {
      updates = updater.startUpdates(status => {
        updateStatus = status;
        refreshTray(supervisor.getSnapshot());
      });
      refreshTray(supervisor.getSnapshot());
    }).catch(() => appendAppLog('Could not start signed updates.'));
  }
});

app.on('before-quit', async () => {
  isQuitting = true;
  stopTelemetryLoop();
  if (supervisor) await supervisor.destroy();
});

app.on('window-all-closed', () => {
  if (!store?.get().consentAccepted) {
    app.quit();
  }
});
