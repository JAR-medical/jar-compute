import { spawn } from 'node:child_process';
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
  nativeTheme,
  powerMonitor,
  session,
  shell,
} from 'electron';
import { AccountAccess, DEFAULT_COORDINATOR_URL, PRODUCTION_COORDINATOR } from './access.mjs';
import { HostEngine, bundledWhisper } from './host-engine.mjs';
import { registerAppImage, setAutostart } from './autostart.mjs';
import { performCleanUninstall } from './uninstall.mjs';
import { mayRestart, readRestart, writeRestart } from './update-restart.mjs';
import { createVoice, windowColor } from './voice/index.mjs';
import { portalUrl } from '../shared/supabase-auth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const rawAssetsDir = path.join(__dirname, 'assets');
const unpackedAssetsDir = rawAssetsDir.replace('app.asar', 'app.asar.unpacked');
const assetsDir = fs.existsSync(unpackedAssetsDir) ? unpackedAssetsDir : rawAssetsDir;

let mainWindow = null;
let tray = null;
let access = null;
let hostEngine = null;
let moduleWindow = null;
let voice = null;
let userDataDir = null;
let isQuitting = false;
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

// Avoid Apple Keychain ("JAR Auris Safe Storage") prompts on macOS.
if (process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain');

// Preserve the existing profile across the JAR Auris rename, including credentials and history.
const legacyProfile = path.join(app.getPath('appData'), 'J.A.R. Compute');
if (app.isPackaged && fs.existsSync(path.join(legacyProfile, 'JARCompute')) &&
    !fs.existsSync(path.join(app.getPath('userData'), 'JARCompute'))) app.setPath('userData', legacyProfile);
const gotLock = app.requestSingleInstanceLock();
const wayland = process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland';
// Wayland doesn't let an app place its windows or keep them on top, which the dictation bar needs.
// XWayland does, but it can only be chosen on the command line.
const restarting = gotLock && wayland && Boolean(process.env.DISPLAY) && !process.argv.some((arg) => arg.startsWith('--ozone-platform'));
if (!gotLock) {
  app.quit();
} else if (restarting) {
  app.releaseSingleInstanceLock();
  spawn(process.env.APPIMAGE || process.execPath, [...process.argv.slice(1), '--ozone-platform=x11'], { detached: true, stdio: 'ignore' }).unref();
  app.exit(0);
}

function loadTrayIcon() {
  const variant = voice?.controller.getState().phase === 'recording' ? 'active' : 'standby';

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

async function promptAndUninstall() {
  const res = await dialog.showMessageBox(mainWindow || undefined, {
    type: 'warning',
    title: 'JAR Auris',
    message: 'Remove JAR Auris from this computer?',
    detail: 'Your notes, history, dictionary, snippets and settings on this computer are deleted too. To keep them, cancel and make a backup under Settings, Data and privacy.',
    buttons: ['Cancel', 'Uninstall'],
    defaultId: 0,
    cancelId: 0,
  });

  if (res.response !== 1) return { ok: false, cancelled: true };

  isQuitting = true;
  hostEngine?.stop();
  access.clear();
  updates?.stop();
  // The key of this computer would keep its place in the plan. Offline, the app goes without it.
  await Promise.race([voice.signOut().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]);
  await voice.destroy(); // its files are deleted next
  const outcome = await performCleanUninstall({
    electronApp: app,
    shell,
    userDataDir,
  });

  if (outcome.actions?.length) {
    await dialog.showMessageBox({
      type: 'info',
      title: 'JAR Auris',
      message: 'Your data on this computer was deleted.',
      detail: outcome.actions.join('\n'),
      buttons: ['OK'],
    });
  }

  app.quit();
  return outcome;
}

/** Until 1.8.0 the Mac app was called J.A.R. Compute, so an update leaves that one next to this one. */
async function offerToRemoveOldApp() {
  const old = '/Applications/J.A.R. Compute.app';
  const asked = path.join(userDataDir, 'old-app-kept');
  if (process.platform !== 'darwin' || !app.isPackaged || process.execPath.startsWith(old) || !fs.existsSync(old) || fs.existsSync(asked)) return;
  const { response } = await dialog.showMessageBox({
    type: 'question', title: 'JAR Auris', message: 'Move the old version to the Trash?',
    detail: 'J.A.R. Compute is now called JAR Auris. Your history, dictionary and settings stay.',
    buttons: ['Move to Trash', 'Keep'], defaultId: 0, cancelId: 1,
  });
  try {
    if (response === 0) await shell.trashItem(old);
    else fs.writeFileSync(asked, '');
  } catch (err) {
    appendAppLog(`could not remove the old app: ${err.message}`);
  }
}

function refreshTray() {
  if (!tray) return;
  const dictating = voice.controller.getState().phase === 'recording';
  tray.setImage(loadTrayIcon());
  tray.setToolTip(dictating ? 'JAR Auris — Dictating' : 'JAR Auris');

  const hosting = hostEngine?.running && !hostEngine?.paused;
  const menu = Menu.buildFromTemplate([
    { label: 'Open JAR Auris', click: () => showWindow() },
    ...(hosting ? [{ label: `JAR Compute Host · ${hostEngine.phase === 'busy' ? 'Running job' : 'Idle standby'}`, click: () => void openModule().catch(() => {}) }] : []),
    { type: 'separator' },
    { label: dictating ? 'Finish Dictation' : 'Start Dictation', click: () => voice.controller.toggleHands() },
    { label: 'Paste Last Dictation', click: () => voice.controller.pasteLast() },
    { label: 'Scratchpad', click: () => voice.openScratchpad() },
    { type: 'separator' },
    { label: 'Settings…', click: () => voice.openSettings('general') },
    { label: updateStatus, enabled: false },
    { label: 'Check for updates', enabled: Boolean(updates), click: () => updates?.check() },
    { type: 'separator' },
    {
      label: 'Quit JAR Auris',
      click: async () => {
        isQuitting = true;
        hostEngine?.stop();
        access.clear();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

// The approved page has a separate, memory-only Chromium session with only the
// minimal host status/control preload bridge, no external navigation or network.
async function openModule() {
  if (moduleWindow && !moduleWindow.isDestroyed()) return moduleWindow.focus();
  const html = await access.download();
  if (moduleWindow && !moduleWindow.isDestroyed()) return moduleWindow.focus();
  const isolated = session.fromPartition('jar-research', { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_wc, _permission, respond) => respond(false));
  isolated.webRequest.onBeforeRequest((request, respond) => {
    respond({ cancel: !/^(data:|blob:)/.test(request.url) });
  });
  const win = new BrowserWindow({
    width: 780, height: 680, title: 'JAR Compute Host', show: false,
    webPreferences: { session: isolated, preload: path.join(__dirname, 'host-preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      devTools: false, webSecurity: true, navigateOnDragDrop: false },
  });
  moduleWindow = win;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.on('closed', () => { if (moduleWindow === win) moduleWindow = null; });
  try {
    await win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
    if (!win.isDestroyed()) win.show();
  } catch (error) {
    if (!win.isDestroyed()) win.destroy();
    throw error;
  }
}

/** open: { page, note } to go to a page, or to a new note */
function showWindow(open = null) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow({ showWhenReady: true, page: open?.page });
    return;
  }
  if (open) mainWindow.webContents.send('voice:open', open);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (process.platform === 'darwin') app.focus({ steal: true }); // the dictation bar doesn't activate the app
}

function createWindow({ showWhenReady = true, inactive = false, page = null } = {}) {
  const appIcon = nativeImage.createFromPath(path.join(assetsDir, 'icon.png'));
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 740,
    minWidth: 860,
    minHeight: 600,
    title: 'JAR Auris',
    icon: appIcon.isEmpty() ? undefined : appIcon,
    backgroundColor: windowColor(),
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : {}),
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
        if (inactive) return mainWindow.showInactive();
        mainWindow.show();
        mainWindow.focus();
      }
    });
  }


  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    appendAppLog(`did-fail-load: ${code} ${desc}`);
  });

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    if (staysInBackground()) {
      event.preventDefault();
      mainWindow.hide();
    } else setImmediate(() => app.quit()); // before setup is finished there is nothing to keep running
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'), page ? { hash: page } : {});
}

