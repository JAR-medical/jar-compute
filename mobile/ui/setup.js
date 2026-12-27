/** First start on a phone: conditions, account, microphone, keyboard (iPhone) or button (Android), languages, first dictation. */
import { accepted } from '../../app/voice/conditions.mjs';
import { chooseLanguages, conditionsStep, languageSummary, signInForm } from '../../app/renderer/settings-parts.js';
import { $, h, icon, voice } from '../../app/renderer/ui.js';

let state = null;
let step = 0;
let steps = [];
let offState = () => {};
let onEnd = () => {};
let at = 'account';

/** Moves on, after the last step to the app. A step can refuse with `leave`. */
async function next() {
  const { leave } = steps[step];
  if (leave && !await leave()) return;
  if (step === steps.length - 1) return void finish();
  step++;
  draw();
}
const button = (label, onclick, dark = true) => h('button', { type: 'button', class: `btn${dark ? ' btn-dark' : ''}`, onclick }, label);
const ask = (kind) => () => voice.permission({ kind });
/** A row that turns green once it is done. */
const check = (ok, title, text, end) => h('div', { class: `ob-check${ok ? ' ok' : ''}` }, icon(ok ? 'check' : 'lock', 22),
  h('div', {}, h('strong', {}, title), h('span', { class: 'soft small' }, text)), !ok && end);
const numbered = (...items) => h('ol', { class: 'ob-list' }, items.map((item) => h('li', {}, item)));

const account = {
  ready: () => Boolean(state.account),
  body: () => [h('h1', {}, 'Write with your voice, in every app'),
    h('p', { class: 'soft' }, 'Tap, speak, done. JAR Auris types what you said wherever your cursor is.'),
    state.account ? check(true, 'You are signed in', state.account.email || 'with an API key') : signInForm(next),
    h('div', { class: 'privacy' }, icon('lock', 18), h('span', {}, 'Your recordings go to the J.A.R. Medical transcription service over an encrypted connection, under the conditions you accepted. Don’t dictate confidential information such as patient data.'))],
};

const microphone = {
  ready: () => state.permissions.microphone === 'granted',
  body: () => {
    const denied = state.permissions.microphone === 'denied';
    const granted = state.permissions.microphone === 'granted';
    return [h('h1', {}, 'Let it hear you'), h('p', { class: 'soft' }, 'The microphone is only on while you are dictating.'),
      check(granted, 'Microphone', granted ? 'Allowed' : denied ? 'Access is off. Turn it on in the settings of this app.' : 'Your phone asks you once.', button(denied ? 'Open settings' : 'Allow', ask('microphone')))];
  },
};

const keyboard = {
  ready: () => state.permissions.keyboard,
  body: () => [h('h1', {}, 'Add the JAR Auris keyboard'),
    h('p', { class: 'soft' }, 'It works in every app that has a text field.'),
    numbered('Open the settings of this app and tap Keyboards.', 'Turn on JAR Auris.', 'Turn on Allow Full Access and confirm.'),
    check(state.permissions.keyboard, 'Keyboard', state.permissions.keyboard ? 'Added' : 'Not added yet', button('Open settings', ask('keyboard'))),
    h('div', { class: 'privacy' }, icon('lock', 18), h('span', {}, 'iOS only lets keyboards use the microphone and the internet with Full Access. This keyboard sends your recordings and nothing else. What you type stays on this iPhone.'))],
};

const service = {
  ready: () => state.permissions.service,
  body: () => [h('h1', {}, 'Dictate in every app'),
    h('p', { class: 'soft' }, 'Next to every text field, JAR Auris shows a small microphone button. Android calls this an accessibility service.'),
    h('div', { class: 'privacy' }, icon('lock', 18), h('span', {}, 'The service notices when you are in a text field, reads the few characters around your cursor to place spaces correctly, and inserts your dictation. It also sees which app you are in, for your style and your history. All of this stays on your phone, and password fields are left alone.')),
    check(state.permissions.service, 'JAR Auris service', state.permissions.service ? 'On' : 'Tap “JAR Auris” in the list and turn it on.', button('Agree and open', ask('service'))),
    !state.permissions.service && h('details', { class: 'ob-help' }, h('summary', {}, 'Android says “Restricted setting”'),
      h('p', { class: 'soft' }, 'This happens when the app was not installed from an app store. Open the app info, tap ⋮ at the top right and choose “Allow restricted settings”. Then try again.'),
      button('Open app info', ask('app-info'), false))],
};

