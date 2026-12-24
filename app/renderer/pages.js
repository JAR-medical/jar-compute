/** Home, Notes, Dictionary, Snippets, Style, Insights and Dashboard, for computers and phones. */
import { isChosen } from '../voice/speech.mjs';
import { processTranscript } from '../voice/text.mjs';
import { createDashboard } from './dashboard.js';
import { renderInsights } from './insights.js';
import { createNotes } from './notes.js';
import {
  actionSheet, attempt, confirmDialog, dayLabel, field, formDialog, h, icon, iconButton, number, plural, time, toast, voice,
} from './ui.js';

let state = null;
/** { banner(): nodes, problems(): nodes, go(page), signIn() }, and on phones { headButton, insightsHead, dashboardHead } */
let shell = null;

export const setUpPages = (parts) => { shell = parts; };
export const updatePages = (next) => { state = next; };
const onPhone = () => state.platform === 'ios' || state.platform === 'android';
const here = () => (onPhone() ? 'this device' : 'this computer');
/** Removes a word or snippet, which the user can take back. */
async function removeEntry(kind, { id, ...entry }, name) {
  await voice.remove({ kind, id });
  toast(`Deleted “${name}”`, { action: ['Undo', () => attempt('save', { kind, entry })] });
}
/** Says in time that the included minutes are running out. The other models don’t use them. */
function allowanceNotice() {
  const left = state.insights.allowance;
  if (!left || !state.account || isChosen(state.settings.model) || left.remainingSeconds > left.limitSeconds * 0.15) return null;
  const minutes = Math.floor(left.remainingSeconds / 60);
  return h('div', { class: 'notice' }, icon('alert', 20), h('div', {}, h('strong', {}, left.remainingSeconds <= 0 ? 'Your included minutes are used up' : minutes ? `${plural(minutes, 'included minute')} left` : 'Less than one included minute left'),
    h('span', { class: 'soft' }, left.remainingSeconds <= 0 ? 'Dictation now uses your credits. Without credits, dictations are kept and can be sent later.' : 'After that, dictation uses your credits.')),
  h('button', { type: 'button', class: 'btn', onclick: () => window.jarCompute.openPortal('support') }, 'Get more'));
}

export const pageHead = (title, ...actions) => h('header', { class: 'page-head' }, h('h1', {}, title), h('div', { class: 'row' }, actions));
const searchBox = (label, oninput) => h('div', { class: 'search' }, icon('search', 16),
  h('input', { type: 'search', class: 'input', placeholder: label, 'aria-label': label, oninput: (e) => oninput(e.target.value) }));
const empty = (title, text) => h('div', { class: 'empty' }, h('strong', {}, title), text);

// ---- Home --------------------------------------------------------------------------

