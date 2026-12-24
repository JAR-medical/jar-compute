/** Settings window on computers, plus the controls that the setup shares with it. */
import { Meter, Recorder } from './audio.js';
import { accountSettings, chooseLanguages, group, languageSummary, modelSetting, privacySettings, save, setting, switchFor, textSettings, versionName } from './settings-parts.js';
import { $, attempt, h, icon, iconButton, keycaps, openDialog, voice } from './ui.js';

let state = null;
let section = 'general';
let drawn = '';

/** macOS opens emoji or switches the keyboard with fn unless told otherwise. */
export const fnNotice = (from) => from.permissions.fnConflict && h('div', { class: 'notice' }, icon('alert', 20),
  h('div', {}, h('strong', {}, 'The fn key also has a macOS function'), h('span', { class: 'soft' }, 'Set “Press 🌐 key to” to “Do Nothing”.')),
  h('button', { type: 'button', class: 'btn', onclick: () => voice.permission({ kind: 'keyboard', open: true }) }, 'Open settings'));
/** Wayland desktops manage the shortcuts of apps themselves. Some offer none, then the user's own shortcut runs a command. */
export function desktopShortcuts(from) {
  if (!from.wayland) return null;
  const { running, keys, configure } = from.permissions;
  const none = running && !keys;
  return h('div', { class: 'notice' }, icon(none ? 'alert' : 'settings', 20),
    h('div', {}, h('strong', {}, none ? 'Your desktop has no shortcuts for apps' : 'Your desktop manages these shortcuts'),
      h('span', { class: 'soft' }, none ? ['Create your own in its keyboard settings, with this command: ', h('code', {}, from.command)]
        : `${configure ? 'Change them in its settings.' : 'To change them, look for JAR Auris in its keyboard or app settings.'} Leave out Alt, because some apps open their menu with it.`)),
    !none && configure && h('button', { type: 'button', class: 'btn', onclick: () => voice.permission({ kind: 'configure' }) }, 'Open settings'));
}

// ---- Shortcuts -------------------------------------------------------------------------

const DOM_KEYS = {
  ControlLeft: 'LCtrl', ControlRight: 'RCtrl', AltLeft: 'LAlt', AltRight: 'RAlt', ShiftLeft: 'LShift', ShiftRight: 'RShift', MetaLeft: 'LMeta', MetaRight: 'RMeta',
  Space: 'Space', Escape: 'Escape', Tab: 'Tab', Enter: 'Enter', Backspace: 'Backspace', Delete: 'Delete',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
};
const domKey = (code) => DOM_KEYS[code] || /^Key([A-Z])$/.exec(code)?.[1] || /^Digit(\d)$/.exec(code)?.[1] || /^(F\d{1,2})$/.exec(code)?.[1] || 'Other';
const label = (keys) => keys.split('+').filter(Boolean).map((k) => k.replace(/^[LR](?=Ctrl|Alt|Shift|Meta)/, ''));

/** Waits for the user to press the keys they want. Uses the native helper, which also sees fn. */
export function changeShortcut(from, id, title, done = () => {}) {
  const native = from.permissions.running && from.permissions.keys;
  const box = h('div', { class: 'capture' }, 'Press the keys together, then let go.');
  const error = h('p', { class: 'error', role: 'alert' });
  const held = new Set();
  let most = [];
  const show = (keys) => box.replaceChildren(keys.length ? keycaps(keys) : 'Press the keys together, then let go.');
  let close = () => {};
  const apply = async (keys) => {
    const ok = await attempt('shortcut', { id, keys }, { onError: (m) => { error.textContent = m; } });
    if (ok) { close(); done(); }
  };
  const offCapture = voice.on('capture', ({ keys, done: finished }) => {
    show(label(keys));
    if (finished) void apply(keys);
  });
  const onDown = (e) => {
    if (e.repeat) return;
    e.preventDefault();
    e.stopPropagation();
    held.add(domKey(e.code));
    if (held.size >= most.length) most = [...held];
    show(label(most.join('+')));
  };
  const onUp = (e) => {
    held.delete(domKey(e.code));
    if (held.size || !most.length) return;
    const keys = most.join('+');
    most = [];
    void apply(keys);
  };
  if (!native) {
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
  }
  void voice.capture({ on: true });
  openDialog((c) => {
    close = c;
    return h('div', { class: 'dialog-body' }, h('h2', {}, title), box, error,
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'button', class: 'btn btn-text', onclick: () => apply(null) }, 'Use the default'),
        h('button', { type: 'button', class: 'btn', onclick: c }, 'Cancel')));
  }, {
    onclose: () => {
      offCapture();
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
      void voice.capture({ on: false });
    },
  });
}

