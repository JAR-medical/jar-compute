/** Main window: sidebar, Home, Dictionary, Snippets, Style, Scratchpad, Help. */
import { processTranscript } from '../voice/text.mjs';
import { renderInsights } from './insights.js';
import { createNotes } from './notes.js';
import { startOnboarding } from './onboarding.js';
import { desktopShortcuts, openSettings, updateSettings } from './settings.js';
import {
  $, attempt, confirmDialog, dayLabel, field, formDialog, h, icon, iconButton, keycaps, plural, time, toast, voice,
} from './ui.js';

let state = null;

const pageHead = (title, ...actions) => h('header', { class: 'page-head' }, h('h1', {}, title), h('div', { class: 'row' }, actions));
const searchBox = (label, oninput) => h('div', { class: 'search' }, icon('search', 16),
  h('input', { type: 'search', class: 'input', placeholder: label, 'aria-label': label, oninput: (e) => oninput(e.target.value) }));
const empty = (title, text) => h('div', { class: 'empty' }, h('strong', {}, title), text);
const shortcutLabels = (id) => state.shortcuts[id].labels;

// ---- Home --------------------------------------------------------------------------

const home = {
  q: '', limit: 60, editing: null,
  build(root) {
    this.head = h('header', { class: 'page-head' });
    this.notices = h('div');
    this.banner = h('div', { class: 'banner' });
    this.list = h('div');
    root.append(this.head, this.notices, this.banner,
      h('div', { class: 'toolbar' }, h('h2', {}, 'Recent dictations'), searchBox('Search', (q) => { this.q = q; void this.load(); })), this.list);
    void this.load();
  },
  update() {
    const hour = new Date().getHours();
    const greeting = hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const i = state.insights;
    this.head.replaceChildren(h('h1', {}, greeting), h('div', { class: 'stats' },
      h('span', { title: 'Days in a row with a dictation' }, icon('flame', 16), plural(i.streak, 'day')),
      h('span', { title: 'Words dictated' }, icon('words', 16), plural(i.words, 'word')),
      h('span', { title: 'Average speaking speed' }, icon('speed', 16), i.wpm ? `${i.wpm} wpm` : '– wpm')));

    this.notices.replaceChildren(...problems());
    const hold = state.shortcuts.ptt.keys;
    const none = !shortcutLabels('hands').length; // a Wayland desktop without shortcuts for apps
    this.banner.replaceChildren(
      h('h2', { class: 'serif' }, none ? 'Dictate' : [hold ? 'Hold ' : 'Press ', keycaps(shortcutLabels(hold ? 'ptt' : 'hands')), ' to dictate'], ' in any app'),
      h('p', {}, none ? 'Click the small bar at the bottom of the screen, speak, then click it again. Settings shows how to set up a shortcut.' : hold
        ? ['Speak, then let go. Your words appear where the cursor is. For longer texts, press ', keycaps(shortcutLabels('hands')), ' or tap twice to go hands-free.']
        : 'Speak, then press it again. Your words appear where the cursor is.'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn-dark', onclick: () => voice.dictate({ action: 'scratchpad' }) }, 'Try it in the Scratchpad'),
        h('button', { type: 'button', class: 'btn', onclick: () => openSettings(state, 'general') }, none ? 'Set up a shortcut' : 'Change shortcut')));
  },
  async load() {
    if (!this.list || this.editing) return;
    const { total, items } = await voice.history({ q: this.q, limit: this.limit });
    if (this.editing) return;
    if (!total) {
      const off = state.settings.retention === 'never';
      this.list.replaceChildren(this.q ? empty('No matches', 'Try another word.')
        : off ? empty('History is off', 'Dictations aren’t kept on this computer. You can change this in Settings, Data and privacy.')
          : empty('Nothing here yet', 'Your dictations will show up here, so nothing gets lost.'));
      return;
    }
    const days = Map.groupBy(items, (e) => dayLabel(e.at));
    this.list.replaceChildren(...[...days].flatMap(([label, entries]) => [
      h('div', { class: 'day' }, label), h('div', { class: 'card' }, entries.map((e) => this.row(e))),
    ]), total > items.length
      ? h('p', {}, h('button', { type: 'button', class: 'btn btn-text', onclick: () => { this.limit += 100; void this.load(); } }, 'Show more'))
      : '');
  },
  row(e) {
    const act = (action, extra) => attempt('entry', { id: e.id, action, ...extra });
    const remove = async () => {
      if (await confirmDialog({ title: 'Delete this dictation?', text: 'It is removed from this computer.', confirm: 'Delete', danger: true })) act('delete');
    };
    if (e.status === 'failed') {
      return h('div', { class: 'entry' }, h('time', {}, time(e.at)),
        h('div', {}, h('p', { class: 'failed' }, icon('alert', 16), e.error || 'Not transcribed.'),
          h('p', { class: 'meta' }, `The recording (${Math.max(1, Math.round(e.ms / 1000))} s) is kept on this computer until it works.`)),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => act('retry') }, icon('retry', 15), 'Retry'), iconButton('trash', 'Delete', remove)));
    }
    const row = h('div', { class: 'entry' }, h('time', {}, time(e.at)),
      h('div', {}, h('p', { class: 'said' }, e.text), e.app?.name && h('p', { class: 'meta' }, e.app.name)),
      h('div', { class: 'acts' },
        iconButton('copy', 'Copy', async () => { if (await act('copy')) toast('Copied'); }),
        iconButton('edit', 'Correct', () => this.edit(row, e)),
        e.raw && e.raw !== e.text && iconButton('original', 'Copy the unedited transcript', async () => { if (await act('copy-raw')) toast('Unedited transcript copied'); }),
        iconButton('trash', 'Delete', remove)));
    return row;
  },
  edit(row, e) {
    this.editing = e.id;
    const area = h('textarea', { class: 'area', 'aria-label': 'Correct the text', value: e.text });
    const finish = () => { this.editing = null; void this.load(); };
    row.children[1].replaceChildren(area, h('div', { class: 'row' },
      h('button', {
        type: 'button', class: 'btn btn-dark',
        onclick: async () => {
          const r = await attempt('entry', { id: e.id, action: 'edit', text: area.value });
          if (r?.learned?.length) toast(`Added to your dictionary: ${r.learned.join(', ')}`);
          finish();
        },
      }, 'Save'),
      h('button', { type: 'button', class: 'btn', onclick: finish }, 'Cancel'),
      state.settings.autoLearn && h('span', { class: 'muted small' }, 'Corrected names are added to your dictionary.')));
    area.focus();
  },
};

