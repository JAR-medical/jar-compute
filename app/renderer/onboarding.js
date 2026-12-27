/** First start: conditions, account, permissions, microphone, shortcut, languages, first dictation. */
import { accepted } from '../voice/conditions.mjs';
import { chooseLanguages, conditionsStep, languageSummary, signInForm } from './settings-parts.js';
import { changeShortcut, desktopShortcuts, fnNotice, microphonePicker } from './settings.js';
import { $, h, icon, keycaps, toggle, voice } from './ui.js';

let state = null;
let steps = [];
let step = 0;
let cleanup = () => {};
let heard = false;
let launchAtLogin = true;

/** Moves on, after the last step to the app. A step can refuse with `leave`. */
async function next() {
  const { leave } = steps[step];
  if (leave && !await leave()) return;
  if (step === steps.length - 1) return void finish();
  step++;
  draw();
}
const card = (...content) => h('div', { class: 'ob-card' }, content);
const demoPill = () => {
  const pill = h('div', { class: 'demo-pill', 'aria-hidden': 'true' }, [5, 11, 17, 9, 20, 14, 7, 12, 6].map((n) => { const i = h('i'); i.style.height = `${n}px`; return i; }));
  return pill;
};
const mainKey = () => (state.shortcuts.ptt.keys ? 'ptt' : 'hands');
const noKeys = () => state.wayland && !state.permissions.keys; // the desktop has no shortcuts for apps

/** A permission row that turns green once access is there. */
const check = (ok, title, text, button) => h('div', { class: `ob-check${ok ? ' ok' : ''}` }, icon(ok ? 'check' : 'lock', 22),
  h('div', {}, h('strong', {}, title), h('span', { class: 'soft small' }, text)), !ok && button);

const STEPS = [
  { name: 'Account',
    body: () => [h('h1', {}, 'Write with your voice, in every app'),
      h('p', { class: 'soft' }, 'Hold a key, speak, let go. JAR Auris types what you said wherever your cursor is.'),
      state.account ? h('div', { class: 'ob-check ok' }, icon('check', 22), h('div', {}, h('strong', {}, 'You are signed in'), h('span', { class: 'soft small' }, state.account.email || 'with an API key'))) : signInForm(next),
      h('div', { class: 'privacy' }, icon('lock', 18), h('span', {}, 'Your recordings go to the J.A.R. Medical transcription service over an encrypted connection, under the conditions you accepted. Don’t dictate confidential information such as patient data.'))],
    side: () => card(h('div', { class: 'bubble' }, 'Can you send me the plan for tomorrow?'), h('div', { class: 'bubble' }, h('strong', {}, 'Sure, it’s attached. We start at nine in front of the main entrance.')), demoPill()),
    skip: () => !state.account && 'Set up later' },

  { name: 'Permissions',
    ready: () => ['granted', 'unknown'].includes(state.permissions.microphone),
    body: () => {
      const p = state.permissions;
      const mac = state.platform === 'darwin';
      const allow = (kind, open) => h('button', { type: 'button', class: 'btn btn-dark', onclick: () => voice.permission({ kind, open }) }, 'Allow');
      return [h('h1', {}, mac ? 'Two permissions to get started' : state.wayland ? 'Allow it on your desktop' : 'Let it hear you'),
        check(p.microphone === 'granted', 'Microphone', 'Only on while you are dictating.', allow('microphone', p.microphone !== 'not-determined')),
        mac && check(p.access, 'Accessibility', 'Types the text for you. Without it, the text is only copied. Switch JAR Auris on in the list. If it isn’t there, quit System Settings and press Allow again.', allow('access')),
        mac && p.access && p.clipboard === false && check(false, 'Clipboard', 'Lets the app put back what you had copied. Optional.', allow('clipboard')),
        state.wayland && p.keys && check(p.bound, 'Shortcuts', 'Your desktop may show them once for you to confirm.', allow('shortcuts')),
        state.wayland && p.paste && check(p.access, 'Insert text', 'Your desktop asks whether the app may use the keyboard. It only presses the paste keys.', allow('access'))];
    },
    side: () => card(h('h2', {}, 'Your typing stays private'), h('p', { class: 'soft' }, 'The app only looks for your shortcuts. Other keys are never stored or sent.')),
    skip: () => 'Skip' },

  { name: 'Microphone',
    ready: () => heard,
    body: () => {
      const error = h('p', { class: 'error', role: 'alert' });
      const hint = h('p', { class: 'soft' }, 'Say something. The bars should move.');
      heard = false;
      let loud = 0;
      const picker = microphonePicker(state, {
        onError: (m) => { error.textContent = m; },
        onLevel: (l) => { if (l > 0.012 && ++loud === 12) { heard = true; hint.textContent = 'That works.'; footer(); } },
      });
      cleanup = () => picker.close();
      return [h('h1', {}, 'Is this the right microphone?'), hint, h('div', { class: 'field' }, picker.bars, h('span', {}, 'Microphone'), picker.select), error];
    },
    side: () => card(h('h2', {}, 'Tip'), h('p', { class: 'soft' }, 'The microphone built into your computer usually works better than Bluetooth headphones, which reduce sound quality while recording.')),
    skip: () => 'Skip' },

  { name: 'Shortcut',
    body: () => {
      if (noKeys()) return [h('h1', {}, 'Set up a shortcut'), desktopShortcuts(state)];
      const labels = state.shortcuts[mainKey()].labels;
      const keys = h('div', { class: 'big-keys' }, labels.map((l) => h('kbd', {}, l)));
      const off = voice.on('key', ({ id, down }) => { if (id === mainKey()) keys.classList.toggle('down', down); });
      cleanup = off;
      requestAnimationFrame(() => $('obSide')?.replaceChildren(card(keys, h('p', { class: 'soft small', id: 'obKeyHint' }, 'Press your shortcut. It should light up.'))));
      return [h('h1', {}, state.shortcuts.ptt.keys ? 'Hold this key to dictate' : 'Press this to dictate'),
        h('p', { class: 'soft' }, state.shortcuts.ptt.keys ? ['Tap it twice, or press ', keycaps(state.shortcuts.hands.labels), ', to keep recording without holding it.'] : 'Press it once to start and once more to stop.'),
        fnNotice(state),
        desktopShortcuts(state) || h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => changeShortcut(state, mainKey(), 'Your dictation shortcut') }, 'Use another key'))];
    },
    side: () => (noKeys() ? card(h('h2', {}, 'Or click the bar'), h('p', { class: 'soft' }, 'It sits at the bottom of the screen. Click it, speak, then click it again.')) : card()) },

  { name: 'Languages',
    body: () => [h('h1', {}, 'Which languages do you speak?'),
      h('p', { class: 'soft' }, 'Naming them makes recognition more reliable than guessing each time.'),
      h('div', { class: 'ob-check' }, icon('style', 22), h('div', {}, h('strong', {}, languageSummary(state.settings.languages))),
        h('button', { type: 'button', class: 'btn', onclick: () => chooseLanguages(state) }, 'Choose'))],
    side: () => card(h('h2', {}, 'You can mix'), h('p', { class: 'soft' }, 'Choose several and switch between dictations. Each recording is written in the language you spoke.')) },

  { name: 'Try it',
    body: () => {
      cleanup = () => voice.practice({ on: false });
      void voice.practice({ on: true });
      return [h('h1', {}, 'Your first dictation'),
        h('p', { class: 'soft' }, state.account ? noKeys() ? 'Click into the text field, then use your shortcut or the bar at the bottom of the screen, and answer the message.' : ['Click into the text field, ', state.shortcuts.ptt.keys ? 'hold ' : 'press ', keycaps(state.shortcuts[mainKey()].labels), ' and answer the message.'] : 'Sign in first to try it. You can also do that later in Settings.'),
        h('div', { class: 'ob-check' }, icon('system', 22), h('div', {}, h('strong', {}, 'Open at login'), h('span', { class: 'soft small' }, 'So the shortcut always works.')),
          toggle('Open at login', launchAtLogin, (on) => { launchAtLogin = on; }))];
    },
    side: () => card(h('div', { class: 'bubble' }, 'Hey, how did the exercise go today?'), h('textarea', { class: 'area', id: 'obTry', 'aria-label': 'Your answer', placeholder: 'Your answer appears here' })) },
];