// ---- Microphone -----------------------------------------------------------------------------

/** Microphone menu with a live level, so the user sees at once whether the right one is chosen. */
export function microphonePicker(from, { onLevel = () => {}, onError = () => {} } = {}) {
  const bars = h('div', { class: 'mic-meter', 'aria-hidden': 'true' }, Array.from({ length: 14 }, () => h('i')));
  const select = h('select', { class: 'select', 'aria-label': 'Microphone' });
  const meter = new Meter(bars.children, { min: 3, max: 24 });
  const recorder = new Recorder({ keep: false, onLevel: (l) => { meter.push(l); onLevel(l); } });
  let microphone = from.settings.microphone;
  let closed = false;

  async function listen() {
    recorder.close();
    try {
      await recorder.start(microphone);
      if (closed) recorder.close();
      onError('');
    } catch (err) { onError(err.message); }
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
    select.replaceChildren(h('option', { value: '' }, 'System default'), ...inputs.map((d) => h('option', { value: d.deviceId }, d.label || 'Microphone')));
    const match = inputs.find((d) => d.deviceId === microphone?.id) || inputs.find((d) => d.label === microphone?.label);
    select.value = match?.deviceId || '';
  }
  select.addEventListener('change', async () => {
    microphone = select.value ? { id: select.value, label: select.selectedOptions[0].textContent } : null;
    await save({ microphone });
    void listen();
  });
  meter.start();
  void listen();
  return { bars, select, close() { closed = true; meter.stop(); recorder.close(); } };
}

// ---- Sections --------------------------------------------------------------------------------------

const SECTIONS = {
  general: ['General', 'settings', () => {
    const shortcut = (id, title, text) => setting(title, text, keycaps(state.shortcuts[id].labels),
      !state.wayland && h('button', { type: 'button', class: 'btn', onclick: () => changeShortcut(state, id, title) }, 'Change'));
    return [
      fnNotice(state),
      desktopShortcuts(state),
      !(state.wayland && !state.permissions.keys) && group(
        shortcut('ptt', 'Hold to dictate', 'Release to insert. Tap twice for hands-free.'),
        shortcut('hands', 'Hands-free', 'Press once to start and once to stop.'),
        !state.wayland && shortcut('cancel', 'Cancel dictation', 'Only active while you are dictating.'),
        shortcut('paste', 'Paste last dictation', ''),
        shortcut('scratchpad', 'Open Scratchpad', 'A small window for quick notes.')),
      group(
        setting('Microphone', state.settings.microphone?.label || 'System default', h('button', { type: 'button', class: 'btn', onclick: chooseMicrophone }, 'Change')),
        modelSetting(state),
        setting('Languages', languageSummary(state.settings.languages), h('button', { type: 'button', class: 'btn', onclick: () => chooseLanguages(state) }, 'Change'))),
    ];
  }],
  system: ['System', 'system', () => [
    h('h4', {}, 'Updates'),
    updateRow(),
    h('h4', {}, 'App'),
    group(
      setting('Appearance', state.settings.theme === 'system' ? 'Switches between light and dark together with your system.' : '', h('select', { class: 'select', 'aria-label': 'Appearance', value: state.settings.theme, onchange: (e) => save({ theme: e.target.value }) },
        [['system', 'Like the system'], ['light', 'Light'], ['dark', 'Dark']].map(([value, label]) => h('option', { value }, label)))),
      switchFor(state, 'launchAtLogin', 'Open at login', 'Starts quietly in the menu bar or system tray.'),
      switchFor(state, 'showBar', 'Always show the dictation bar', 'Otherwise it only appears while you dictate.'),
      state.platform === 'darwin' && switchFor(state, 'showInDock', 'Show in Dock'),
      switchFor(state, 'sounds', 'Dictation sounds', 'A short tone at the start and end.'),
      switchFor(state, 'muteWhileDictating', 'Mute other sound while dictating', 'Keeps music and videos out of the recording.')),
    ...textSettings(state),
    h('h4', {}, 'Remove'),
    group(setting('Uninstall JAR Auris', 'Deletes the app, its settings and your history from this computer.',
      h('button', { type: 'button', class: 'btn btn-text danger', onclick: () => window.jarCompute.uninstallApp() }, 'Uninstall…'))),
  ]],
  account: ['Account', 'account', () => accountSettings(state, () => { $('settings').close(); window.location.hash = 'dashboard'; })],
  compute: ['JAR Compute', 'compute', accessSettings],
  privacy: ['Data and privacy', 'lock', () => privacySettings(state)],
};