/** Things that stop dictation from working, with a button that fixes them. */
function problems() {
  const p = state.permissions;
  const mac = state.platform === 'darwin';
  const list = [];
  const add = (title, text, label, onclick) => list.push(h('div', { class: 'notice' }, icon('alert', 20),
    h('div', {}, h('strong', {}, title), h('span', { class: 'soft' }, text)), h('button', { type: 'button', class: 'btn', onclick }, label)));
  if (!state.account) add('Sign in to start dictating', 'Speech is transcribed with your J.A.R. Medical account.', 'Sign in', () => openSettings(state, 'account'));
  if (p.microphone === 'denied' || p.microphone === 'restricted') add('Microphone access is off', 'Allow it in your system settings, then restart the app.', 'Open settings', () => voice.permission({ kind: 'microphone', open: true }));
  if (mac && !p.access) add('Accessibility access is off', 'It is needed for the shortcut and for typing into other apps.', 'Allow', () => voice.permission({ kind: 'access' }));
  if (state.wayland && p.keys && p.bound === false) add('The shortcuts are not set up', 'Your desktop asks you to confirm them.', 'Set up', () => voice.permission({ kind: 'shortcuts' }));
  if (state.wayland && p.paste && !p.access) add('Inserting text is not allowed yet', 'Until then, dictated text is only copied.', 'Allow', () => voice.permission({ kind: 'access' }));
  if (p.missing) add('The shortcut helper is missing', 'Install the app again to use shortcuts.', 'Help', () => go('help'));
  return list;
}

// ---- Dictionary and Snippets ----------------------------------------------------------