const languages = {
  body: () => [h('h1', {}, 'Which languages do you speak?'),
    h('p', { class: 'soft' }, 'Naming them makes recognition more reliable than guessing each time.'),
    h('div', { class: 'ob-check' }, icon('style', 22), h('div', {}, h('strong', {}, languageSummary(state.settings.languages))), button('Choose', () => chooseLanguages(state), false))],
};

const tryIt = {
  live: true, // must not be drawn again while the user is typing
  body: () => [h('h1', {}, 'Your first dictation'),
    state.platform === 'ios'
      ? numbered('Tap the text field.', 'Hold 🌐 and choose JAR Auris.', 'Tap the microphone, answer the message and tap ✓.')
      : numbered('Tap the text field.', 'Tap the round button at the edge of the screen and answer the message.', 'Tap ✓. You can also hold the button while you speak.'),
    h('div', { class: 'ob-chat' }, h('div', { class: 'bubble' }, 'Hey, how did the exercise go today?'),
      h('textarea', { class: 'area', 'aria-label': 'Your answer', placeholder: 'Your answer appears here' }))],
};

function footer() {
  const last = step === steps.length - 1;
  const ready = steps[step].ready?.() ?? true;
  $('setupFoot').replaceChildren(
    step ? h('button', { type: 'button', class: 'btn btn-text', onclick: () => { step--; draw(); } }, 'Back') : h('span'),
    ready ? button(last && !steps[step].leave ? 'Finish' : 'Continue', next)
      : steps[step].leave ? h('button', { type: 'button', class: 'btn btn-dark', disabled: true }, 'Continue')
      : h('button', { type: 'button', class: 'btn btn-text', onclick: next }, 'Later'));
}

function draw() {
  $('setup').replaceChildren(
    h('div', { class: 'ob-steps', role: 'progressbar', 'aria-valuenow': step + 1, 'aria-valuemax': steps.length, 'aria-label': 'Setup' }, steps.map((_, i) => h('span', { class: i <= step ? 'done' : '' }))),
    h('div', { class: 'ob-body' }, steps[step].body()),
    h('div', { class: 'ob-foot', id: 'setupFoot' }));
  $('setup').scrollTop = 0;
  footer();
}

/** Screen readers must not reach the pages behind the setup. */
function cover(on) {
  $('setup').hidden = !on;
  for (const id of ['sheet', 'recorder', 'tabs']) $(id).inert = on;
}

async function finish() {
  offState();
  if (at !== 'conditions') await voice.settings({ onboarded: true });
  cover(false);
  $('setup').replaceChildren();
  onEnd();
}

/** `from` skips to a step: 'system' is the keyboard or the accessibility service. 'conditions' asks for nothing else. */
export function startSetup(now, done, from = 'account') {
  state = now;
  at = from;
  onEnd = done;
  const system = state.platform === 'ios' ? keyboard : service;
  const conditions = conditionsStep(footer);
  steps = at === 'conditions' ? [conditions] : [...(accepted(state.settings) ? [] : [conditions]), account, microphone, system, languages, tryIt];
  step = at === 'system' && accepted(state.settings) ? steps.indexOf(system) : 0;
  cover(true);
  offState();
  offState = voice.on('state', (now) => {
    const relevant = (s) => JSON.stringify([s.account, s.permissions, s.settings.languages]);
    const changed = relevant(now) !== relevant(state);
    state = now;
    if (!changed) return;
    if (steps[step].live) footer(); else draw();
  });
  draw();
}
