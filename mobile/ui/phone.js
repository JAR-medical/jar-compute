/** The app on phones: the shared pages with tabs, one settings page, setup and the dictation button. */
import './bridge.js';
import { accepted } from '../../app/voice/conditions.mjs';
import { dashboard, dictionary, home, insights, notes, setUpPages, snippets, style, updatePages } from '../../app/renderer/pages.js';
import { accountSettings, chooseLanguages, group, languageSummary, modelSetting, privacySettings, save, setting, switchFor, textSettings, versionName } from '../../app/renderer/settings-parts.js';
import { $, h, icon, iconButton, voice } from '../../app/renderer/ui.js';
import { setUpRecorder } from './recorder.js';
import { startSetup } from './setup.js';

let state = null;
const ios = () => state.platform === 'ios';
const button = (label, onclick) => h('button', { type: 'button', class: 'btn', onclick }, label);

// ---- Home, the parts that are about this phone -------------------------------------------------

const banner = () => [
  h('h2', { class: 'serif' }, ios() ? 'Hold 🌐 and choose JAR Auris' : 'Tap the button next to your text'),
  h('p', {}, ios() ? 'Then tap the microphone and speak. Your words appear where the cursor is, in any app.'
    : 'It appears in any app when you are in a text field. Tap once and speak, or hold it while you talk.'),
];

/** Things that stop dictation from working, with a button that fixes them. */
function problems() {
  const p = state.permissions;
  const list = [];
  const add = (title, text, label, onclick) => list.push(h('div', { class: 'notice' }, icon('alert', 20),
    h('div', {}, h('strong', {}, title), h('span', { class: 'soft' }, text)), button(label, onclick)));
  if (!state.account) add('Sign in to start dictating', 'With your J.A.R. Medical account.', 'Sign in', () => go('settings'));
  if (p.microphone === 'denied') add('Microphone access is off', 'Turn it on in the settings of this app.', 'Open', () => voice.permission({ kind: 'microphone' }));
  if (p.microphone === 'not-determined') add('Microphone access is missing', 'Your phone asks you once.', 'Allow', () => voice.permission({ kind: 'microphone' }));
  if (p.keyboard === false) add('The keyboard is not added yet', 'Tap Keyboards, then turn on JAR Auris and Full Access.', 'Open', () => voice.permission({ kind: 'keyboard' }));
  if (p.service === false) add('The dictation button is off', 'Turn on the JAR Auris accessibility service.', 'Turn on', () => startSetup(state, () => go('home'), 'system'));
  return list;
}

// ---- Settings, on one page ----------------------------------------------------------------------

const BUBBLE_SIZES = [[0.7, 'Small'], [0.85, 'Normal'], [1, 'Large'], [1.15, 'Extra large']];
const question = (q, a) => h('details', {}, h('summary', {}, q), h('p', {}, a));
const say = (words, result) => h('div', { class: 'line' }, h('div', {}, words), h('span', { class: 'muted' }, result));

const settings = {
  drawn: '',
  build(root) { this.root = root; root.classList.add('help'); },
  update() {
    // Don't rebuild while nothing visible changed, so a half-typed password survives.
    const key = JSON.stringify([state.settings, state.account, state.permissions]);
    if (key === this.drawn) return;
    this.drawn = key;
    const size = h('select', { class: 'select', 'aria-label': 'Size of the button', value: state.settings.bubbleSize, onchange: (e) => save({ bubbleSize: Number(e.target.value) }) },
      BUBBLE_SIZES.map(([value, label]) => h('option', { value }, label)));
    this.root.replaceChildren(...[subHead('Settings'),
      h('h4', {}, 'Account'), ...accountSettings(state, () => go('dashboard')),
      h('h4', {}, 'Dictation'),
      group(
        modelSetting(state),
        setting('Languages', languageSummary(state.settings.languages), button('Change', () => chooseLanguages(state))),
        ios() && setting('Keyboard', !state.permissions.keyboard ? 'Not added yet' : state.permissions.keyboardSeen ? 'Ready' : 'Added. Allow Full Access, too.', button('Open settings', () => voice.permission({ kind: 'keyboard' }))),
        !ios() && switchFor(state, 'showBubble', 'Dictation button', 'Shown in other apps while you are in a text field. Drag it to another place, or down to the bottom to hide it for 10 minutes.'),
        !ios() && state.settings.showBubble && setting('Size of the button', '', size),
        switchFor(state, 'haptics', 'Vibration', 'A short tap at the start and the end.')),
      ...textSettings(state),
      ...privacySettings(state),
      h('h2', {}, 'Say it'),
      h('div', { class: 'card' },
        say('“new line” or “neue Zeile”', 'New line'),
        say('“new paragraph” or “neuer Absatz”', 'Blank line'),
        say('“bullet point” or “Stichpunkt”', 'List'),
        say('“checkbox” or “Kontrollkästchen”', 'Checklist'),
        say('“press enter” or “Enter drücken”, at the end', state.settings.pressEnterCommand ? 'Sends' : 'Off')),
      h('h2', {}, 'If something doesn’t work'),
      ...(ios() ? [
        question('The keyboard doesn’t show the microphone', 'Allow Full Access: Settings, Apps, JAR Auris, Keyboards. Password fields and some banking apps never allow other keyboards.'),
        question('The keyboard opens this app when I tap the microphone', 'Then iOS didn’t let the keyboard record by itself. Dictation starts here instead. Go back to your app, speak, and tap ✓ on the keyboard.'),
      ] : [
        question('The button doesn’t appear', 'Tap into a text field first. It stays away from password and number fields. If it is missing everywhere, turn the JAR Auris service off and on in the accessibility settings.'),
        question('The button disappears after a while', 'Some phones stop apps to save battery. Open the app info, tap Battery and choose “Unrestricted”.'),
        question('The text is copied but not inserted', 'A few apps don’t accept text from others. Hold your finger in the text field and choose Paste.'),
      ]),
      question('Words are recognised wrongly', 'Add them to the Dictionary, and choose your languages above. A single language is recognised more reliably than automatic detection.'),
      question('A dictation failed', 'The recording stays on this phone. Open Home and tap Retry.'),
      question('How do I get my notes onto another device?', 'Settings, On this device, Backup. The file contains your notes, dictionary, snippets and history. Restore it on the other phone or computer.'),
      h('div', { class: 'row foot' }, button('Run setup again', () => startSetup(state, () => go('home'))), h('span', { class: 'muted small' }, versionName(state)))]);
  },
};