const dictionary = {
  q: '',
  build(root) {
    this.list = h('div');
    root.append(pageHead('Dictionary', h('button', { type: 'button', class: 'btn btn-dark', onclick: () => this.edit() }, 'Add word')),
      h('div', { class: 'banner' }, h('h2', { class: 'serif' }, 'Teach it the words you use'),
        h('p', {}, 'Names, abbreviations and technical terms. They are sent along with your recording so they are recognised, and corrected afterwards if needed.'),
        h('div', { class: 'row' }, ['J.A.R. Medical', 'TriARge', 'Suprarenin', 'MANV'].map((w) => h('span', { class: 'chip' }, w)))),
      h('div', { class: 'toolbar' }, searchBox('Search words', (q) => { this.q = q.toLowerCase(); this.update(); })), this.list);
  },
  update() {
    const words = state.dictionary.filter((e) => `${e.word} ${e.from.join(' ')}`.toLowerCase().includes(this.q));
    this.list.replaceChildren(words.length ? h('div', { class: 'card' }, words.map((e) => h('div', { class: 'line' },
      h('div', {}, e.word, e.from.length > 0 && h('span', { class: 'muted' }, ` · replaces ${e.from.join(', ')}`)),
      e.source === 'learned' && h('span', { class: 'tag', title: 'Added from one of your corrections' }, 'Learned'),
      h('div', { class: 'acts' }, iconButton('edit', `Edit ${e.word}`, () => this.edit(e)), iconButton('trash', `Delete ${e.word}`, () => voice.remove({ kind: 'dictionary', id: e.id }))))))
      : this.q ? empty('No matches', 'Try another word.') : empty('No words yet', 'Add a word, or correct a dictation on Home and it is added for you.'));
  },
  edit(entry) {
    formDialog({
      title: entry ? 'Edit word' : 'Add word', submit: entry ? 'Save' : 'Add',
      fields: [
        field('Word or name', h('input', { class: 'input', name: 'word', maxlength: 80, required: true, autofocus: true, value: entry?.word || '' })),
        field('Often misheard as', h('input', { class: 'input', name: 'from', placeholder: 'tri arge, try arch', value: entry?.from.join(', ') || '' }), 'Optional. Separate several with commas. These are always replaced.'),
      ],
      save: async (v) => Boolean(await attempt('save', { kind: 'dictionary', entry: { id: entry?.id, ...v } })),
    });
  },
};

const snippets = {
  q: '',
  build(root) {
    this.list = h('div');
    root.append(pageHead('Snippets', h('button', { type: 'button', class: 'btn btn-dark', onclick: () => this.edit() }, 'Add snippet')),
      h('div', { class: 'banner' }, h('h2', { class: 'serif' }, 'Say a few words, get the whole text'),
        h('p', {}, 'For everything you type again and again: addresses, links, standard replies.'),
        h('div', { class: 'row' },
          h('span', { class: 'chip' }, h('b', {}, 'my office address'), ' → street, postcode, city'),
          h('span', { class: 'chip' }, h('b', {}, 'meeting link'), ' → https://…'))),
      h('div', { class: 'toolbar' }, searchBox('Search snippets', (q) => { this.q = q.toLowerCase(); this.update(); })), this.list);
  },
  update() {
    const items = state.snippets.filter((s) => `${s.trigger} ${s.text}`.toLowerCase().includes(this.q));
    this.list.replaceChildren(items.length ? h('div', { class: 'card' }, items.map((s) => h('div', { class: 'line' },
      h('div', {}, h('strong', {}, s.trigger), h('span', { class: 'full' }, s.text)),
      h('div', { class: 'acts' }, iconButton('edit', `Edit ${s.trigger}`, () => this.edit(s)), iconButton('trash', `Delete ${s.trigger}`, () => this.remove(s))))))
      : this.q ? empty('No matches', 'Try another word.') : empty('No snippets yet', 'Add a phrase and the text it stands for.'));
  },
  async remove(entry) {
    if (await confirmDialog({ title: `Delete “${entry.trigger}”?`, text: 'The phrase and its text are removed.', confirm: 'Delete', danger: true })) void voice.remove({ kind: 'snippets', id: entry.id });
  },
  edit(entry) {
    formDialog({
      title: entry ? 'Edit snippet' : 'Add snippet', submit: entry ? 'Save' : 'Add',
      fields: [
        field('When I say', h('input', { class: 'input', name: 'trigger', maxlength: 80, required: true, autofocus: true, placeholder: 'my office address', value: entry?.trigger || '' })),
        field('Insert', h('textarea', { class: 'area', name: 'text', required: true, maxlength: 10000, value: entry?.text || '' })),
      ],
      save: async (v) => Boolean(await attempt('save', { kind: 'snippets', entry: { id: entry?.id, ...v } })),
    });
  },
};

