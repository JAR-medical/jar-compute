import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BrowserWindow, ClipboardItem, app, clipboard, dialog, ipcMain, safeStorage, screen, session, shell, systemPreferences,
} from 'electron';
import { createAccountApiKey, signInWithSupabasePassword, signOutSupabaseSession } from '../../shared/supabase-auth.mjs';
import { VoiceApi } from './api.mjs';
import { DictationController } from './controller.mjs';
import { VoiceHelper, helperBinary } from './helper.mjs';
import { createInserter, createMuter, sharesClipboard } from './insert.mjs';
import { SecretFile } from './secret.mjs';
import { LINUX_APP_ID, SHORTCUT_IDS, chordLabels, defaultShortcuts, normalizeChord, triggerLabels, validateChord } from './shortcuts.mjs';
import { VoiceStore } from './store.mjs';
import { learnCorrections } from './text.mjs';

const rendererDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'renderer');
const platform = process.platform;
const isMac = platform === 'darwin';
const BAR = { width: 440, height: 150, margin: 6 };
const SETTINGS_PAGES = {
  microphone: isMac ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone' : 'ms-settings:privacy-microphone',
  access: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  clipboard: 'x-apple.systempreferences:com.apple.preference.security?Privacy',
  keyboard: 'x-apple.systempreferences:com.apple.Keyboard-Settings.extension',
};

