/** Settings that computers and phones have in common. */
import { CONDITIONS, accepted } from '../voice/conditions.mjs';
import { MODELS, MODEL_LANGUAGES, credits, isChosen, isGermanOnly, modelLanguage, modelOf, money } from '../voice/speech.mjs';
import { attempt, confirmDialog, h, icon, openDialog, pickFile, plural, toast, toggle, voice } from './ui.js';

export const setting = (title, text, ...end) => h('div', { class: 'setting' }, h('div', {}, h('strong', {}, title), text && h('small', {}, text)), h('div', { class: 'end' }, end));
export const group = (...rows) => h('div', { class: 'group' }, rows);
/** People know the first number, support needs the whole one. */
export const versionName = (from) => `Version ${from.version.split('.')[0]} (${from.version})`;
export const save = (patch) => attempt('settings', patch);
export const switchFor = (from, key, title, text) => setting(title, text, toggle(title, from.settings[key], (on) => save({ [key]: on })));
const onPhone = (from) => from.platform === 'ios' || from.platform === 'android';
const device = (from) => (onPhone(from) ? 'device' : 'computer');

// ---- Text ----------------------------------------------------------------------------------------

export const textSettings = (from) => [
  h('h4', {}, 'Text'),
  group(
    switchFor(from, 'removeFillers', 'Remove filler words', 'Such as um, uh, äh and ähm.'),
    switchFor(from, 'layoutCommands', 'Spoken line breaks and lists', 'Say “new line”, “new paragraph”, “bullet point” or “checkbox”.'),
    switchFor(from, 'pressEnterCommand', 'Spoken Enter key', 'End with “press enter” to send a message.'),
    switchFor(from, 'trailingSpace', 'Add a space at the end', 'So the next dictation doesn’t stick to the last word.'),
    switchFor(from, 'autoLearn', 'Learn from corrections', 'Names you correct on Home are added to your dictionary.'),
    from.sharedClipboard && switchFor(from, 'restoreClipboard', 'Keep my clipboard', 'Puts back what you had copied after inserting text.')),
];

// ---- Languages ---------------------------------------------------------------------------------