export const home = {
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

    if (shell.headButton) this.head.append(shell.headButton);
    this.notices.replaceChildren(...[...shell.problems(), allowanceNotice()].filter(Boolean));
    this.banner.replaceChildren(...shell.banner());
  },
  async load() {
    if (!this.list || this.editing) return;
    const { total, items } = await voice.history({ q: this.q, limit: this.limit });
    if (this.editing) return;
    if (!total) {
      const off = state.settings.retention === 'never';
      this.list.replaceChildren(this.q ? empty('No matches', 'Try another word.')
        : off ? empty('History is off', `Dictations aren’t kept on ${here()}. You can change this in Settings, Data and privacy.`)
          : empty('Nothing here yet', 'Your dictations will show up here, so nothing gets lost.'));
      return;
    }
    const days = new Map();
    for (const e of items) { const day = dayLabel(e.at); if (!days.has(day)) days.set(day, []); days.get(day).push(e); }
    this.list.replaceChildren(...[...days].flatMap(([label, entries]) => [
      h('div', { class: 'day' }, label), h('div', { class: 'card' }, entries.map((e) => this.row(e))),
    ]), total > items.length
      ? h('p', {}, h('button', { type: 'button', class: 'btn btn-text', onclick: () => { this.limit += 100; void this.load(); } }, 'Show more'))
      : '');
  },
  row(e) {
    const act = (action, extra) => attempt('entry', { id: e.id, action, ...extra });
    const remove = async () => {
      if (await confirmDialog({ title: 'Delete this dictation?', text: `It is removed from ${here()}.`, confirm: 'Delete', danger: true })) act('delete');
    };
    if (e.status === 'failed') {
      return h('div', { class: 'entry' }, h('time', {}, time(e.at)),
        h('div', {}, h('p', { class: 'failed' }, icon('alert', 16), e.error || 'Not transcribed.'),
          h('p', { class: 'meta' }, `The recording (${Math.max(1, Math.round(e.ms / 1000))} s) is kept on ${here()} until it works.`)),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => act('retry') }, icon('retry', 15), 'Retry'), iconButton('trash', 'Delete', remove)));
    }
    const copy = async () => { if (await act('copy')) toast('Copied'); };
    const actions = [
      ['copy', 'Copy', copy],
      ['edit', 'Correct', () => this.edit(row, e)],
      ['notes', 'Save as a note', async () => {
        const note = await attempt('save', { kind: 'notes', entry: { text: e.text } });
        if (note) toast('Saved as a note', { action: ['Open', () => { shell.go('notes'); void notes.view.open(note.id); }] });
      }],
      e.raw && e.raw !== e.text && ['original', 'Copy the unedited transcript', async () => { if (await act('copy-raw')) toast('Unedited transcript copied'); }],
      ['trash', 'Delete', remove],
    ].filter(Boolean);
    const row = h('div', { class: 'entry' }, h('time', {}, time(e.at)),
      h('div', {}, h('p', { class: 'said', onclick: onPhone() && copy }, e.text), e.app?.name && h('p', { class: 'meta' }, e.app.name)),
      h('div', { class: 'acts' }, onPhone() ? iconButton('more', 'More', () => actionSheet(actions)) : actions.map((a) => iconButton(...a))));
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

// ---- Dictionary and Snippets ----------------------------------------------------------