const staysInBackground = () => voice.store.settings.onboarded;

/** macOS needs the Edit menu for copy and paste. Elsewhere the menu bar would only take up space. */
function createAppMenu() {
  if (process.platform !== 'darwin') return Menu.setApplicationMenu(null);
  app.setAboutPanelOptions({ applicationVersion: app.getVersion().split('.')[0], version: app.getVersion(), copyright: 'J.A.R. Medical, jar-medical.tech' });
  const pages = ['Home', 'Notes', 'Insights', 'Dictionary', 'Snippets', 'Style', 'Dashboard'];
  return Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [
      { role: 'about' },
      { label: 'Check for Updates…', click: () => { voice.openSettings('system'); void updates?.check(); } }, { type: 'separator' },
      { label: 'Settings…', accelerator: 'Command+,', click: () => voice.openSettings('general') }, { type: 'separator' },
      { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'File', submenu: [
      { label: 'New Note', accelerator: 'Command+N', click: () => showWindow({ page: 'notes', note: true }) },
      { label: 'Scratchpad', click: () => voice.openScratchpad() }, { type: 'separator' },
      { role: 'close' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      ...pages.map((name, i) => ({ label: name, accelerator: `Command+${i + 1}`, click: () => showWindow({ page: name.toLowerCase() }) })), { type: 'separator' },
      { role: 'togglefullscreen' },
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [
      { label: 'JAR Auris Help', click: () => showWindow({ page: 'help' }) },
      { label: 'Dashboard on the Web', click: () => void shell.openExternal(portalUrl('dashboard')) },
    ] },
  ]));
}