// ---- Navigation -----------------------------------------------------------------------------------

const TABS = { home: ['Home', home], notes: ['Notes', notes], dictionary: ['Dictionary', dictionary], snippets: ['Snippets', snippets], style: ['Style', style] };
const PAGES = { ...TABS, insights: ['Insights', insights], dashboard: ['Dashboard', dashboard], settings: ['Settings', settings] };
const subHead = (title, ...more) => h('header', { class: 'page-head page-head--sub' }, iconButton('back', 'Back', () => goBack()), h('h1', {}, title), ...more);
let current = null;
let before = []; // the pages that led here

/** On all pages while it is recording, otherwise next to the tabs. */
function showRecorder() { $('recorder').hidden = !TABS[current] && $('recorder').dataset.phase === 'idle'; }

function goBack() { go(before.pop() || 'home', true); }
function go(name, back = false) {
  const changed = name !== current;
  if (TABS[name]) before = [];
  else if (changed && !back && current) before.push(current);
  current = name;
  for (const id of Object.keys(PAGES)) $(`page-${id}`).hidden = id !== name;
  for (const id of Object.keys(TABS)) {
    if (id === name) $(`tab-${id}`).setAttribute('aria-current', 'page'); else $(`tab-${id}`).removeAttribute('aria-current');
  }
  const [, view] = PAGES[name];
  if (!view.built) { view.built = true; view.build($(`page-${name}`)); }
  view.update();
  showRecorder();
  if (changed) $('sheet').scrollTop = 0;
}

/** Whoever is signed in but hasn't accepted the conditions sees nothing else. */
function askForConditions() {
  if (!state.settings.onboarded || !state.account || accepted(state.settings) || !$('setup').hidden) return;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  startSetup(state, () => go('home'), 'conditions');
}

function setState(next) {
  state = next;
  updatePages(state);
  if (current) { go(current); askForConditions(); }
}

/** Android's back button. False if there is nowhere to go back to. */
window.JarPage.back = () => {
  const dialog = [...document.querySelectorAll('dialog')].pop();
  const setupBack = !$('setup').hidden && [...$('setup').querySelectorAll('.ob-foot button')].find((b) => b.textContent === 'Back');
  if (dialog) dialog.close();
  else if (!$('setup').hidden) { if (!setupBack) return false; setupBack.click(); }
  else if (current === 'notes' && $('page-notes').dataset.view === 'note') $('page-notes').querySelector('.editor-bar .icon-btn').click();
  else if (current !== 'home') goBack();
  else return false;
  return true;
};

/** Phones resize the page for the keyboard. The tabs make room for the text then. */
let tallest = 0;
function fit() {
  if (window.innerWidth !== fit.width) tallest = 0;
  fit.width = window.innerWidth;
  tallest = Math.max(tallest, window.innerHeight);
  document.body.classList.toggle('typing', window.innerHeight < tallest - 140);
}
window.addEventListener('resize', fit);

async function start() {
  setUpPages({
    banner, problems, go, signIn: () => go('settings'), headButton: iconButton('settings', 'Settings', () => go('settings')),
    insightsHead: subHead('Insights', h('button', { type: 'button', class: 'btn', onclick: () => go('dashboard') }, 'Dashboard')), dashboardHead: subHead('Dashboard'),
  });
  setState(await voice.state());
  document.body.dataset.platform = state.platform;
  $('tabs').append(...Object.entries(TABS).map(([id, [label]]) => h('button', { type: 'button', id: `tab-${id}`, onclick: () => go(id) }, icon(id, 22), label)));
  $('page-home').addEventListener('click', (e) => { if (e.target.closest('.stats')) go('insights'); });
  const draw = setUpRecorder((action) => go(action === 'microphone' ? 'home' : 'settings'), () => showRecorder());
  fit();
  go('home');
  draw(state.dictation);
  if (!state.settings.onboarded) startSetup(state, () => go('home')); else askForConditions();

  voice.on('state', setState);
  voice.on('history-changed', () => home.load());
  let forKeyboard = 0; // when the keyboard asked for the app: just before the recording starts
  const session = (phase) => { $('session').hidden = phase === 'idle' || Date.now() - forKeyboard > 5000 && $('session').hidden; };
  voice.on('open', ({ page }) => { if (page === 'session') { forKeyboard = Date.now(); session($('recorder').dataset.phase); } else if (PAGES[page]) go(page); });
  // The iPhone keyboard asked the app to record.
  voice.on('dictation', ({ phase }) => session(phase));
  // Permissions are changed outside the app, so look again when the user comes back.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void voice.refresh(); });
  void voice.refresh();
}
void start();
