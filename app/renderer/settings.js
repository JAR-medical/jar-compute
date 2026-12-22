/** Settings window plus the controls that onboarding shares with it. */
import { Meter, Recorder } from './audio.js';
import { $, attempt, confirmDialog, h, icon, iconButton, keycaps, openDialog, toast, toggle, voice } from './ui.js';

let state = null;
let section = 'general';
let drawn = '';

const setting = (title, text, ...end) => h('div', { class: 'setting' }, h('div', {}, h('strong', {}, title), text && h('small', {}, text)), h('div', { class: 'end' }, end));
const group = (...rows) => h('div', { class: 'group' }, rows);
const save = (patch) => attempt('settings', patch);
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
        : `${configure ? 'Change them in its settings.' : 'To change them, look for J.A.R. Compute in its keyboard or app settings.'} Leave out Alt, because some apps open their menu with it.`)),
    !none && configure && h('button', { type: 'button', class: 'btn', onclick: () => voice.permission({ kind: 'configure' }) }, 'Open settings'));
}
const switchFor = (key, title, text) => setting(title, text, toggle(title, state.settings[key], (on) => save({ [key]: on })));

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

// ---- Languages ---------------------------------------------------------------------------------

const CODES = ('en de fr es it pt nl pl tr uk ru ar hr sr bs sl sk cs hu ro bg el sv da no fi et lv lt is ga cy ca gl eu ' +
  'he fa ur hi bn mr ne ta te kn ml pa gu th vi id ms tl zh ja ko hy ka az kk uz mn sw af mk be sq so am').split(' ');
const names = new Intl.DisplayNames(['en'], { type: 'language' });
export const languageName = (code) => names.of(code) || code;