function updateRow() {
  const { status, enabled } = state.update;
  const ready = status.startsWith('Update ready');
  const busy = status.startsWith('Checking') || status.startsWith('Downloading');
  const label = ready ? (status.includes('Finder') ? 'Show installer' : 'Restart now') : 'Check for updates';
  const detail = h('span', { role: 'status' }, status);
  const button = h('button', { type: 'button', class: 'btn btn-dark', disabled: !enabled || busy,
    onclick: async () => {
      button.disabled = true;
      try {
        if (!await window.jarCompute.update(ready)) detail.textContent = 'Update unavailable. Try again.';
      } catch { detail.textContent = 'Update failed. Try again.'; }
      finally { button.disabled = false; }
    } }, label);
  return group(setting(versionName(state), detail, button));
}

/** Compute is only for accounts that an administrator approved. */
function accessSettings() {
  const note = text => h('p', { class: 'soft' }, text);
  if (state.account?.source !== 'sign-in') return [
    note('Sign in with your jar-medical.tech account to use JAR Compute. An administrator must approve the account once.'),
    h('button', { type: 'button', class: 'btn btn-dark', onclick: () => { section = 'account'; draw(true); } }, state.account ? 'Open account settings' : 'Sign in'),
  ];
  if (state.access === 'pending') return [group(setting('Awaiting approval',
    'An administrator must approve ' + state.account.email + '. Access is checked automatically.'))];
  if (state.access === 'approved') {
    const pane = h('div', { 'aria-live': 'polite' }, note('Loading…'));
    async function load() {
      pane.replaceChildren(note('Loading…'));
      const controls = await window.jarCompute.controls().catch(() => null);
      if (!pane.isConnected || state.access !== 'approved') return;
      if (!controls) {
        pane.replaceChildren(group(setting('Could not load settings', 'Check your connection.',
          h('button', { type: 'button', class: 'btn', onclick: load }, 'Retry'))));
        return;
      }
      // Only display signed text. The dashboard runs separately without a preload bridge.
      const error = h('p', { class: 'error', role: 'alert' });
      const button = h('button', { type: 'button', class: 'btn btn-dark', onclick: async () => {
        button.disabled = true;
        error.textContent = '';
        try {
          if (!await window.jarCompute.activate()) error.textContent = 'Check your connection and account access.';
        } finally { button.disabled = false; }
      } }, state.computeActive ? controls.open : controls.activate);
      pane.replaceChildren(group(setting(controls.title, controls.description, button)),
        ...(state.computeActive ? [] : [group(
          setting('What a job may do', 'A job can be a script. It runs with the rights of your user account and can therefore reach your files. Only activate Compute if you agree to that. You can pause and stop it at any time.'),
          setting('What your computer does', 'It also transcribes recordings of other people if it is fast enough. The first start downloads a speech model of several hundred megabytes.'),
        )]), error);
    }
    void load();
    return [pane];
  }
  if (state.account.provider) {
    const name = state.account.provider === 'google' ? 'Google' : 'GitHub';
    const error = h('p', { class: 'error', role: 'alert' });
    const status = h('small', {}, `${state.account.email} (${name})`);
    const cancel = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => voice.cancelLogin?.() }, 'Cancel');
    const request = h('button', { type: 'button', class: 'btn btn-dark', onclick: async () => {
      request.disabled = true;
      cancel.hidden = false;
      error.textContent = '';
      status.textContent = `Finish signing in with ${name} in your browser.`;
      try {
        await attempt('verify', {}, { onError: (m) => { error.textContent = m; } });
      } finally {
        request.disabled = false;
        cancel.hidden = true;
        status.textContent = `${state.account.email} (${name})`;
      }
    } }, 'Request access');
    const row = h('div', { class: 'setting' },
      h('div', {}, h('strong', {}, 'Verify your account'), status),
      h('div', { class: 'end' }, cancel, request));
    return [group(row), error];
  }
  const password = h('input', { type: 'password', class: 'input', placeholder: 'Password', 'aria-label': 'Password', autocomplete: 'current-password', required: true });
  const verify = h('button', { type: 'submit', class: 'btn btn-dark' }, 'Request access');
  const form = h('form', { class: 'row', onsubmit: async (event) => {
    event.preventDefault();
    verify.disabled = true;
    const { value } = password;
    password.value = '';
    try { await attempt('verify', { password: value }); } finally { verify.disabled = false; }
  } }, password, verify);
  return [note('Verify your JAR account to check approval.'), form];
}