// ---- Style ---------------------------------------------------------------------------------

const STYLES = {
  formal: ['Formal', 'Capitals and full punctuation'],
  casual: ['Casual', 'Capitals, less punctuation'],
  very_casual: ['very casual', 'No capitals, less punctuation'],
  excited: ['Excited!', 'Ends with an exclamation mark'],
};
const CONTEXTS = {
  personal: ['Personal messages', ['formal', 'casual', 'very_casual'], 'WhatsApp, Signal, Telegram, Messages, Discord and similar apps.', 'Hey, are you free for lunch tomorrow? Let’s do twelve if that works for you.'],
  work: ['Work messages', ['formal', 'casual', 'excited'], 'Slack, Teams, Mattermost, Element, Nextcloud Talk and similar apps.', 'Hi, the exercise footage is uploaded. The second camera worked too.'],
  email: ['Email', ['formal', 'casual', 'excited'], 'Mail, Outlook, Thunderbird, Spark and similar apps.', 'Hello, thank you for the call today. I will send the updated plan by Friday.'],
  other: ['Everything else', ['formal', 'casual', 'excited'], 'Documents, browsers, notes, code editors and all other apps.', 'So, the test went well. We still need to compare the two microphones.'],
};

const style = {
  context: 'personal',
  build(root) {
    this.tabs = h('div', { class: 'tabs', role: 'tablist' });
    this.where = h('p', { class: 'soft' });
    this.cards = h('div', { class: 'styles', role: 'radiogroup', 'aria-label': 'Style' });
    root.append(pageHead('Style'), this.tabs, h('div', { class: 'banner' }, h('h2', { class: 'serif' }, 'Sound right in every app'), this.where), this.cards,
      h('p', { class: 'muted small footnote' }, 'Style only changes capitals and punctuation. Your words stay as you said them.'));
  },
  update() {
    this.tabs.replaceChildren(...Object.entries(CONTEXTS).map(([id, [label]]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(id === this.context), onclick: () => { this.context = id; this.update(); },
    }, label)));
    const [, styles, apps, sample] = CONTEXTS[this.context];
    this.where.textContent = `Used in: ${apps}`;
    const current = state.settings.styles[this.context];
    this.cards.replaceChildren(...styles.map((id) => h('button', {
      type: 'button', role: 'radio', class: 'style-card', 'aria-checked': String(id === current),
      onclick: () => attempt('settings', { styles: { [this.context]: id } }),
    }, h('strong', {}, STYLES[id][0]), h('small', {}, STYLES[id][1]), h('span', { class: 'sample' }, processTranscript(sample, { language: 'en', style: id }).text))));
  },
};

// ---- Help ------------------------------------------------------------------------------------