app.on('second-instance', (_event, argv) => {
  // `jar-auris --dictate` starts and stops a dictation, for desktops that only offer their own shortcuts.
  if (argv.includes('--dictate')) voice?.controller.toggleHands();
  else showWindow();
});
app.on('activate', () => showWindow());
nativeTheme.on('updated', () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowColor()); });

/** Development builds never register themselves for login. */
const applyAutostart = (enabled) => (app.isPackaged ? setAutostart(app, enabled) : undefined);

app.whenReady().then(() => {
  if (!gotLock || restarting) return;
  userDataDir = path.join(app.getPath('userData'), 'JARCompute');
  if (process.platform === 'darwin' && app.dock) {
    const dockIcon = nativeImage.createFromPath(path.join(assetsDir, 'icon.png'));
    if (!dockIcon.isEmpty()) app.dock.setIcon(dockIcon);
  }

  access = new AccountAccess({
    close: () => {
      hostEngine?.stop();
      if (moduleWindow && !moduleWindow.isDestroyed()) moduleWindow.destroy();
    },
    onChange: () => voice?.pushState(),
  });

  hostEngine = new HostEngine({
    access,
    userDataDir,
    appVersion: app.getVersion(),
    baseUrl: PRODUCTION_COORDINATOR,
    whisper: bundledWhisper({ rootDir, resourcesPath: process.resourcesPath, packaged: app.isPackaged }),
    onChange: (status) => {
      if (moduleWindow && !moduleWindow.isDestroyed()) {
        moduleWindow.webContents.send('jar:host-status', status);
      }
      refreshTray();
    },
  });

  const loginSettings =
    process.platform === 'darwin' || process.platform === 'win32'
      ? app.getLoginItemSettings()
      : {};
  const startedAtLogin =
    process.argv.includes('--autostart') ||
    Boolean(loginSettings.wasOpenedAtLogin || loginSettings.wasOpenedAsHidden);
  voice = createVoice({
    rootDir, userDataDir, wayland, access, applyAutostart,
    getUpdate: () => ({ status: updateStatus, enabled: Boolean(updates) }), log: appendAppLog,
    apiBaseUrl: app.isPackaged ? PRODUCTION_COORDINATOR : DEFAULT_COORDINATOR_URL,
    getHub: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
    showHub: () => showWindow(),
    onChange: refreshTray,
  });
  if (voice.store.settings.launchAtLogin) applyAutostart(true); // the app may have been moved
  if (wayland) registerAppImage(userDataDir, path.join(assetsDir, 'icon.png'));

  createAppMenu();
  const restartFile = path.join(userDataDir, 'update-restart.json');
  const { restarted, failedVersion } = readRestart(restartFile, app.getVersion());
  createWindow({
    showWhenReady: !voice.store.settings.onboarded || (restarted ? restarted.show : !startedAtLogin),
    inactive: Boolean(restarted?.background),
  });
  voice.start();
  tray = new Tray(loadTrayIcon());
  tray.on('click', () => {
    if (process.platform !== 'darwin') showWindow();
  });
  tray.on('double-click', () => showWindow());

  ipcMain.handle('jar:controls', async event => {
    if (event.sender !== mainWindow?.webContents || !voice.canOpenModule()) return null;
    try { return await access.controls(); } catch { return null; }
  });
  async function launch(event, activate) {
    if (event.sender !== mainWindow?.webContents || !voice.canOpenModule() || (!activate && !access.active)) return false;
    const session = access.session;
    try {
      await openModule();
      if (session !== access.session || !voice.canOpenModule()) return false;
      access.active = true;
      voice.pushState();
      if (activate || !hostEngine.running) {
        void hostEngine.activate();
      }
      return true;
    } catch { return false; }
  }
  ipcMain.handle('jar:activate', event => launch(event, true));
  ipcMain.handle('jar:open-module', event => launch(event, false));
  const isModuleSender = (event) => Boolean(moduleWindow && !moduleWindow.isDestroyed() && event.sender === moduleWindow.webContents);
  ipcMain.handle('jar:host-status', (event) => (isModuleSender(event) ? hostEngine.getStatus() : null));
  ipcMain.handle('jar:host-toggle-pause', (event) => (isModuleSender(event) ? hostEngine.togglePause() : null));
  ipcMain.handle('jar:host-stop', (event) => {
    if (!isModuleSender(event)) return null;
    const res = hostEngine.stop();
    access.active = false;
    voice.pushState();
    return res;
  });
  ipcMain.handle('jar:host-retest', (event) => (isModuleSender(event) ? hostEngine.retest() : null));
  ipcMain.handle('jar:host-options', (event, patch) => (isModuleSender(event) ? hostEngine.setOptions(patch) : null));
  ipcMain.handle('jar:open-portal', async (_e, section) => { await shell.openExternal(portalUrl(section)); });
  async function restartForUpdate(how) {
    const version = updates.ready();
    if (version) writeRestart(restartFile, { version, access: voice.canInsert(), ...how });
    return (await updates.install()) !== false;
  }
  /** Installs a downloaded update while nobody uses the app or the computer. */
  function restartWhenIdle() {
    if (isQuitting || !updates?.ready()) return;
    const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
    if (!mayRestart({
      visible, onboarded: voice.store.settings.onboarded, busy: voice.isBusy(), computing: hostEngine.running,
      otherWindows: Boolean(moduleWindow && !moduleWindow.isDestroyed()) || voice.scratchpadOpen(),
      idleSeconds: powerMonitor.getSystemIdleTime(),
    })) return;
    appendAppLog(`Restarting for version ${updates.ready()}.`);
    restartForUpdate({ show: visible, background: true }).catch((err) => appendAppLog(`Could not restart for the update: ${err.message}`));
  }
  setInterval(restartWhenIdle, 30 * 1000);
  // macOS forgets the Accessibility switch with each unsigned build. Nobody saw the update, so Home has to say it.
  if (restarted?.background && restarted.access) {
    setTimeout(() => {
      if (!voice.canInsert() && mainWindow && !mainWindow.isDestroyed()) mainWindow.showInactive();
    }, 5000);
  }
  ipcMain.handle('jar:update', async (event, install) => {
    if (event.sender !== mainWindow?.webContents || !updates) return false;
    if (install === true) {
      if (!updateStatus.startsWith('Update ready')) return false;
      return restartForUpdate({ show: true, background: false });
    }
    await updates.check();
    return true;
  });
  ipcMain.handle('jar:uninstall', () => promptAndUninstall());

  refreshTray();
  void offerToRemoveOldApp();
  if (app.isPackaged) {
    import('./updates.bundle.cjs').then(({ default: updater }) => {
      updates = updater.startUpdates(status => {
        updateStatus = status;
        voice.pushState();
      }, { failedVersion });
      voice.pushState();
    }).catch(() => {
      updateStatus = 'Updater unavailable';
      voice.pushState();
      appendAppLog('Could not start signed updates.');
    });
  }
});

app.on('before-quit', async () => {
  isQuitting = true;
  hostEngine?.stop();
  access?.clear();
  void voice?.destroy();
});

app.on('window-all-closed', () => {}); // the app lives in the menu bar or system tray
