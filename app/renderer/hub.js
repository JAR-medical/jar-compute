/** Main window on computers: sidebar, shortcuts, permissions and help around the shared pages. */
import { accepted } from '../voice/conditions.mjs';
import { startOnboarding } from './onboarding.js';
import { dashboard, dictionary, home, insights, notes, pageHead, setUpPages, snippets, style, updatePages } from './pages.js';
import { desktopShortcuts, openSettings, updateSettings } from './settings.js';
import { $, h, icon, keycaps, toast, voice } from './ui.js';

let state = null;

const shortcutLabels = (id) => state.shortcuts[id].labels;

// ---- Home, the parts that are about this computer ----------------------------------

function banner() {
  const hold = state.shortcuts.ptt.keys;
  const none = !shortcutLabels('hands').length; // a Wayland desktop without shortcuts for apps
  return [
    h('h2', { class: 'serif' }, none ? 'Dictate' : [hold ? 'Hold ' : 'Press ', keycaps(shortcutLabels(hold ? 'ptt' : 'hands')), ' to dictate'], ' in any app'),
    h('p', {}, none ? 'Click the small bar at the bottom of the screen, speak, then click it again. Settings shows how to set up a shortcut.' : hold
      ? ['Speak, then let go. Your words appear where the cursor is. For longer texts, press ', keycaps(shortcutLabels('hands')), ' or tap twice to go hands-free.']
      : 'Speak, then press it again. Your words appear where the cursor is.'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn-dark', onclick: () => voice.dictate({ action: 'scratchpad' }) }, 'Try it in the Scratchpad'),
      h('button', { type: 'button', class: 'btn', onclick: () => openSettings(state, 'general') }, none ? 'Set up a shortcut' : 'Change shortcut')),
  ];
}

/** Things that stop dictation from working, with a button that fixes them. */
function problems() {
  const p = state.permissions;
  const mac = state.platform === 'darwin';
  const list = [];
  const add = (title, text, label, onclick) => list.push(h('div', { class: 'notice' }, icon('alert', 20),
    h('div', {}, h('strong', {}, title), h('span', { class: 'soft' }, text)), h('button', { type: 'button', class: 'btn', onclick }, label)));
  if (!state.account) add('Sign in to start dictating', 'Speech is transcribed with your J.A.R. Medical account.', 'Sign in', () => openSettings(state, 'account'));
  if (p.microphone === 'denied' || p.microphone === 'restricted') add('Microphone access is off', 'Allow it in your system settings, then restart the app.', 'Open settings', () => voice.permission({ kind: 'microphone', open: true }));
  if (mac && !p.access) add('Text is copied, not inserted', 'Your shortcuts work. To have the text typed for you, press Allow and switch JAR Auris on. If it isn’t in the list, quit System Settings and press Allow again.', 'Allow', () => voice.permission({ kind: 'access' }));
  if (state.wayland && p.keys && p.bound === false) add('The shortcuts are not set up', 'Your desktop asks you to confirm them.', 'Set up', () => voice.permission({ kind: 'shortcuts' }));
  if (state.wayland && p.paste && !p.access) add('Inserting text is not allowed yet', 'Until then, dictated text is only copied.', 'Allow', () => voice.permission({ kind: 'access' }));
  if (p.missing) add('The shortcut helper is missing', 'Install the app again to use shortcuts.', 'Help', () => go('help'));
  return list;
}

// ---- Help ------------------------------------------------------------------------------------