export function chooseLanguages(from, done = () => {}) {
  const chosen = new Set(from.settings.languages);
  const list = h('div', { class: 'langs' });
  let q = '';
  const draw = () => list.replaceChildren(...CODES.filter((c) => languageName(c).toLowerCase().includes(q)).map((c) => h('button', {
    type: 'button', 'aria-pressed': String(chosen.has(c)), onclick: () => { if (!chosen.delete(c)) chosen.add(c); draw(); },
  }, languageName(c), chosen.has(c) && icon('check', 16))));
  draw();
  openDialog((close) => h('div', { class: 'dialog-body', }, h('h2', {}, 'Languages you speak'),
    h('p', { class: 'soft' }, 'Choose only the ones you dictate in. With none selected, the language is detected each time.'),
    h('input', { type: 'search', class: 'input', placeholder: 'Search', 'aria-label': 'Search languages', oninput: (e) => { q = e.target.value.toLowerCase(); draw(); } }),
    list,
    h('div', { class: 'dialog-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => { chosen.clear(); draw(); } }, 'Clear'),
      h('button', { type: 'button', class: 'btn btn-dark', onclick: async () => { await save({ languages: [...chosen] }); close(); done(); } }, 'Save'))));
}
export const languageSummary = (codes) => (codes.length ? codes.map(languageName).join(', ') : 'Detected automatically');

// ---- Sign-in --------------------------------------------------------------------------------------

export function signInForm(done = () => {}) {
  const error = h('p', { class: 'error', role: 'alert' });
  let byKey = false;
  const root = h('div');
  const submit = (action, values) => async (e) => {
    e.preventDefault();
    const button = e.currentTarget.querySelector('[type=submit]');
    const data = values(new FormData(e.currentTarget));
    button.disabled = true;
    error.textContent = '';
    const ok = await attempt(action, data, { onError: (m) => { error.textContent = m; } });
    button.disabled = false;
    if (ok) done();
  };
  const portal = (hash, text) => h('button', { type: 'button', class: 'btn btn-text', onclick: () => window.jarCompute.openPortal(hash) }, text);
  function draw() {
    const swap = h('button', { type: 'button', class: 'btn btn-text', onclick: () => { byKey = !byKey; error.textContent = ''; draw(); } }, byKey ? 'Sign in with email' : 'Use an API key');
    const links = (...items) => h('div', { class: 'links' }, items);
    root.replaceChildren(byKey
      ? h('form', { onsubmit: submit('useKey', (f) => ({ key: f.get('key') })) },
        h('label', { class: 'field' }, h('span', {}, 'API key'), h('input', { class: 'input', name: 'key', type: 'password', autocomplete: 'off', required: true, placeholder: 'jar_sk_…' }),
          h('small', {}, 'Create one on jar-medical.tech, for example if you sign in there with Google.')),
        error, h('button', { type: 'submit', class: 'btn btn-dark' }, 'Use this key'), links(swap, portal('signin', 'Open jar-medical.tech')))
      : h('form', { onsubmit: submit('signIn', (f) => ({ email: f.get('email'), password: f.get('password') })) },
        h('label', { class: 'field' }, h('span', {}, 'Email'), h('input', { class: 'input', name: 'email', type: 'email', autocomplete: 'email', required: true })),
        h('label', { class: 'field' }, h('span', {}, 'Password'), h('input', { class: 'input', name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
        error, h('button', { type: 'submit', class: 'btn btn-dark' }, 'Sign in'), links(portal('register', 'Create account'), portal('forgot', 'Forgot password?'), swap)));
  }
  draw();
  return root;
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
        shortcut('scratchpad', 'Open Scratchpad', '')),
      group(
        setting('Microphone', state.settings.microphone?.label || 'System default', h('button', { type: 'button', class: 'btn', onclick: chooseMicrophone }, 'Change')),
        setting('Languages', languageSummary(state.settings.languages), h('button', { type: 'button', class: 'btn', onclick: () => chooseLanguages(state) }, 'Change'))),
    ];
  }],
  system: ['System', 'system', () => [
    h('h4', {}, 'App'),
    group(
      switchFor('launchAtLogin', 'Open at login', 'Starts quietly in the menu bar or system tray.'),
      switchFor('showBar', 'Always show the dictation bar', 'Otherwise it only appears while you dictate.'),
      state.platform === 'darwin' && switchFor('showInDock', 'Show in Dock'),
      switchFor('sounds', 'Dictation sounds', 'A short tone at the start and end.'),
      switchFor('muteWhileDictating', 'Mute other sound while dictating', 'Keeps music and videos out of the recording.')),
    h('h4', {}, 'Text'),
    group(
      switchFor('removeFillers', 'Remove filler words', 'Such as um, uh, äh and ähm.'),
      switchFor('layoutCommands', 'Spoken line breaks', 'Say “new line” or “new paragraph”.'),
      switchFor('pressEnterCommand', 'Spoken Enter key', 'End with “press enter” to send a message.'),
      switchFor('trailingSpace', 'Add a space at the end', 'So the next dictation doesn’t stick to the last word.'),
      switchFor('autoLearn', 'Learn from corrections', 'Names you correct on Home are added to your dictionary.'),
      state.sharedClipboard && switchFor('restoreClipboard', 'Keep my clipboard', 'Puts back what you had copied after inserting text.')),
    h('h4', {}, 'Remove'),
    group(setting('Uninstall J.A.R. Compute', 'Deletes the app, its settings and your history from this computer.',
      h('button', { type: 'button', class: 'btn btn-text danger', onclick: () => window.jarCompute.uninstallApp() }, 'Uninstall…'))),
  ]],
  account: ['Account', 'account', () => {
    const { account } = state;
    if (!account) return [h('p', { class: 'soft' }, 'Sign in with your jar-medical.tech account. The app creates its own API key and doesn’t keep your password.'), signInForm(() => toast('Signed in'))];
    const password = h('input', { type: 'password', class: 'input', placeholder: 'Password', autocomplete: 'current-password', required: true });
    const verify = h('button', { type: 'submit', class: 'btn' }, 'Verify account');
    const form = h('form', { class: 'row', onsubmit: async event => {
      event.preventDefault();
      verify.disabled = true;
      const value = password.value;
      password.value = '';
      try { await attempt('verify', { password: value }); } finally { verify.disabled = false; }
    } }, password, verify);
    const status = h('small', {}, 'Checking the connection…');
    void voice.status().then((s) => { status.textContent = s.online ? `Service reachable (${s.pingMs} ms)` : 'Service not reachable right now'; });
    return [
      group(
        setting(account.email || 'Connected with an API key', `Key ${account.prefix}…, ${state.keySaved ? 'stored in your system’s keychain' : 'kept until you quit, because this system has no keychain'}`,
          h('button', { type: 'button', class: 'btn', onclick: () => voice.signOut() }, 'Sign out')),
        h('div', { class: 'setting' }, h('div', {}, h('strong', {}, 'Transcription service'), status))),
      account.source === 'sign-in' && state.access === 'offline' &&
        h('div', {}, h('p', { class: 'soft' }, 'Verify your account to check for additional access on this device.'), form),
      state.access === 'pending' && h('p', { class: 'muted small' }, 'Additional features require administrator approval.'),
      h('p', { class: 'muted small footnote' }, 'You can see and revoke your keys on jar-medical.tech.'),
    ];
  }],
  privacy: ['Data and privacy', 'lock', () => {
    const keep = h('select', { class: 'select', 'aria-label': 'Keep history', onchange: (e) => changeRetention(e.target), value: state.settings.retention },
      h('option', { value: 'forever' }, 'Until I delete it'), h('option', { value: '24h' }, 'For 24 hours'), h('option', { value: 'never' }, 'Don’t keep it'));
    return [
      h('h4', {}, 'On this computer'),
      group(
        setting('Keep dictation history', 'Text only. Recordings are kept only until a failed dictation has worked.', keep),
        setting('Export history', 'Saves your dictations as a CSV file.', h('button', { type: 'button', class: 'btn', onclick: async () => {
          const name = await attempt('export');
          if (typeof name === 'string') toast(`Saved ${name}`);
        } }, 'Export…')),
        setting('Delete history', 'Your statistics stay.', h('button', { type: 'button', class: 'btn btn-text danger', onclick: async () => {
          if (await confirmDialog({ title: 'Delete all dictations?', text: 'This removes the whole history from this computer. It can’t be undone.', confirm: 'Delete all', danger: true })) { await voice.clearHistory(); toast('History deleted'); }
        } }, 'Delete…'))),
      h('h4', {}, 'What is sent'),
      h('p', { class: 'soft' }, 'Each recording and your dictionary words go over an encrypted connection to the J.A.R. Medical transcription service. The service can store the audio and the text, and the J.A.R. team decides how long. The name of the app you dictate into stays on this computer.'),
      h('p', { class: 'soft footnote' }, 'Don’t dictate confidential information such as patient data.'),
    ];
  }],
};