/** Dictation for the whole computer: global shortcuts, dictation bar, transcription and paste. */
export function createVoice({ rootDir, userDataDir, apiBaseUrl, access, wayland = false, log, getHub, showHub, applyAutostart, onChange }) {
  const dir = path.join(userDataDir, 'voice');
  const store = new VoiceStore(dir);
  const secret = new SecretFile(dir, safeStorage);
  const keyLoaded = secret.load().then(() => pushState());
  const api = new VoiceApi({
    baseUrl: apiBaseUrl, userAgent: `JAR-Compute/${app.getVersion()}`,
    getKey: async () => { await keyLoaded; return secret.get(); },
  });
  const helper = new VoiceHelper({
    binary: helperBinary({ rootDir, resourcesPath: process.resourcesPath, packaged: app.isPackaged }), log,
    args: wayland ? ['--wayland', LINUX_APP_ID] : [],
    onReady: () => { if (wayland && store.data.pasteToken !== null) helper.send(`token ${store.data.pasteToken || '-'}`); },
  });
  if (wayland) {
    helper.on('token', (token) => store.setPasteToken(token));
    helper.on('access', (ok) => { if (!ok) store.setPasteToken(null); });
  }
  let bar = null;
  let barPainted = false;
  let scratchpad = null;
  let practice = false; // onboarding "try it" step
  let capturing = false;
  let noticeUntil = 0;
  let fnConflict = false;
  let shortcutsExplained = false; // Wayland: the desktop asks the user, so setup comes first
  let quitting = false;

  const shortcuts = () => ({ ...defaultShortcuts(platform, wayland), ...(wayland ? {} : store.settings.shortcuts) });
  const labels = (id) => {
    if (wayland && helper.status.running && !helper.status.keys) return []; // this desktop has no shortcuts for apps
    const assigned = triggerLabels(wayland && helper.status.triggers?.[id]);
    return assigned.length ? assigned : chordLabels(shortcuts()[id]);
  };
  const send = (win, channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };
  const toPages = (channel, payload) => { send(getHub(), channel, payload); send(scratchpad, channel, payload); };

  // ---- Recorder (runs in the dictation bar window) --------------------------------------

  const asks = new Map();
  let askId = 0;
  function askBar(cmd, payload, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!bar || bar.isDestroyed()) return reject(new Error('The recorder isn’t ready yet.'));
      const key = ++askId;
      const timer = setTimeout(() => { asks.delete(key); reject(new Error('The microphone didn’t respond.')); }, timeoutMs);
      asks.set(key, { resolve, reject, timer });
      send(bar, 'bar:record', { key, cmd, ...payload });
      return undefined;
    });
  }

  const micStatus = () => (isMac || platform === 'win32' ? systemPreferences.getMediaAccessStatus('microphone') : 'granted');

  const recorder = {
    async start(id) {
      const status = micStatus();
      if (isMac && status === 'not-determined') {
        if (!(await systemPreferences.askForMediaAccess('microphone'))) throw new Error('Microphone access is off.');
      } else if (status === 'denied' || status === 'restricted') {
        throw new Error('Microphone access is off. Allow it in your system settings.');
      }
      return askBar('start', { id, microphone: store.settings.microphone });
    },
    async stop(id) {
      const r = await askBar('stop', { id });
      return { wav: Buffer.from(r.wav), durationMs: r.durationMs, peak: r.peak };
    },
    discard: (id) => askBar('discard', { id }),
  };

  // ---- Dictation ----------------------------------------------------------------------

  const muter = createMuter({ helper });
  const insertElsewhere = createInserter({ clipboard, ClipboardItem, helper, settings: () => store.settings, wayland, desktop: process.env.XDG_CURRENT_DESKTOP });
  const EDITABLE = `(() => { const e = document.activeElement; return Boolean(e) && (e.isContentEditable
    || (/^(TEXTAREA|INPUT)$/.test(e.tagName) && !e.readOnly && !e.disabled)); })()`;

  /** Our own windows take the text directly. That needs no permission and leaves the clipboard alone. */
  async function insert(request) {
    const own = BrowserWindow.getFocusedWindow();
    if (!own || own === bar) return insertElsewhere(request);
    if (await own.webContents.executeJavaScript(EDITABLE)) {
      if (request.text) await own.webContents.insertText(request.text);
      return { pasted: true };
    }
    if (!request.text) return { pasted: false, reason: 'No text field is selected.' };
    await clipboard.writeText(request.text);
    return { pasted: false, reason: 'No text field is selected. Copied to your clipboard.' };
  }

  const controller = new DictationController({
    store, api, recorder, insert,
    getApp: async () => {
      const own = BrowserWindow.getFocusedWindow();
      if (own && own !== bar) return { id: 'scratchpad', name: own === scratchpad ? 'Scratchpad' : app.getName() };
      return helper.frontApp();
    },
  });

  let lastPhase = 'idle';
  controller.on('state', (state) => {
    helper.setCancelEnabled(state.phase === 'recording');
    if (state.phase !== lastPhase) {
      if (state.phase === 'recording') {
        if (store.settings.muteWhileDictating) setTimeout(() => { if (controller.rec) muter.mute(); }, 260); // after the start sound
      } else if (lastPhase === 'recording') muter.restore();
      lastPhase = state.phase;
    }
    updateBar();
    onChange();
  });
  controller.on('history', () => { toPages('voice:history-changed'); pushState(); });
  controller.on('notice', (notice) => {
    noticeUntil = Date.now() + notice.ttl;
    updateBar();
    send(bar, 'bar:notice', notice);
    setTimeout(updateBar, notice.ttl + 400);
  });

  const active = () => !quitting && !capturing && (store.settings.onboarded || practice);

  function onShortcut(ev) {
    if (ev.ev === 'capture') return send(getHub(), 'voice:capture', { keys: normalizeChord(ev.keys), done: ev.done });
    if (ev.id) send(getHub(), 'voice:key', { id: ev.id, down: ev.ev === 'down' });
    if (!active()) return undefined;
    if (ev.ev === 'down' && ev.id === 'paste') return controller.pasteLast();
    if (ev.ev === 'down' && ev.id === 'scratchpad') return openScratchpad();
    return controller.handle(ev);
  }
  helper.on('key', onShortcut);
  helper.on('status', () => pushState());

  const applyShortcuts = () => helper.setShortcuts(!wayland || store.settings.onboarded || shortcutsExplained ? shortcuts() : {});

  // ---- Dictation bar window ------------------------------------------------------------------

  function placeBar() {
    if (!bar || bar.isDestroyed()) return;
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const x = Math.round(workArea.x + (workArea.width - BAR.width) / 2);
    const y = Math.round(workArea.y + workArea.height - BAR.height - BAR.margin);
    const now = bar.getBounds();
    if (now.x !== x || now.y !== y) bar.setBounds({ x, y, width: BAR.width, height: BAR.height });
  }

  function updateBar() {
    if (!bar || bar.isDestroyed()) return;
    const state = controller.getState();
    const hold = Boolean(shortcuts().ptt);
    send(bar, 'bar:state', { ...state, sounds: store.settings.sounds, labels: labels(hold ? 'ptt' : 'hands'), hold });
    const visible = state.phase !== 'idle' || Date.now() < noticeUntil || (store.settings.onboarded && store.settings.showBar);
    if (visible && barPainted && !bar.isVisible()) { placeBar(); bar.showInactive(); }
    else if (!visible && bar.isVisible()) bar.hide();
  }

  function createBar() {
    bar = new BrowserWindow({
      width: BAR.width, height: BAR.height,
      title: 'J.A.R. dictation bar',
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, skipTaskbar: true, alwaysOnTop: true, acceptFirstMouse: true, hiddenInMissionControl: true, show: false,
      ...(isMac ? { type: 'panel' } : {}),
      webPreferences: {
        preload: path.join(rendererDir, '..', 'bar-preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
      },
    });
    bar.setAlwaysOnTop(true, 'screen-saver');
    if (isMac) bar.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    else if (platform === 'linux') bar.setVisibleOnAllWorkspaces(true);
    if (platform !== 'linux') bar.setIgnoreMouseEvents(true, { forward: true });
    bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    bar.webContents.on('will-navigate', (e) => e.preventDefault());
    bar.webContents.on('did-finish-load', updateBar);
    // Before its first frame, the transparent window would flash as a white box.
    const painted = () => { barPainted = true; updateBar(); };
    bar.once('ready-to-show', painted);
    setTimeout(painted, 5000); // in case the system never reports it
    bar.webContents.on('render-process-gone', (_e, d) => {
      log(`dictation bar renderer gone: ${d.reason}`);
      for (const a of asks.values()) { clearTimeout(a.timer); a.reject(new Error('The recorder restarted. Try again.')); }
      asks.clear();
      if (!quitting) bar.reload();
    });
    bar.loadFile(path.join(rendererDir, 'bar.html'));
    placeBar();
  }

  const fromBar = (event) => bar && event.sender === bar.webContents;
  ipcMain.on('bar:reply', (event, { key, error, result }) => {
    const ask = fromBar(event) && asks.get(key);
    if (!ask) return;
    asks.delete(key);
    clearTimeout(ask.timer);
    if (error) ask.reject(new Error(error)); else ask.resolve(result);
  });
  ipcMain.on('bar:hit', (event, over) => {
    if (fromBar(event) && platform !== 'linux') bar.setIgnoreMouseEvents(!over, { forward: true });
  });
  ipcMain.on('bar:layout', (event, rects) => {
    // Linux can't pass clicks through a transparent window, so the window takes the shape of the pill.
    if (fromBar(event) && platform === 'linux' && Array.isArray(rects)) bar.setShape(rects);
  });
  ipcMain.on('bar:action', (event, { action, id }) => {
    if (!fromBar(event)) return;
    if (action === 'toggle') controller.toggleHands();
    else if (action === 'finish') controller.finish();
    else if (action === 'cancel') controller.cancel();
    else if (action === 'undo') controller.undoCancel();
    else if (action === 'retry') controller.retry(id, { insert: true });
    else if (action === 'account' || action === 'microphone') openSettings(action);
  });

  // ---- Scratchpad ---------------------------------------------------------------------------

  function openScratchpad() {
    if (scratchpad && !scratchpad.isDestroyed()) {
      if (scratchpad.isFocused()) return scratchpad.close();
      scratchpad.show();
      return scratchpad.focus();
    }
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    scratchpad = new BrowserWindow({
      width: 400, height: 460, minWidth: 300, minHeight: 260,
      x: workArea.x + workArea.width - 430, y: workArea.y + workArea.height - 560,
      title: 'Scratchpad', alwaysOnTop: true, fullscreenable: false, backgroundColor: '#fffdf8', show: false,
      ...(isMac ? { titleBarStyle: 'hiddenInset' } : { autoHideMenuBar: true }),
      webPreferences: {
        preload: path.join(rendererDir, '..', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    scratchpad.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    scratchpad.webContents.on('will-navigate', (e) => e.preventDefault());
    scratchpad.once('ready-to-show', () => { scratchpad.show(); scratchpad.focus(); });
    scratchpad.on('closed', () => { scratchpad = null; });
    return scratchpad.loadFile(path.join(rendererDir, 'scratchpad.html'));
  }

  // ---- State for the Hub -----------------------------------------------------------------------

  function snapshot() {
    const all = shortcuts();
    const defaults = defaultShortcuts(platform, wayland);
    const { shortcuts: _overrides, ...settings } = store.settings;
    const { account } = store.data;
    return {
      version: app.getVersion(), platform, wayland, settings, sharedClipboard: sharesClipboard(wayland, process.env.XDG_CURRENT_DESKTOP),
      command: `${process.env.APPIMAGE ? `"${process.env.APPIMAGE}"` : 'jar-compute'} --dictate`,
      shortcuts: Object.fromEntries(SHORTCUT_IDS.map((id) => [id, { keys: all[id], labels: labels(id), changed: all[id] !== defaults[id] }])),
      account: secret.get() ? { email: account?.email || null, prefix: account?.prefix || '', source: account?.source || 'key' } : null,
      access: secret.get() && account?.source === 'sign-in' &&
        account.email === access.session?.accountEmail ? access.status : 'offline',
      keySaved: secret.persistent,
      permissions: { microphone: micStatus(), ...helper.status, fnConflict: isMac && fnConflict && /Fn/.test(`${all.ptt} ${all.hands}`) },
      dictionary: store.data.dictionary, snippets: store.data.snippets, notes: store.data.notes,
      insights: store.insights(),
      dictation: controller.getState(),
    };
  }

  let pushTimer = null;
  function pushState() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => { toPages('voice:state', snapshot()); onChange(); }, 30);
  }

  function openSettings(section) {
    showHub();
    send(getHub(), 'voice:open', { settings: section });
  }

  /** macOS uses the Fn key for emoji, input sources or its own dictation unless told otherwise. */
  function refreshFnConflict() {
    if (!isMac) return;
    execFile('defaults', ['read', 'com.apple.HIToolbox', 'AppleFnUsageType'], (err, out) => {
      const next = Boolean(err) || String(out).trim() !== '0';
      if (next !== fnConflict) { fnConflict = next; pushState(); }
    });
  }

  function applyDock() {
    if (!isMac || !app.dock) return;
    if (store.settings.showInDock) app.dock.show(); else app.dock.hide();
  }

  async function signIn({ email, password }) {
    const label = { darwin: 'Mac', win32: 'Windows', linux: 'Linux' }[platform];
    access.clear();
    const generation = access.generation;
    const r = await createAccountApiKey({ email, password,
      onAuthenticated: session => {
        if (access.generation === generation) return access.exchange(session.accessToken, session.email);
      }, name: `J.A.R. Compute (${label})`, replaceKeyId: store.data.account?.keyId || null });
    if (access.generation !== generation) return;
    await secret.set(r.key);
    if (access.generation !== generation) return;
    store.setAccount({ email: r.email, keyId: r.keyId, prefix: r.prefix, source: 'sign-in' });
    pushState();
  }

  // ---- IPC -----------------------------------------------------------------------------------------

  const handle = (channel, fn) => ipcMain.handle(channel, async (event, arg) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win !== getHub() && win !== scratchpad) throw new Error('Not allowed');
    return fn(arg ?? {});
  });
  // Errors cross the bridge as data, so the page can show the plain message.
  const attempt = (channel, fn) => handle(channel, async (arg) => {
    try { return { ok: true, value: await fn(arg) }; } catch (err) { return { ok: false, error: err.message }; }
  });

  handle('voice:state', async () => {
    // The system may ask the user for keychain access first. Don't leave the window blank meanwhile.
    await Promise.race([keyLoaded, new Promise((r) => setTimeout(r, 1500))]);
    return snapshot();
  });
  handle('voice:history', (q) => store.queryHistory(q));
  handle('voice:status', () => api.status());
  attempt('voice:settings', (patch) => {
    const before = { ...store.settings };
    store.updateSettings(patch);
    if ('launchAtLogin' in patch && store.settings.launchAtLogin !== before.launchAtLogin) applyAutostart(store.settings.launchAtLogin);
    if ('showInDock' in patch) applyDock();
    if (wayland && 'onboarded' in patch) applyShortcuts();
    if ('retention' in patch) toPages('voice:history-changed');
    updateBar();
    pushState();
  });
  attempt('voice:shortcut', ({ id, keys }) => {
    if (!SHORTCUT_IDS.includes(id)) throw new Error('Unknown shortcut');
    const overrides = { ...store.settings.shortcuts };
    if (keys === null) delete overrides[id];
    else {
      const chord = normalizeChord(keys);
      const error = validateChord(id, chord, shortcuts());
      if (error) throw new Error(error);
      overrides[id] = chord;
    }
    store.updateSettings({ shortcuts: overrides });
    applyShortcuts();
    updateBar();
    pushState();
  });
  handle('voice:capture', ({ on }) => { capturing = Boolean(on); helper.capture(capturing); });
  handle('voice:practice', ({ on }) => { practice = Boolean(on); updateBar(); });
  attempt('voice:sign-in', signIn);
  attempt('voice:verify', async ({ password }) => {
    const { account } = store.data;
    if (!secret.get() || account?.source !== 'sign-in') throw new Error('Sign in first.');
    access.clear();
    const generation = access.generation;
    const session = await signInWithSupabasePassword({ email: account.email, password });
    try {
      if (access.generation !== generation || session.email !== account.email) return;
      await access.exchange(session.accessToken, session.email);
      if (!access.session) throw new Error('Could not verify access. Try again later.');
    } finally {
      await signOutSupabaseSession(session);
    }
  });
  attempt('voice:use-key', async ({ key }) => {
    const clean = String(key || '').trim();
    if (!/^\S{16,200}$/.test(clean)) throw new Error('That doesn’t look like an API key.');
    await api.checkKey(clean);
    access.clear();
    await secret.set(clean);
    store.setAccount({ email: null, keyId: null, prefix: clean.slice(0, 10), source: 'key' });
    pushState();
  });
  handle('voice:sign-out', async () => {
    access.clear();
    await secret.set('');
    // Remember which key to revoke when this device signs in again.
    store.setAccount(store.data.account?.keyId ? { keyId: store.data.account.keyId } : null);
    pushState();
  });
  attempt('voice:save', ({ kind, entry }) => {
    const save = { dictionary: 'saveWord', snippets: 'saveSnippet', notes: 'saveNote' }[kind];
    if (!save) throw new Error('Unknown list');
    const { id, word, from, trigger, text } = entry || {};
    const saved = store[save]({ id, word, from, trigger, text });
    pushState();
    return saved;
  });
  handle('voice:remove', ({ kind, id }) => { store.remove(kind, id); pushState(); });
  attempt('voice:entry', async ({ id, action, text }) => {
    const entry = store.find(id);
    if (!entry) throw new Error('That entry no longer exists.');
    let learned = [];
    if (action === 'copy') await clipboard.writeText(entry.text);
    else if (action === 'copy-raw') await clipboard.writeText(entry.raw || entry.text);
    else if (action === 'delete') store.deleteEntry(id);
    else if (action === 'retry') controller.retry(id);
    else if (action === 'edit') {
      const next = String(text || '').slice(0, 100000);
      if (store.settings.autoLearn) {
        learned = learnCorrections(entry.text, next).map((c) => store.saveWord({ ...c, source: 'learned' }).word);
        if (learned.length) store.countFixes(learned.length);
      }
      store.record({ ...entry, text: next });
    }
    toPages('voice:history-changed');
    pushState();
    return { learned };
  });
  handle('voice:clear-history', () => { store.clearHistory(); toPages('voice:history-changed'); pushState(); });
  attempt('voice:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(getHub(), {
      title: 'Export history', defaultPath: path.join(app.getPath('documents'), 'dictation-history.csv'), filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return null;
    // A leading =, +, - or @ would run as a formula in a spreadsheet.
    const cell = (v) => `"${String(v ?? '').replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"`;
    const rows = store.history.filter((e) => e.status === 'ok')
      .map((e) => [new Date(e.at).toISOString(), e.app?.name, e.language, e.words, e.text].map(cell).join(','));
    fs.writeFileSync(filePath, `\uFEFFtime,app,language,words,text\r\n${rows.join('\r\n')}\r\n`, { mode: 0o600 });
    return path.basename(filePath);
  });
  attempt('voice:permission', async ({ kind, open }) => {
    if (kind === 'microphone' && !open && isMac && micStatus() === 'not-determined') await systemPreferences.askForMediaAccess('microphone');
    else if (kind === 'access' && !open) helper.send('trust');
    else if (kind === 'shortcuts') { shortcutsExplained = true; applyShortcuts(); }
    else if (kind === 'configure') helper.send('configure');
    else if (kind === 'clipboard' && !open) helper.send('clipboard');
    else if (SETTINGS_PAGES[kind] && (isMac || platform === 'win32')) await shell.openExternal(SETTINGS_PAGES[kind]);
    pushState();
  });
  handle('voice:refresh', () => { refreshFnConflict(); pushState(); });
  handle('voice:dictate', ({ action }) => {
    if (action === 'toggle') controller.toggleHands();
    else if (action === 'paste-last') controller.pasteLast();
    else if (action === 'scratchpad') openScratchpad();
  });

  // Only this app's own pages may use the microphone, and nothing may use the camera.
  const isOurs = (wc) => Boolean(wc) && [bar, getHub(), scratchpad].some((w) => w && !w.isDestroyed() && w.webContents === wc);
  session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
    done(isOurs(wc) && permission === 'media' && !(details.mediaTypes || []).includes('video'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) =>
    (!wc || isOurs(wc)) && permission === 'media' && details?.mediaType !== 'video');

  const followTimer = setInterval(() => { if (bar?.isVisible()) placeBar(); }, 1000);
  const pruneTimer = setInterval(() => { store.prune(); toPages('voice:history-changed'); }, 60 * 60 * 1000);
  screen.on('display-metrics-changed', placeBar);

  return {
    pushState, canOpenModule: () => snapshot().access === 'approved',
    store, controller, openSettings, openScratchpad,
    start() {
      createBar();
      applyShortcuts();
      helper.start();
      refreshFnConflict();
      applyDock();
    },
    async destroy() {
      quitting = true;
      clearInterval(followTimer);
      clearInterval(pruneTimer);
      await muter.restore(); // on Windows this still needs the helper
      helper.stop();
    },
  };
}