const CODES = ('en de fr es it pt nl pl tr uk ru ar hr sr bs sl sk cs hu ro bg el sv da no fi et lv lt is cy ca gl eu ' +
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
  openDialog((close) => h('div', { class: 'dialog-body' }, h('h2', {}, 'Languages you speak'),
    h('p', { class: 'soft' }, 'Choose only the ones you dictate in. With none selected, the language is detected each time.'),
    h('input', { type: 'search', class: 'input', placeholder: 'Search', 'aria-label': 'Search languages', oninput: (e) => { q = e.target.value.toLowerCase(); draw(); } }),
    list,
    h('div', { class: 'dialog-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => { chosen.clear(); draw(); } }, 'Clear'),
      h('button', { type: 'button', class: 'btn btn-dark', onclick: async () => { await save({ languages: [...chosen] }); close(); done(); } }, 'Save'))));
}
export const languageSummary = (codes) => (codes.length ? codes.map(languageName).join(', ') : 'Detected automatically');

// ---- Speech model ------------------------------------------------------------------------------

const price = (model) => `${money(model.centsPerHour)} (${credits(model.centsPerHour)} credits) per hour`;
export function modelSummary(settings) {
  const model = modelOf(settings.model);
  if (isChosen(model.id)) return `${model.name}, ${languageName(modelLanguage(settings))}, ${price(model)}`;
  if (isGermanOnly(model.id)) return `${model.name}, ${languageName(modelLanguage(settings))}`;
  return model.name;
}

/** Asks the service which models there are, so a new one can be chosen as soon as it is online. */
export function chooseModel(from) {
  let chosen = modelOf(from.settings.model).id;
  let ready = null; // null = not known yet
  const list = h('div', { class: 'models', role: 'group', 'aria-label': 'Speech model' });
  const spoken = h('div');
  const error = h('p', { class: 'error', role: 'alert' });
  const state = (model) => (!isChosen(model.id) || ready?.includes(model.id) ? '' : ready ? 'Not available yet' : error.textContent ? 'Not known' : 'Checking…');
  function draw() {
    // One that the service doesn't offer is only shown to somebody who had chosen it.
    const shown = MODELS.filter((m) => !isChosen(m.id) || ready?.includes(m.id) || m.id === modelOf(from.settings.model).id);
    list.replaceChildren(...shown.map((m) => h('button', {
      type: 'button', 'aria-pressed': String(chosen === m.id), disabled: Boolean(state(m)) && chosen !== m.id, onclick: () => { chosen = m.id; draw(); },
    }, h('span', {}, h('strong', {}, m.name), state(m) && h('span', { class: 'tag' }, state(m)), h('small', {}, m.text), isChosen(m.id) && h('small', {}, price(m))), chosen === m.id && icon('check', 16))));
    spoken.replaceChildren(...(isGermanOnly(chosen) ? [h('p', { class: 'soft' }, `${modelOf(chosen).name} only understands ${MODEL_LANGUAGES.map(languageName).join(' and ')}. For other languages, use the general model. Your dictionary still corrects words, but isn’t sent along.`)] : []));
  }
  draw();
  openDialog((close) => h('div', { class: 'dialog-body' }, h('h2', {}, 'Speech model'),
    h('p', { class: 'soft' }, 'It turns your voice into text, in dictations and in recordings you open.'), list, spoken, error,
    h('div', { class: 'dialog-actions' },
      h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
      h('button', { type: 'button', class: 'btn btn-dark', onclick: async () => { if (await save(isGermanOnly(chosen) ? { model: chosen, modelLanguage: modelLanguage(from.settings) } : { model: chosen })) close(); } }, 'Save'))));
  void attempt('models', {}, { onError: (m) => { error.textContent = m; } }).then((ids) => { ready = ids; draw(); });
}
export const modelSetting = (from) => setting('Speech model', modelSummary(from.settings), h('button', { type: 'button', class: 'btn', onclick: () => chooseModel(from) }, 'Change'));

// ---- Sign-in --------------------------------------------------------------------------------------

export function signInForm(done = () => {}) {
  const error = h('p', { class: 'error', role: 'alert' });
  let byKey = false;
  const root = h('div', { class: 'sign-in' });
  const finish = (r) => { if (r?.keys) chooseKey(r.keys); else if (r) done(); };
  const submit = (action, values) => async (e) => {
    e.preventDefault();
    const button = e.currentTarget.querySelector('[type=submit]');
    const data = values(new FormData(e.currentTarget));
    button.disabled = true;
    error.textContent = '';
    const r = await attempt(action, data, { onError: (m) => { error.textContent = m; } });
    button.disabled = false;
    finish(r);
  };
  /** The plan allows no further API key, so this device takes the place of one. */
  function chooseKey(keys) {
    error.textContent = keys.length ? '' : 'Your plan doesn’t allow an API key for this device. Ask J.A.R. Medical for help.';
    const day = (v) => new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    root.replaceChildren(h('p', {}, h('strong', {}, 'All API keys of your plan are in use.')), h('p', { class: 'soft' }, 'Choose one that you no longer need. It stops working, and this device gets a new one.'),
      h('div', { class: 'card keys-list' }, keys.map((k) => h('div', { class: 'line' }, h('div', {}, h('strong', {}, k.name || k.prefix), h('small', {}, k.last_used_at ? `Last used ${day(k.last_used_at)}` : `Created ${day(k.created_at)}, not used yet`)),
        h('button', { type: 'button', class: 'btn', onclick: async (e) => {
          e.currentTarget.disabled = true;
          const r = await attempt('signIn', { replace: k.id }, { onError: (m) => { error.textContent = m; draw(); } });
          finish(r);
        } }, 'Replace')))),
      error, h('div', { class: 'links' }, h('button', { type: 'button', class: 'btn btn-text', onclick: () => { void voice.cancelLogin?.(); error.textContent = ''; draw(); } }, 'Back')));
  }
  const portal = (hash, text) => h('button', { type: 'button', class: 'btn btn-text', onclick: () => window.jarCompute.openPortal(hash) }, text);
  function draw() {
    const swap = h('button', { type: 'button', class: 'btn btn-text', onclick: () => { byKey = !byKey; error.textContent = ''; draw(); } }, byKey ? 'Sign in with email' : 'Use an API key');
    const links = (...items) => h('div', { class: 'links' }, items);
    const social = (label) => h('button', { type: 'button', class: 'btn', onclick: async () => {
      error.textContent = '';
      root.replaceChildren(h('p', {}, 'Finish signing in with ' + label + ' in your browser.'),
        h('button', { type: 'button', class: 'btn', onclick: () => voice.cancelLogin() }, 'Cancel'));
      const r = await attempt('signIn', { provider: label.toLowerCase() }, { onError: m => { error.textContent = m; } });
      if (r) finish(r); else draw();
    } }, 'Continue with ' + label);
    root.replaceChildren(byKey
      ? h('form', { onsubmit: submit('useKey', (f) => ({ key: f.get('key') })) },
        h('label', { class: 'field' }, h('span', {}, 'API key'), h('input', { class: 'input', name: 'key', type: 'password', autocomplete: 'off', required: true, placeholder: 'jar_sk_…' }),
          h('small', {}, 'Create one in your dashboard at jar-medical.tech.')),
        error, h('button', { type: 'submit', class: 'btn btn-dark' }, 'Use this key'), links(swap, portal('signin', 'Open jar-medical.tech')))
      : h('form', { onsubmit: submit('signIn', (f) => ({ email: f.get('email'), password: f.get('password') })) },
        voice.cancelLogin && h('div', { class: 'row' }, social('Google'), social('GitHub')),
        h('label', { class: 'field' }, h('span', {}, 'Email'), h('input', { class: 'input', name: 'email', type: 'email', autocomplete: 'email', required: true })),
        h('label', { class: 'field' }, h('span', {}, 'Password'), h('input', { class: 'input', name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
        error, h('button', { type: 'submit', class: 'btn btn-dark' }, 'Sign in'), links(portal('register', 'Create account'), portal('forgot', 'Forgot password?'), swap)));
  }
  draw();
  return root;
}

// ---- Account ---------------------------------------------------------------------------------------

/** openDashboard: shows that page */
export function accountSettings(from, openDashboard, ...more) {
  const { account } = from;
  if (!account) return [h('p', { class: 'soft' }, 'Sign in with your jar-medical.tech account. The app creates its own API key and doesn’t keep your password.'), signInForm(() => toast('Signed in'))];
  const status = h('small', {}, 'Checking the connection…');
  void voice.status().then((s) => { status.textContent = s.online ? `Service reachable (${s.pingMs} ms)` : 'Service not reachable right now'; });
  return [
    group(
      setting(account.email || 'Connected with an API key', `Key ${account.prefix}…, ${from.keySaved ? (from.platform === 'darwin' ? 'stored locally on this Mac' : 'stored in your system’s keychain') : 'kept until you quit, because this system has no keychain'}`,
        h('button', { type: 'button', class: 'btn', onclick: () => voice.signOut() }, 'Sign out')),
      h('div', { class: 'setting' }, h('div', {}, h('strong', {}, 'Transcription service'), status)),
      setting('Dashboard', 'Your usage, your API keys and your plan', h('button', { type: 'button', class: 'btn', onclick: openDashboard }, 'Open'))),
    ...more,
  ];
}

// ---- Conditions ----------------------------------------------------------------------------------------

const website = (page, label) => h('button', { type: 'button', class: 'btn btn-text', onclick: () => window.jarCompute.openPortal(page) }, label);

/**
 * The step of the setup without which nobody can dictate: "Yes, accept" allows storage, "Manage preferences" lets people turn it off first.
 * `redraw` is called when the step shows something else.
 */
export function conditionsStep(from, redraw) {
  let managing = false;
  let share = from.settings.conditions ? from.settings.shareRecordings : true; // an earlier no stays a no
  const line = (name, title, text) => h('div', { class: 'ob-check' }, icon(name, 22), h('div', {}, h('strong', {}, title), h('span', { class: 'soft small' }, text)));
  const button = (style, label, onclick) => h('button', { type: 'button', class: `btn ${style}`, onclick }, label);
  const show = (on) => { managing = on; redraw(); };
  const terms = (label) => [h('p', { class: 'soft small ob-terms' }, `With “${label}” you accept the terms of use and confirm that you have read the privacy policy.`),
    h('div', { class: 'row' }, website('terms', 'Terms of use'), website('privacy', 'Privacy policy'))];
  return {
    name: 'Conditions',
    leave: () => save({ conditions: CONDITIONS, shareRecordings: share }),
    foot: (next) => (managing
      ? [button('btn-text', 'Back', () => show(false)), button('btn-dark', 'Save and accept', next)]
      : [button('btn-quiet', 'Manage preferences', () => show(true)), button('btn-dark', 'Yes, accept', next)]),
    body: () => (managing ? [h('h1', {}, 'Your preferences'),
      group(
        setting('Turn speech into text', 'Needed for dictation.', h('span', { class: 'soft small' }, 'Always on')),
        setting('Store my recordings', 'Recordings from JAR hypo and the general model with their texts, your dictionary words, your name and your email address. They help to improve the recognition, and the team can listen to them.',
          toggle('Store my recordings', share, (on) => { share = on; }))),
      h('p', { class: 'soft small ob-terms' }, 'You can dictate either way, and change this at any time in Settings.'),
      terms('Save and accept')]
      : [h('h1', {}, 'Before you dictate'),
        share ? line('lock', 'Your recordings are stored', 'J.A.R. Medical keeps recordings from JAR hypo and the general model with their texts, your dictionary words, your name and your email address to improve the recognition. The team can listen to them. You can turn this off under “Manage preferences”. Nothing sent to JAR hyper is stored.')
          : line('lock', 'Your recordings are not stored', 'You turned this off. You can change it under “Manage preferences”.'),
        line('alert', 'Nothing confidential', 'Don’t dictate patient data or anything else that is confidential. JAR Auris is not a medical device. Only record other people if they agree.'),
        terms('Yes, accept')]),
  };
}

// ---- Data and privacy --------------------------------------------------------------------------------

async function changeRetention(from, select) {
  const value = select.value;
  if (value !== 'forever' && !await confirmDialog({
    title: value === 'never' ? 'Turn history off?' : 'Keep only 24 hours?',
    text: value === 'never' ? 'Your existing history is deleted now, and new dictations are not kept.' : 'Older dictations are deleted now.', confirm: 'Change and delete', danger: true,
  })) { select.value = from.settings.retention; return; }
  await save({ retention: value });
}

async function restore(from) {
  const file = await pickFile('.json,application/json');
  if (!file) return;
  if (file.size > 60000000) return void toast('This file isn’t a JAR Auris backup.', { error: true });
  const added = await attempt('restore', { text: await file.text() });
  if (!added) return;
  const parts = [[added.notes, 'note'], [added.dictionary, 'word'], [added.snippets, 'snippet'], [added.history, 'dictation']].filter(([n]) => n).map(([n, one]) => plural(n, one));
  toast(parts.length ? `Restored: ${parts.join(', ')}` : `Everything in this backup was already on this ${device(from)}`);
}

export function privacySettings(from) {
  const keep = h('select', { class: 'select', 'aria-label': 'Keep history', onchange: (e) => changeRetention(from, e.target), value: from.settings.retention },
    h('option', { value: 'forever' }, 'Until I delete it'), h('option', { value: '24h' }, 'For 24 hours'), h('option', { value: 'never' }, 'Don’t keep it'));
  const seesApp = from.platform !== 'ios';
  return [
    h('h4', {}, `On this ${device(from)}`),
    group(
      setting('Keep dictation history', 'Text only. Recordings are kept only until a failed dictation has worked.', keep),
      setting('Export history', 'Saves your dictations as a CSV file.', h('button', { type: 'button', class: 'btn', onclick: async () => {
        const name = await attempt('export');
        if (typeof name === 'string') toast(`Saved ${name}`);
      } }, 'Export…')),
      setting('Backup', 'Notes, dictionary, snippets, history and settings in one file. Your account is not in it. Restoring adds what is missing and deletes nothing.',
        h('button', { type: 'button', class: 'btn', onclick: () => restore(from) }, 'Restore…'),
        h('button', { type: 'button', class: 'btn', onclick: async () => {
          const name = await attempt('backup');
          if (typeof name === 'string') toast(`Saved ${name}`);
        } }, 'Save…')),
      setting('Delete history', 'Your statistics stay.', h('button', { type: 'button', class: 'btn btn-text danger', onclick: async () => {
        if (await confirmDialog({ title: 'Delete all dictations?', text: `This removes the whole history from this ${device(from)}. It can’t be undone.`, confirm: 'Delete all', danger: true })) { await voice.clearHistory(); toast('History deleted'); }
      } }, 'Delete…'))),
    h('h4', {}, 'What is sent'),
    group(setting('Conditions', accepted(from.settings) ? `Accepted on ${new Date(from.settings.conditions.at).toLocaleDateString('en-US', { dateStyle: 'medium' })}` : 'Not accepted yet', website('terms', 'Terms of use'), website('privacy', 'Privacy policy')),
      accepted(from.settings) && switchFor(from, 'shareRecordings', 'Store my recordings', 'Lets J.A.R. Medical store your recordings from JAR hypo and the general model and their texts to improve recognition. Recordings sent while it is off are not stored.')),
    h('p', { class: 'soft' }, `Each recording and your dictionary words go over an encrypted connection to the J.A.R. Medical transcription service. Recordings from JAR hypo and the general model are stored only while “Store my recordings” is on. Nothing sent to JAR hyper is stored. To have stored recordings deleted, write to kontakt@jar-medical.tech.${seesApp ? ` The name of the app you dictate into stays on this ${device(from)}.` : ''}`),
    h('p', { class: 'soft footnote' }, 'Don’t dictate confidential information such as patient data.'),
  ];
}