async function changeRetention(select) {
  const value = select.value;
  if (value !== 'forever' && !await confirmDialog({
    title: value === 'never' ? 'Turn history off?' : 'Keep only 24 hours?',
    text: value === 'never' ? 'Your existing history is deleted now, and new dictations are not kept.' : 'Older dictations are deleted now.', confirm: 'Change and delete', danger: true,
  })) { select.value = state.settings.retention; return; }
  await save({ retention: value });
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
  const key = JSON.stringify([section, state.settings, state.shortcuts, state.account, state.access, state.permissions.fnConflict, state.permissions.keys, state.permissions.configure]);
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

export function openSettings(from, name = 'general') {
  state = from;
  section = SECTIONS[name] ? name : 'general';
  if (!$('settings')) {
    const item = (id) => h('button', { type: 'button', class: 'nav-item', 'data-id': id, onclick: () => { section = id; draw(true); } }, icon(SECTIONS[id][1]), SECTIONS[id][0]);
    const dialog = openDialog(() => h('div', { class: 'settings-grid' },
      h('div', { class: 'settings-nav' }, h('h3', {}, 'Settings'), item('general'), item('system'), h('h3', {}, 'Account'), item('account'), item('privacy'),
        h('footer', {}, `Version ${state.version}`)),
      h('div', { class: 'settings-pane' })), { className: 'settings' });
    dialog.id = 'settings';
  }
  draw(true);
}

export function updateSettings(next) {
  state = next;
  draw();
}
