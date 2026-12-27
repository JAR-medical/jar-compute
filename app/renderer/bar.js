import { Meter, Recorder } from './audio.js';

const $ = (id) => document.getElementById(id);
const pill = $('pill'), tip = $('tip'), toast = $('toast');
let state = { phase: 'idle', mode: null, labels: [], hold: true, sounds: true };
let toastTimer = 0;
let notice = null;

// ---- Sounds: short synthesized tones, no audio files ----------------------------

let speaker = null;
function tone(notes) {
  if (!state.sounds) return;
  speaker ??= new AudioContext();
  void speaker.resume();
  const t0 = speaker.currentTime + 0.01;
  notes.forEach(([freq, at, length, volume = 0.07]) => {
    const osc = speaker.createOscillator(), gain = speaker.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t0 + at);
    gain.gain.linearRampToValueAtTime(volume, t0 + at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + length);
    osc.connect(gain).connect(speaker.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + length + 0.02);
  });
}
const SOUNDS = {
  start: [[660, 0, 0.09], [990, 0.07, 0.14]],
  stop: [[880, 0, 0.08], [587, 0.06, 0.12]],
  cancel: [[440, 0, 0.12]],
  error: [[330, 0, 0.12], [262, 0.11, 0.18]],
};

// ---- Recording --------------------------------------------------------------------

const meter = new Meter($('bars').children);
const recorder = new Recorder({ onLevel: (level) => meter.push(level) });
let busy = Promise.resolve();
let liveId = null;

window.dictationBar.onRecord(({ key, cmd, id, microphone }) => {
  // One recording at a time: a new start waits until the previous stop is finished.
  busy = busy.then(async () => {
    try {
      let result = null;
      if (cmd === 'start') {
        await recorder.start(microphone);
        liveId = id;
        if (state.phase === 'recording') tone(SOUNDS.start);
      } else if (liveId === id) {
        liveId = null;
        if (cmd === 'stop') result = await recorder.stop();
        else recorder.close();
      }
      window.dictationBar.reply({ key, result });
    } catch (err) {
      recorder.close();
      window.dictationBar.reply({ key, error: err.message });
    }
  });
});

// ---- Display -----------------------------------------------------------------------

const keys = (labels) => labels.map((l) => Object.assign(document.createElement('kbd'), { textContent: l }));

window.dictationBar.onState((next) => {
  const was = state;
  state = next;
  pill.dataset.phase = next.phase;
  pill.dataset.mode = next.mode || '';
  pill.setAttribute('aria-label', next.phase === 'recording' ? 'Dictating' : next.phase === 'processing' ? 'Transcribing' : 'Start dictating');
  if (next.phase === 'recording') {
    meter.start();
    if (was.phase !== 'recording') hideToast();
  } else {
    meter.stop();
    if (was.phase === 'recording' && next.phase === 'processing') tone(SOUNDS.stop);
  }
  if (next.phase !== 'idle') setHover(false);
  layout();
});

function hideToast() {
  clearTimeout(toastTimer);
  toast.hidden = true;
  notice = null;
  layout();
}

const ACTIONS = { undo: 'Undo', retry: 'Retry', account: 'Sign in', conditions: 'Open', microphone: 'Microphone' };
window.dictationBar.onNotice((n) => {
  notice = n;
  const text = $('toastText');
  if (n.text === 'hold-hint') {
    text.replaceChildren('Hold', ...keys(state.labels), 'to dictate, or tap twice for hands-free');
  } else text.textContent = n.text;
  $('toastAction').hidden = !ACTIONS[n.action];
  $('toastAction').textContent = ACTIONS[n.action] || '';
  toast.hidden = false;
  setHover(false);
  if (n.sound) tone(SOUNDS[n.sound] || SOUNDS.error);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, n.ttl);
  layout();
});

$('toastAction').addEventListener('click', () => {
  window.dictationBar.action(notice.action, notice.id);
  hideToast();
});
$('toastClose').addEventListener('click', hideToast);
$('cancel').addEventListener('click', (e) => { e.stopPropagation(); window.dictationBar.action('cancel'); });
$('finish').addEventListener('click', (e) => { e.stopPropagation(); window.dictationBar.action('finish'); });
pill.addEventListener('click', () => { if (state.phase === 'idle') window.dictationBar.action('toggle'); });

// ---- Mouse: the window only catches clicks on the pill and on messages ---------------

function setHover(on) {
  pill.classList.toggle('hover', on);
  if (on) tip.replaceChildren('Click', ...(state.labels.length ? [state.hold ? 'or hold' : 'or press', ...keys(state.labels)] : []), 'to dictate');
  tip.classList.toggle('show', on && toast.hidden);
}

let over = false;
function track(target) {
  const inside = target instanceof Element && Boolean(target.closest('#pill, #toast'));
  if (inside !== over) {
    over = inside;
    window.dictationBar.hit(over);
  }
  setHover(inside && state.phase === 'idle' && Boolean(target.closest('#pill')));
}
document.addEventListener('mousemove', (e) => track(e.target));
document.addEventListener('mouseleave', () => track(null));

function layout() {
  // Used on Linux, where the window is cut to these shapes. The pill gets room for its hover size.
  requestAnimationFrame(() => {
    const rects = [];
    const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight;
    const wide = state.phase === 'idle' ? 84 : 140;
    rects.push({ x: Math.round((w - wide) / 2), y: h - 40, width: wide, height: 40 });
    if (!toast.hidden) {
      const r = toast.getBoundingClientRect();
      rects.push({ x: Math.floor(r.x) - 1, y: Math.floor(r.y) - 1, width: Math.ceil(r.width) + 2, height: Math.ceil(r.height) + 2 });
    }
    window.dictationBar.layout(rects);
  });
}
layout();