const help = {
  build(root) { this.root = root; root.classList.add('help'); },
  update() {
    const mac = state.platform === 'darwin';
    const line = (id, text) => shortcutLabels(id).length > 0 && h('div', { class: 'line' }, h('div', {}, text), keycaps(shortcutLabels(id)));
    const faq = (q, a) => h('details', {}, h('summary', {}, q), h('p', {}, a));
    const say = (words, result) => h('div', { class: 'line' }, h('div', {}, words), h('span', { class: 'muted' }, result));
    const key = (text, ...keys) => h('div', { class: 'line' }, h('div', {}, text), keycaps(keys));
    const [cmd, shift] = mac ? ['⌘', '⇧'] : ['Ctrl', 'Shift'];
    const lines = [line('ptt', 'Hold to dictate, tap twice for hands-free'), line('hands', 'Start or stop hands-free'), line('cancel', 'Cancel while dictating'),
      line('paste', 'Paste the last dictation again'), line('scratchpad', 'Open the Scratchpad')].filter(Boolean);
    this.root.replaceChildren(...[pageHead('Help', h('button', { type: 'button', class: 'btn', onclick: () => startOnboarding(state) }, 'Run setup again')),
      h('h2', {}, 'Shortcuts'),
      lines.length ? h('div', { class: 'card' }, lines) : desktopShortcuts(state),
      h('h2', {}, 'Say it'),
      h('div', { class: 'card' },
        say('“new line” or “neue Zeile”', 'Starts a new line'),
        say('“new paragraph” or “neuer Absatz”', 'Leaves a blank line'),
        say('“bullet point” or “Stichpunkt”, before each item', 'Makes a list'),
        say('“checkbox” or “Kontrollkästchen”, before each item', 'Makes a checklist'),
        say('“press enter” or “Enter drücken”, at the end', state.settings.pressEnterCommand ? 'Sends the message' : 'Off, turn it on in Settings, System')),
      h('h2', {}, 'In this window'),
      h('div', { class: 'card' }, key('New note', cmd, 'N'), key('Search on this page', cmd, 'F'), key('Go to a page', cmd, '1 – 7'), key('Checklist in a note', cmd, shift, 'L'), key('Bulleted list in a note', cmd, shift, '7'), key('Settings', cmd, ',')),
      h('h2', {}, 'If something doesn’t work'),
      faq('The text is copied but not pasted', mac ? 'Allow JAR Auris under System Settings, Privacy & Security, Accessibility. If it looks switched on there but nothing happens, press Allow on Home, then switch it on again.'
        : state.wayland ? 'Allow the app to insert text on Home. If your desktop doesn’t offer that, install “wl-clipboard” and “wtype”. Until then the text is on your clipboard.'
          : 'Apps that run as administrator don’t accept text from normal apps. The text is on your clipboard, so you can paste it.'),
      mac && faq('The fn key opens emoji or switches the keyboard', 'Open System Settings, Keyboard, and set “Press 🌐 key to” to “Do Nothing”. Or choose another shortcut in Settings, General.'),
      state.wayland && faq('The shortcut does nothing', ['Desktops decide about shortcuts on Wayland. You can always create your own in the keyboard settings with this command, which starts and stops a dictation: ', h('code', {}, state.command)]),
      faq('Words are recognised wrongly', 'Add them to the Dictionary, and choose your languages in Settings, General. A single language is recognised more reliably than automatic detection.'),
      faq('Which speech model should I choose?', 'The general model uses your included minutes first and detects your language. If the service offers other models, Settings, General lists them with their languages and prices. A dictation is never sent to another model than the one you chose.'),
      faq('A dictation failed', 'The recording stays on this computer. Open Home and press Retry.'),
      faq('Can I turn a recording into text?', 'Yes. Open Notes and drop the file there, or choose “Transcribe a recording” in the menu next to “New note”. Long recordings are sent in parts.'),
      faq('How do I move to another computer?', 'Settings, Data and privacy, Backup. The file contains your notes, dictionary, snippets and history. Restore it on the other computer, then sign in there.'),
      faq('Where does my voice go?', 'Recordings are sent encrypted to the J.A.R. Medical transcription service. J.A.R. Medical stores recordings from the general model with their texts to improve it, as the conditions say. Nothing sent to JAR hypo or JAR hyper is stored. No language model rewrites your words. Don’t dictate confidential information such as patient data.')].filter(Boolean));
  },
};

// ---- Navigation ----------------------------------------------------------------------------------

