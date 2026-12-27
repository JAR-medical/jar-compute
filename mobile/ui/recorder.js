/** The dictation button of the app, its messages, and writing into the app's own text fields. */
import { Meter } from '../../app/renderer/audio.js';
import { notes } from '../../app/renderer/pages.js';
import { $, h, hideToast, icon, voice } from '../../app/renderer/ui.js';

const ACTIONS = { undo: 'Undo', retry: 'Retry', account: 'Sign in', conditions: 'Open', microphone: 'Microphone' };
let phase = 'idle';
let startedAt = 0;
let clock = 0;
let noticeTimer = 0;
let field = null; // where the text goes

const isField = (el) => !el.readOnly && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && ['text', 'search', ''].includes(el.type)));
document.addEventListener('focusin', (e) => { if (isField(e.target)) field = e.target; });
/** The text used last, or the open note. On the list of notes, a new one. One-line fields, like a title, only while they are in use. */
async function target() {
  if (field?.isConnected && field.offsetParent && !field.readOnly && (field instanceof HTMLTextAreaElement || field === document.activeElement)) return field;
  const page = $('page-notes');
  if (page.hidden) return null;
  if (page.dataset.view === 'list') await notes.view.create();
  const note = page.querySelector('.editor textarea');
  return note.readOnly ? null : note;
}

const ANSWERS = {
  async cursor() {
    const el = await target();
    return el && { before: el.value.slice(Math.max(0, el.selectionStart - 20), el.selectionStart), after: el.value.slice(el.selectionEnd, el.selectionEnd + 1) };
  },
  async insert({ text, pressEnter }) {
    const el = await target();
    if (!el) return { pasted: false };
    el.setRangeText(text + (pressEnter && el instanceof HTMLTextAreaElement ? '\n' : ''), el.selectionStart, el.selectionEnd, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.scrollTop = el.scrollHeight;
    return { pasted: true };
  },
};

export function hideNotice() {
  clearTimeout(noticeTimer);
  $('notice').hidden = true;
}

function showNotice(notice, open) {
  const label = ACTIONS[notice.action];
  const act = () => {
    hideNotice();
    if (notice.action === 'account' || notice.action === 'conditions' || notice.action === 'microphone') open(notice.action);
    else void voice.dictate({ action: notice.action, id: notice.id });
  };
  $('notice').replaceChildren(h('span', {}, notice.text), label ? h('button', { type: 'button', class: 'btn', onclick: act }, label) : '',
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: hideNotice }, icon('close', 16)));
  $('notice').hidden = false;
  hideToast(); // it has the same place
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(hideNotice, notice.ttl);
}

/** open(name) shows the page that solves a problem, changed() runs after every change of the phase. */
export function setUpRecorder(open, changed) {
  const act = (action) => () => voice.dictate({ action });
  const bars = h('span', { class: 'rec-bars', 'aria-hidden': 'true' }, Array.from({ length: 15 }, () => h('i')));
  const time = h('span', { class: 'rec-time', role: 'timer' });
  const meter = new Meter(bars.children, { min: 4, max: 26 });
  const buttons = [
    h('button', { type: 'button', class: 'rec-start', onclick: act('toggle') }, icon('mic', 21), 'Dictate'),
    h('button', { type: 'button', class: 'rec-cancel', 'aria-label': 'Cancel', onclick: act('cancel') }, icon('close', 18)),
    bars, time,
    h('button', { type: 'button', class: 'rec-finish', 'aria-label': 'Finish', onclick: act('finish') }, icon('check', 20)),
  ];
  $('recorder').append(...buttons);
  // Keep the keyboard open and the cursor where it is.
  $('recorder').addEventListener('pointerdown', (e) => e.preventDefault());
  $('recorder').addEventListener('mousedown', (e) => e.preventDefault());

  const tick = () => {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  function show(state) {
    if (state.phase !== 'idle' && phase === 'idle') hideNotice(); // it was about the dictation before
    if (state.phase === 'recording' && phase !== 'recording') {
      startedAt = Date.now();
      meter.start();
      clock = setInterval(tick, 250);
      tick();
    } else if (state.phase !== 'recording' && phase === 'recording') {
      meter.stop();
      clearInterval(clock);
    }
    phase = state.phase;
    $('recorder').dataset.phase = phase;
    changed();
  }
  voice.on('dictation', show);
  voice.on('level', (level) => meter.push(level));
  voice.on('notice', (notice) => showNotice(notice, open));
  voice.on('ask', async ({ id, name, arg }) => voice.answer({ id, value: await ANSWERS[name](arg) }));
  return show;
}