function chooseMicrophone() {
  const error = h('p', { class: 'error', role: 'alert' });
  const picker = microphonePicker(state, { onError: (m) => { error.textContent = m; } });
  openDialog((close) => h('div', { class: 'dialog-body' }, h('h2', {}, 'Microphone'),
    h('p', { class: 'soft' }, 'Say something. The bars should move.'),
    h('div', { class: 'field' }, picker.select, picker.bars), error,
    h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-dark', onclick: close }, 'Done'))), { onclose: () => picker.close() });
}

function draw(force = false) {
  const dialog = $('settings');
  if (!dialog) return;
  // Don't rebuild while nothing visible changed, so an open menu or a half-typed password survives.
  const key = JSON.stringify([section, section === 'system' && state.update, state.settings, state.shortcuts, state.account, state.access, state.computeActive, state.permissions.fnConflict, state.permissions.keys, state.permissions.configure]);
  if (key === drawn && !force) return;
  drawn = key;
  const [title, , build] = SECTIONS[section];
  const nav = dialog.querySelector('.settings-nav');
  for (const b of nav.querySelectorAll('button')) b.toggleAttribute('aria-current', b.dataset.id === section);
  for (const b of nav.querySelectorAll('[aria-current]')) b.setAttribute('aria-current', 'page');
  const pane = dialog.querySelector('.settings-pane');
  const top = force ? 0 : pane.scrollTop;
  pane.replaceChildren(h('header', {}, h('h2', {}, title), iconButton('close', 'Close', () => dialog.close())), ...build().filter(Boolean));
  pane.scrollTop = top;
}

const settingsTab = (id) => h('button', { type: 'button', class: 'nav-item', 'data-id': id, onclick: () => { section = id; draw(true); } }, icon(SECTIONS[id][1]), SECTIONS[id][0]);

export function openSettings(from, name = 'general') {
  state = from;
  section = SECTIONS[name] ? name : 'general';
  if (!$('settings')) {
    const dialog = openDialog(() => h('div', { class: 'settings-grid' },
      h('div', { class: 'settings-nav' }, h('h3', {}, 'Settings'), settingsTab('general'), settingsTab('system'), h('h3', {}, 'Account'), settingsTab('account'), settingsTab('compute'), settingsTab('privacy'),
        h('footer', {}, versionName(state))),
      h('div', { class: 'settings-pane' })), { className: 'settings' });
    dialog.id = 'settings';
  }
  draw(true);
}

export function updateSettings(next) {
  state = next;
  draw();
}
