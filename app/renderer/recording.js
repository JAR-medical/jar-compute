/** Turns a recording from a file into text, in pieces that are cut where the speaker pauses. */
import { RATE, toWav } from './audio.js';
import { confirmDialog, plural, voice } from './ui.js';

const PIECE = 110 * RATE; // samples
const SEARCH = 25 * RATE; // how far before the end of a piece to look for a pause
const WINDOW = Math.round(0.3 * RATE);
const MAX_MINUTES = 180;
const MAX_BYTES = 400 * 1024 * 1024;

/** Where to cut the samples: the quietest moment near the end of each piece. */
export function cuts(samples, { piece = PIECE, search = SEARCH, window = WINDOW } = {}) {
  const at = [0];
  while (samples.length - at.at(-1) > piece) {
    const end = at.at(-1) + piece;
    let best = end, least = Infinity;
    for (let from = end - search; from + window <= end; from += window / 2 | 0) {
      let sum = 0;
      for (let i = from; i < from + window; i += 4) sum += Math.abs(samples[i]);
      if (sum <= least) { least = sum; best = from + (window >> 1); }
    }
    at.push(best);
  }
  return [...at, samples.length];
}

async function decode(file) {
  if (file.size > MAX_BYTES) throw new Error('This file is too large. Recordings of up to 400 MB work.');
  let audio;
  try {
    audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
  } catch { throw new Error('This recording can’t be read. MP3, M4A, WAV, FLAC, Ogg and WebM work.'); }
  if (audio.duration < 0.3) throw new Error('This recording is empty.');
  if (audio.duration > MAX_MINUTES * 60) throw new Error('This recording is too long. Up to three hours work.');
  const samples = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const channel = audio.getChannelData(c);
    for (let i = 0; i < samples.length; i++) samples[i] += channel[i] / audio.numberOfChannels;
  }
  return samples;
}

/** onText gets each piece as soon as it is ready. Throws an error the user can read. False if they decided against it. */
export async function transcribeFile(file, { signal, allowance, onProgress, onText }) {
  const samples = await decode(file);
  const minutes = Math.max(1, Math.round(samples.length / RATE / 60));
  const left = Number.isFinite(allowance?.remainingSeconds) ? Math.floor(allowance.remainingSeconds / 60) : null;
  if (left !== null && samples.length / RATE > allowance.remainingSeconds && !await confirmDialog({
    title: 'This may not be enough', text: `The recording is ${plural(minutes, 'minute')} long, and you have ${plural(left, 'included minute')} left. After that, your credits are used. Without credits, the text stops there.`, confirm: 'Start anyway',
  })) return false;
  const at = cuts(samples);
  let found = false;
  for (let i = 0; i < at.length - 1; i++) {
    if (signal.aborted) throw new Error('Stopped.');
    onProgress(i, at.length - 1);
    const piece = samples.subarray(at[i], at[i + 1]);
    if (piece.length < RATE / 5) continue;
    const r = await voice.transcribe({ wav: toWav([piece]), ms: Math.round((piece.length / RATE) * 1000) });
    if (!r.ok) throw new Error(r.error);
    if (r.value) { found = true; await onText(r.value); }
  }
  onProgress(at.length - 1, at.length - 1);
  if (!found) throw new Error('No speech was found in this recording.');
  return true;
}