const foot = (current) => { const [quiet, main] = current.foot(next); return [h('span'), h('div', { class: 'row' }, quiet, main)]; };

function footer() {
  const last = step === steps.length - 1;
  const current = steps[step];
  const ready = current.ready?.() ?? true;
  const skip = current.skip?.();
  if (current.foot) return void $('obFoot').replaceChildren(...foot(current));
  const needsAccount = current.name === 'Account' && !state.account;
  $('obFoot').replaceChildren(
    step ? h('button', { type: 'button', class: 'btn btn-text', onclick: () => { step--; draw(); } }, 'Back') : h('span'),
    h('div', { class: 'row' },
      !ready && skip && h('button', { type: 'button', class: 'btn btn-text', onclick: next }, skip),
      needsAccount ? h('button', { type: 'button', class: 'btn btn-text', onclick: next }, skip)
        : h('button', { type: 'button', class: 'btn btn-dark', disabled: !ready, onclick: next }, last ? 'Finish' : 'Continue')));
}

function draw() {
  cleanup();
  cleanup = () => {};
  $('onboarding').replaceChildren(
    h('div', { class: 'ob-main' },
      h('div', { class: 'ob-steps' }, steps.map((s, i) => h('span', { class: i <= step ? 'done' : '' }, s.name))),
      h('div', { class: 'ob-body' }, steps[step].body()),
      h('div', { class: 'ob-foot', id: 'obFoot' })),
    h('div', { class: 'ob-side', id: 'obSide' }, steps[step].side()));
  footer();
  $('obTry')?.focus();
}

let onlyConditions = false;
let offState = () => {};
async function finish() {
  cleanup();
  offState();
  if (!onlyConditions) await voice.settings({ onboarded: true, launchAtLogin });
  $('onboarding').hidden = true;
  $('onboarding').replaceChildren();
}

/** `only` asks somebody who already uses the app for nothing but the conditions. */
export function startOnboarding(from, { only = false } = {}) {
  state = from;
  onlyConditions = only;
  const conditions = { ...conditionsStep(from, draw), side: () => card(h('h2', {}, 'Why we store them'), h('p', { class: 'soft' }, 'Real recordings show us which words the recognition gets wrong. That is how it gets better.')) };
  steps = only ? [conditions] : accepted(from.settings) ? STEPS : [conditions, ...STEPS];
  step = 0;
  if (from.settings.onboarded) launchAtLogin = from.settings.launchAtLogin;
  $('onboarding').hidden = false;
  offState();
  offState = voice.on('state', (now) => {
    const relevant = (s) => JSON.stringify([s.account, s.permissions, s.shortcuts, s.settings.languages]);
    const changed = relevant(now) !== relevant(state);
    state = now;
    // The microphone and practice steps hold live input, so they only refresh their buttons.
    if (!changed) return;
    if (['Microphone', 'Try it'].includes(steps[step].name)) footer(); else draw();
  });
  draw();
}