const help = {
  build(root) { this.root = root; root.classList.add('help'); },
  update() {
    const mac = state.platform === 'darwin';
    const line = (id, text) => shortcutLabels(id).length > 0 && h('div', { class: 'line' }, h('div', {}, text), keycaps(shortcutLabels(id)));
    const faq = (q, a) => h('details', {}, h('summary', {}, q), h('p', {}, a));
    const lines = [line('ptt', 'Hold to dictate, tap twice for hands-free'), line('hands', 'Start or stop hands-free'), line('cancel', 'Cancel while dictating'),
      line('paste', 'Paste the last dictation again'), line('scratchpad', 'Open the Scratchpad')].filter(Boolean);
    this.root.replaceChildren(...[pageHead('Help', h('button', { type: 'button', class: 'btn', onclick: () => startOnboarding(state) }, 'Run setup again')),
      h('h2', {}, 'Shortcuts'),
      lines.length ? h('div', { class: 'card' }, lines) : desktopShortcuts(state),
      h('h2', {}, 'Say it'),
      h('div', { class: 'card' },
        h('div', { class: 'line' }, h('div', {}, '“new line” or “neue Zeile”'), h('span', { class: 'muted' }, 'Starts a new line')),
        h('div', { class: 'line' }, h('div', {}, '“new paragraph” or “neuer Absatz”'), h('span', { class: 'muted' }, 'Leaves a blank line')),
        h('div', { class: 'line' }, h('div', {}, '“press enter” or “Enter drücken”, at the end'), h('span', { class: 'muted' }, state.settings.pressEnterCommand ? 'Sends the message' : 'Off, turn it on in Settings, System'))),
      h('h2', {}, 'If something doesn’t work'),
      faq('The text is copied but not pasted', mac ? 'Allow J.A.R. Compute under System Settings, Privacy & Security, Accessibility. If it is already listed there after an update, remove it with the minus button and add it again.'
        : state.wayland ? 'Allow the app to insert text on Home. If your desktop doesn’t offer that, install “wl-clipboard” and “wtype”. Until then the text is on your clipboard.'
          : 'Apps that run as administrator don’t accept text from normal apps. The text is on your clipboard, so you can paste it.'),
      mac && faq('The fn key opens emoji or switches the keyboard', 'Open System Settings, Keyboard, and set “Press 🌐 key to” to “Do Nothing”. Or choose another shortcut in Settings, General.'),
      state.wayland && faq('The shortcut does nothing', ['Desktops decide about shortcuts on Wayland. You can always create your own in the keyboard settings with this command, which starts and stops a dictation: ', h('code', {}, state.command)]),
      faq('Words are recognised wrongly', 'Add them to the Dictionary, and choose your languages in Settings, General. A single language is recognised more reliably than automatic detection.'),
      faq('A dictation failed', 'The recording stays on this computer. Open Home and press Retry.'),
      faq('Where does my voice go?', 'Recordings are sent encrypted to the J.A.R. Medical transcription service, which can store the audio and the text. No language model rewrites your words. Don’t dictate confidential information such as patient data.')].filter(Boolean));
  },
};

// ---- Navigation ----------------------------------------------------------------------------------

const notes = {
  build(root) { this.view = createNotes(root); },
  update() { this.view.update(state.notes); },
};
const insights = {
  build(root) { this.root = root; },
  update() { renderInsights(this.root, state.insights); },
};

const PAGES = {
  home: ['Home', home], insights: ['Insights', insights], dictionary: ['Dictionary', dictionary], snippets: ['Snippets', snippets],
  style: ['Style', style], scratchpad: ['Scratchpad', notes], help: ['Help', help],
};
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
  $('nav').append(...['home', 'insights', 'dictionary', 'snippets', 'style', 'scratchpad'].map(item));
  $('navFoot').append(h('button', { type: 'button', class: 'nav-item', id: 'nav-settings', onclick: () => openSettings(state) }, icon('settings'), 'Settings'), item('help'));
  syncAccess();
}

function syncAccess() {
  const button = $('nav-compute');
  if (state.access !== 'approved' || state.account?.source !== 'sign-in') return button?.remove();
  if (button) return;
  const open = h('button', { type: 'button', class: 'nav-item', id: 'nav-compute', onclick: async () => {
    open.disabled = true;
    try {
      if (!await window.jarCompute.openModule()) toast('Access unavailable. Check your account and try again.');
    } finally { open.disabled = false; }
  } }, icon('compute'), 'Compute');
  $('nav').append(open);
}

function setState(next) {
  state = next;
  syncAccess();
  updateSettings(state);
  if (current) PAGES[current][1].update();
}

voice.on('state', setState);
voice.on('history-changed', () => home.load());
voice.on('open', ({ settings, page }) => { if (page) go(page); if (settings && state?.settings.onboarded) openSettings(state, settings === 'microphone' ? 'general' : settings); });
window.addEventListener('hashchange', () => go(window.location.hash.slice(1)));
// Permissions are changed outside the app, so look again when the user comes back.
window.addEventListener('focus', () => voice.refresh());

state = await voice.state();
document.body.dataset.platform = state.platform;
buildNav();
$('app').hidden = false;
go(window.location.hash.slice(1) || 'home');
void voice.refresh();
if (!state.settings.onboarded) startOnboarding(state);