const PAGES = {
  home: ['Home', home], notes: ['Notes', notes], insights: ['Insights', insights], dictionary: ['Dictionary', dictionary], snippets: ['Snippets', snippets],
  style: ['Style', style], dashboard: ['Dashboard', dashboard], help: ['Help', help],
};
const MAIN = Object.keys(PAGES).slice(0, 7); // in the order of ⌘1 to ⌘7
let current = null;

function go(name) {
  const page = Object.hasOwn(PAGES, name) ? name : 'home';
  if (window.location.hash !== `#${page}`) window.history.replaceState(null, '', `#${page}`);
  const changed = page !== current;
  current = page;
  for (const id of Object.keys(PAGES)) {
    $(`page-${id}`).hidden = id !== page;
    $(`nav-${id}`).toggleAttribute('aria-current', id === page);
    if (id === page) $(`nav-${id}`).setAttribute('aria-current', 'page');
  }
  const [, view] = PAGES[page];
  if (!view.built) { view.built = true; view.build($(`page-${page}`)); }
  view.update();
  if (changed) $('sheet').scrollTop = 0;
}

function buildNav() {
  const item = (id) => h('button', { type: 'button', class: 'nav-item', id: `nav-${id}`, onclick: () => go(id) }, icon(id), PAGES[id][0]);
  $('nav').append(...MAIN.map(item));
  $('navFoot').append(h('button', { type: 'button', class: 'nav-item', id: 'nav-settings', onclick: () => openSettings(state) }, icon('settings'), 'Settings'), item('help'));
  syncAccess();
}

function syncAccess() {
  const button = $('nav-compute');
  if (!state.computeActive || state.access !== 'approved' || state.account?.source !== 'sign-in') return button?.remove();
  if (button) return;
  const open = h('button', { type: 'button', class: 'nav-item', id: 'nav-compute', onclick: async () => {
    open.disabled = true;
    try {
      if (!await window.jarCompute.openModule()) toast('Access unavailable. Check your account and try again.');
    } finally { open.disabled = false; }
  } }, icon('compute'), 'Compute');
  $('nav').append(open);
}

/** Whoever is signed in but hasn't accepted the conditions sees nothing else. */
function askForConditions() {
  if (!state.settings.onboarded || !state.account || accepted(state.settings) || !$('onboarding').hidden) return;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  startOnboarding(state, { only: true });
}

function setState(next) {
  state = next;
  updatePages(state);
  syncAccess();
  updateSettings(state);
  if (current) { PAGES[current][1].update(); askForConditions(); }
}

voice.on('state', setState);
voice.on('history-changed', () => home.load());
voice.on('open', ({ settings, page, note }) => {
  if (!state?.settings.onboarded || !$('onboarding').hidden) return;
  if (page) { $('settings')?.close(); go(page); }
  if (note) void notes.view.create();
  if (settings) openSettings(state, settings === 'microphone' ? 'general' : settings);
});
/** On macOS the menu bar has most of these, too. */
window.addEventListener('keydown', (e) => {
  if (!(state?.platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.shiftKey || e.altKey || !$('onboarding').hidden || document.querySelector('dialog')) return;
  const page = MAIN[Number(e.key) - 1];
  if (page) go(page);
  else if (e.key === 'n') { go('notes'); void notes.view.create(); }
  else if (e.key === 'f') { if (current === 'notes') notes.view.search(); else { const search = $(`page-${current}`).querySelector('input[type=search]') || (go('home'), $('page-home').querySelector('input[type=search]')); search.focus(); search.select(); } }
  else if (e.key === ',') openSettings(state);
  else return;
  e.preventDefault();
});
window.addEventListener('hashchange', () => go(window.location.hash.slice(1)));
// Permissions are changed outside the app, so look again when the user comes back.
window.addEventListener('focus', () => voice.refresh());

setUpPages({ banner, problems, go, signIn: () => openSettings(state, 'account') });
setState(await voice.state());
document.body.dataset.platform = state.platform;
buildNav();
$('app').hidden = false;
go(window.location.hash.slice(1) || 'home');
void voice.refresh();
if (!state.settings.onboarded) startOnboarding(state); else askForConditions();