export const dictionary = {
  q: '',
  build(root) {
    this.list = h('div');
    root.append(pageHead('Dictionary', h('button', { type: 'button', class: 'btn', onclick: () => this.addSeveral() }, 'Add several'), h('button', { type: 'button', class: 'btn btn-dark', onclick: () => this.edit() }, 'Add word')),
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
      h('div', { class: 'acts' }, iconButton('edit', `Edit ${e.word}`, () => this.edit(e)), iconButton('trash', `Delete ${e.word}`, () => removeEntry('dictionary', e, e.word))))))
      : this.q ? empty('No matches', 'Try another word.') : empty('No words yet', 'Add a word, or correct a dictation on Home and it is added for you.'));
  },
  addSeveral() {
    formDialog({
      title: 'Add several words', submit: 'Add',
      fields: [field('Words and names', h('textarea', { class: 'area', name: 'text', required: true, autofocus: true, maxlength: 50000, rows: 8, placeholder: 'Suprarenin\nAnna Meyer\nMANV' }), 'One on each line, or separated by commas. You can paste a list.')],
      save: async (v) => {
        const r = await attempt('addWords', v);
        if (r) toast(r.added ? `${plural(r.added, 'word')} added${r.known ? `, ${number(r.known)} already there` : ''}` : 'All of them are already in your dictionary');
        return Boolean(r);
      },
    });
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

export const snippets = {
  q: '',
  build(root) {
    this.list = h('div');
    root.append(pageHead('Snippets', h('button', { type: 'button', class: 'btn btn-dark', onclick: () => this.edit() }, 'Add snippet')),
      h('div', { class: 'banner' }, h('h2', { class: 'serif' }, 'Say a few words, get the whole text'),
        h('p', {}, 'For everything you type again and again: addresses, links, standard replies.'),
        h('div', { class: 'row' },
          h('span', { class: 'chip' }, h('b', {}, 'my office address'), ' → street, postcode, city'),
          h('span', { class: 'chip' }, h('b', {}, 'meeting link'), ' → https://…'),
          h('span', { class: 'chip' }, h('b', {}, 'report header'), ' → Report, {date}'))),
      h('div', { class: 'toolbar' }, searchBox('Search snippets', (q) => { this.q = q.toLowerCase(); this.update(); })), this.list);
  },
  update() {
    const items = state.snippets.filter((s) => `${s.trigger} ${s.text}`.toLowerCase().includes(this.q));
    this.list.replaceChildren(items.length ? h('div', { class: 'card' }, items.map((s) => h('div', { class: 'line' },
      h('div', {}, h('strong', {}, s.trigger), h('span', { class: 'full' }, s.text)),
      h('div', { class: 'acts' }, iconButton('edit', `Edit ${s.trigger}`, () => this.edit(s)), iconButton('trash', `Delete ${s.trigger}`, () => removeEntry('snippets', s, s.trigger))))))
      : this.q ? empty('No matches', 'Try another word.') : empty('No snippets yet', 'Add a phrase and the text it stands for.'));
  },
  edit(entry) {
    formDialog({
      title: entry ? 'Edit snippet' : 'Add snippet', submit: entry ? 'Save' : 'Add',
      fields: [
        field('When I say', h('input', { class: 'input', name: 'trigger', maxlength: 80, required: true, autofocus: true, placeholder: 'my office address', value: entry?.trigger || '' })),
        field('Insert', h('textarea', { class: 'area', name: 'text', required: true, maxlength: 10000, value: entry?.text || '' }), 'Write {date} or {time} where the current date or time belongs.'),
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
  other: ['Everything else', ['formal', 'casual', 'excited'], 'Documents, browsers, notes and all other apps.', 'So, the test went well. We still need to compare the two microphones.'],
};

export const style = {
  context: 'personal',
  build(root) {
    if (state.platform === 'ios') this.context = 'other';
    this.tabs = h('div', { class: 'tabs', role: 'tablist' });
    this.where = h('p', { class: 'soft' });
    this.cards = h('div', { class: 'styles', role: 'radiogroup', 'aria-label': 'Style' });
    root.append(pageHead('Style'), this.tabs, h('div', { class: 'banner' }, h('h2', { class: 'serif' }, 'Sound right in every app'), this.where), this.cards,
      h('p', { class: 'muted small footnote' }, 'Style only changes capitals and punctuation. Your words stay as you said them.'));
  },
  update() {
    const everywhere = state.platform === 'ios';
    this.tabs.hidden = everywhere;
    this.tabs.replaceChildren(...Object.entries(CONTEXTS).map(([id, [label]]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(id === this.context), onclick: () => { this.context = id; this.update(); },
    }, label)));
    const [, styles, apps, sample] = CONTEXTS[this.context];
    this.where.textContent = everywhere ? 'An iPhone keyboard can’t see which app you are in, so one style is used everywhere. You can also change it on the keyboard.' : `Used in: ${apps}`;
    const current = state.settings.styles[this.context];
    this.cards.replaceChildren(...(everywhere ? Object.keys(STYLES) : styles).map((id) => h('button', {
      type: 'button', role: 'radio', class: 'style-card', 'aria-checked': String(id === current),
      onclick: () => attempt('settings', { styles: { [this.context]: id } }),
    }, h('strong', {}, STYLES[id][0]), h('small', {}, STYLES[id][1]), h('span', { class: 'sample' }, processTranscript(sample, { language: 'en', style: id }).text))));
  },
};

// ---- Notes, Insights and Dashboard -----------------------------------------------------------------------

export const notes = {
  build(root) { this.view = createNotes(root, { phone: onPhone() }); },
  update() { this.view.update(state); },
};
export const insights = {
  build(root) { this.root = root; },
  update() { renderInsights(this.root, state.insights, { device: here(), apps: state.platform !== 'ios', head: shell.insightsHead }); },
};
export const dashboard = {
  build(root) {
    this.view = createDashboard(root, { state: () => state, phone: onPhone(), signIn: () => shell.signIn(), head: (actions) => shell.dashboardHead || pageHead('Dashboard', ...actions) });
  },
  update() { this.view.update(); },
};
