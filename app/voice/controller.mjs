import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import { categorizeApp } from './apps.mjs';
import { accepted } from './conditions.mjs';
import { isChosen, isGermanOnly, modelLanguage } from './speech.mjs';
import { buildPrompt, isUnspaced, processTranscript } from './text.mjs';

export const TAP_MS = 280; // shorter holds count as a tap
export const DOUBLE_TAP_MS = 420; // two taps within this time start hands-free mode
export const MAX_RECORDING_MS = 10 * 60 * 1000; // stays below the server's 32 MB upload limit
const WARN_BEFORE_MS = 60 * 1000;
const UNDO_MS = 6000;
const WARM_DELAY_MS = 180; // skip short taps and other shortcuts (e.g. Fn+Arrow)
const CONDITIONS_FIRST = 'Open JAR Auris and accept the conditions first.';
const SILENCE = 0.0025; // loudest 32 ms window, full scale = 1

/**
 * Dictation state machine: shortcut events in, inserted text out.
 *
 * recorder: { start(id): Promise, stop(id): Promise<{wav, durationMs, peak}>, discard(id), forget?(id) }
 *           forget: a finished recording isn't needed any more (phones keep it in a file)
 * insert:   async ({ text, pressEnter, app }) => ({ pasted: boolean })
 * getApp:   async () => ({ id, name })
 * signedIn: () => false if a recording couldn't be sent anyway
 *
 * Emits 'state' ({ phase, mode, startedAt, processing }) and 'notice' ({ kind, text, action, ttl, sound }).
 */
export class DictationController extends EventEmitter {
  constructor({ store, api, recorder, insert, getApp, signedIn = () => true, now = Date.now, maxRecordingMs = MAX_RECORDING_MS }) {
    super();
    Object.assign(this, { store, api, recorder, insert, getApp, signedIn, now, maxRecordingMs });
    this.rec = null; // the live recording
    this.processing = 0;
    this.queue = Promise.resolve(); // keeps inserts in the order they were spoken
    this.lastTapAt = -Infinity;
    this.endedByPtt = false; // the hold key is still down after it ended a hands-free recording
    this.cancelled = null; // { rec, audio, timer } while Undo is offered
    this.last = null; // { id, text }, with the text only while history is off
    this.unsaved = null; // failed audio when history is off
    this.requests = new Set(); // AbortController of each transcription on its way
  }

  getState() {
    return {
      phase: this.rec ? 'recording' : this.processing ? 'processing' : 'idle',
      mode: this.rec?.mode || null,
      startedAt: this.rec?.startedAt || null,
      processing: this.processing,
    };
  }

  _changed() { this.emit('state', this.getState()); }
  _notice(notice) { this.emit('notice', { ttl: 4000, ...notice }); }

  // ---- Shortcut events ---------------------------------------------------------

  handle({ ev, id }) {
    if (ev === 'other') {
      // Fn+Arrow and similar: the user meant another shortcut, not dictation.
      clearTimeout(this.tapTimer);
      if (this.rec?.mode === 'hold' && this.now() - this.rec.startedAt < 700) this._discard();
      return;
    }
    if (ev === 'down' && id === 'ptt') return this._pttDown();
    if (ev === 'up' && id === 'ptt') return this._pttUp();
    // The hands-free shortcut usually contains the hold key, which has then already ended the recording.
    if (ev === 'down' && id === 'hands') return this.endedByPtt ? undefined : this.toggleHands();
    if (ev === 'down' && id === 'cancel') return this.cancel();
  }

  _pttDown() {
    this.endedByPtt = this.rec?.mode === 'hands';
    if (this.rec) return this.endedByPtt ? this.finish() : undefined;
    const doubleTap = this.now() - this.lastTapAt < DOUBLE_TAP_MS;
    this.lastTapAt = -Infinity;
    clearTimeout(this.tapTimer);
    if (!doubleTap && !this._ready()) {
      this.tapTimer = setTimeout(() => this._notReady(), TAP_MS); // other shortcuts with this key stay quiet
      return undefined;
    }
    return this.begin(doubleTap ? 'hands' : 'hold');
  }

  _pttUp() {
    this.endedByPtt = false;
    clearTimeout(this.tapTimer);
    if (this.rec?.mode !== 'hold') return;
    if (this.now() - this.rec.startedAt >= TAP_MS) return this.finish();
    this._discard();
    this.lastTapAt = this.now();
    this.tapTimer = setTimeout(() => this._notice({ kind: 'hint', text: 'hold-hint' }), DOUBLE_TAP_MS);
  }

  /** Hands-free shortcut and dictation bar click: start, lock a held recording, or finish. */
  toggleHands() {
    if (!this.rec) return this.begin('hands');
    if (this.rec.mode === 'hold') {
      this.rec.mode = 'hands';
      return this._changed();
    }
    return this.finish();
  }

  // ---- Recording -----------------------------------------------------------------

  begin(mode) {
    if (this.rec) return;
    clearTimeout(this.tapTimer);
    if (!this._ready()) return this._notReady();
    this._dropCancelled();
    const rec = { id: crypto.randomUUID(), mode, startedAt: this.now(), timers: [] };
    this.rec = rec;
    rec.app = Promise.resolve().then(() => this.getApp()).catch(() => ({ id: '', name: '' }));
    rec.ready = Promise.resolve().then(() => this.recorder.start(rec.id));
    rec.ready.catch((err) => {
      if (this.rec !== rec) return;
      this._end();
      this._microphoneFailed(err);
    });
    rec.timers.push(
      setTimeout(() => this._notice({ kind: 'hint', text: 'One minute left in this recording.' }), Math.max(0, this.maxRecordingMs - WARN_BEFORE_MS)),
      setTimeout(() => { if (this.rec === rec) this.finish(); }, this.maxRecordingMs),
    );
    if (this.api?.warm && !isGermanOnly(this.store.settings.model)) { // German-only models aren't warmed via Whisper warmup
      if (mode === 'hands') Promise.resolve().then(() => this.api.warm()).catch(() => {});
      else rec.timers.push(setTimeout(() => { if (this.rec === rec) Promise.resolve(this.api.warm()).catch(() => {}); }, WARM_DELAY_MS));
    }
    this._changed();
  }

  _ready() { return this.signedIn() && accepted(this.store.settings); }
  _notReady() {
    const [text, action] = this.signedIn() ? [CONDITIONS_FIRST, 'conditions'] : ['Sign in to start dictating.', 'account'];
    this._notice({ kind: 'error', text, action, sound: 'error', ttl: 8000 });
  }

  _microphoneFailed(err) {
    this._notice({ kind: 'error', text: err.message || 'The microphone could not be started.', action: 'microphone', sound: 'error', ttl: 8000 });
  }

  _end() {
    const rec = this.rec;
    this.rec = null;
    for (const t of rec?.timers || []) clearTimeout(t);
    this._changed();
    return rec;
  }

  _stop(rec) {
    return rec.ready.then(() => this.recorder.stop(rec.id));
  }

  _discard() {
    const rec = this._end();
    if (rec) rec.ready.then(() => this.recorder.discard(rec.id)).catch(() => {});
  }

  finish() {
    if (!this.rec) return this.queue;
    const rec = this._end();
    rec.stopped = this._stop(rec);
    return this._submit(rec);
  }

  cancel() {
    if (!this.rec) return;
    const rec = this._end();
    rec.stopped = this._stop(rec);
    rec.stopped.catch(() => {});
    this.cancelled = { rec, timer: setTimeout(() => this._dropCancelled(), UNDO_MS) };
    this._notice({ kind: 'cancelled', text: 'Dictation cancelled', action: 'undo', ttl: UNDO_MS, sound: 'cancel' });
  }

  _dropCancelled() {
    if (!this.cancelled) return;
    const { rec, timer } = this.cancelled;
    clearTimeout(timer);
    this.cancelled = null;
    rec.stopped.then(() => this.recorder.forget?.(rec.id)).catch(() => {});
  }

  undoCancel() {
    if (!this.cancelled) return this.queue;
    const { rec, timer } = this.cancelled;
    clearTimeout(timer);
    this.cancelled = null;
    return this._submit(rec);
  }

  // ---- Transcription ----------------------------------------------------------------

  _submit(rec) {
    this.processing++;
    this._changed();
    const work = this._process(rec);
    this.queue = this.queue.then(async () => {
      try {
        const result = await work;
        if (result?.text || result?.pressEnter) await this._deliver(result);
      } catch (err) {
        this._notice({ kind: 'error', text: err.message || 'Dictation failed.', sound: 'error' });
      } finally {
        this.processing--;
        this._changed();
      }
    });
    return this.queue;
  }

  async _process(rec) {
    let audio;
    try {
      audio = await rec.stopped;
    } catch (err) {
      this._microphoneFailed(err); // it failed after the user had already let go
      return null;
    }
    if (audio.durationMs < 250 || audio.peak < SILENCE) {
      this.recorder.forget?.(rec.id);
      this._notice({ kind: 'error', text: 'No speech detected. Check your microphone.', action: 'microphone', sound: 'error' });
      return null;
    }
    const app = await rec.app;
    const entry = { id: rec.id, at: rec.startedAt, ms: audio.durationMs, app, category: categorizeApp(app) };
    return this._transcribe(entry, audio.wav);
  }

  /** Stops waiting for transcriptions. The recordings stay in History, so they can be sent again. */
  giveUp() { for (const request of this.requests) request.abort(); }

  /** Asks the service what was said. The user decides whether it may store the recording. */
  async _request(wav, prompt, signal) {
    const { settings } = this.store;
    if (!accepted(settings)) throw new Error(CONDITIONS_FIRST);
    if (isChosen(settings.model)) return this.api.transcribe({ wav, model: settings.model, language: modelLanguage(settings), signal });
    if (isGermanOnly(settings.model)) return this.api.transcribe({ wav, model: settings.model, language: modelLanguage(settings), keep: settings.shareRecordings, signal });
    const allowed = settings.languages;
    const r = await this.api.transcribe({ wav, prompt, language: allowed.length === 1 ? allowed[0] : '', keep: settings.shareRecordings, signal });
    // The model guessed a language the user doesn't speak. Ask again with their first choice.
    if (allowed.length > 1 && r.language && !allowed.includes(r.language)) return this.api.transcribe({ wav, prompt, language: allowed[0], keep: settings.shareRecordings, signal });
    return r;
  }

  _text(r, style, prompt, snippets) {
    const { settings, data } = this.store;
    const { removeFillers, layoutCommands, pressEnterCommand } = settings;
    return processTranscript(r.text, { language: r.language || settings.languages[0] || '', dictionary: data.dictionary, snippets, style, prompt, removeFillers, layoutCommands, pressEnterCommand });
  }

  /** The text of one piece of a recording that the user opened. It is counted, but not kept in the history. */
  async transcribePiece(wav, ms, signal) {
    const prompt = buildPrompt(this.store.data.dictionary);
    const r = await this._request(wav, prompt, signal);
    this.store.countRequest({ backend: r.backend, audioMs: r.durationMs || ms, latencyMs: r.latencyMs, allowance: r.allowance });
    return this._text(r, 'formal', prompt, []).text;
  }

  async _transcribe(entry, wav) {
    const { settings, data } = this.store;
    const prompt = buildPrompt(data.dictionary);
    const request = new AbortController();
    const { signal } = request;
    this.requests.add(request);
    let r;
    try {
      r = await this._request(wav, prompt, signal);
    } catch (failure) {
      const err = signal.aborted ? new Error('Stopped before the text was ready.') : failure;
      if (err.allowance) this.store.setAllowance(err.allowance);
      if (settings.retention === 'never') {
        if (this.unsaved && this.unsaved.entry.id !== entry.id) this.recorder.forget?.(this.unsaved.entry.id);
        this.unsaved = { entry, wav };
      } else this.store.keepAudio(entry.id, wav);
      this.store.record({ ...entry, status: 'failed', text: '', error: err.message });
      this.emit('history');
      const account = err.code === 'no-key' || err.code === 'bad-key';
      const action = account ? 'account' : err.code === 'quota' ? null : 'retry';
      this._notice({ kind: 'error', text: err.message, action, id: entry.id, sound: 'error', ttl: 10000 });
      return null;
    } finally {
      this.requests.delete(request);
    }
    this.store.dropAudio(entry.id);
    this.recorder.forget?.(entry.id);
    if (this.unsaved?.entry.id === entry.id) this.unsaved = null;
    this.store.countRequest({ backend: r.backend, audioMs: r.durationMs || entry.ms, latencyMs: r.latencyMs, allowance: r.allowance });

    const styleKey = entry.category === 'documents' ? 'other' : entry.category;
    const out = this._text(r, this.store.styleFor(styleKey), prompt, data.snippets);
    if (!out.text) {
      if (this.store.find(entry.id)) this.store.deleteEntry(entry.id);
      this.emit('history');
      if (!out.pressEnter) this._notice({ kind: 'error', text: 'No speech detected.', sound: 'error' });
      return out.pressEnter ? { text: '', pressEnter: true, app: entry.app } : null;
    }
    this.store.record({
      ...entry, status: 'ok', text: out.text, raw: r.text.trim(), words: out.words, language: r.language, backend: r.backend, latencyMs: r.latencyMs,
    });
    this.store.countDictation({ at: entry.at, words: out.words, ms: entry.ms, fixes: out.fixes, app: entry.app, category: entry.category });
    this.last = { id: entry.id, text: settings.retention === 'never' ? out.text : '' };
    this.emit('history');
    return { text: out.text, pressEnter: out.pressEnter, app: entry.app };
  }

  async _deliver({ text, pressEnter, app }) {
    const space = text && this.store.settings.trailingSpace && !pressEnter && !/\s$/.test(text) && !isUnspaced(text);
    const spaced = space ? `${text} ` : text;
    const { pasted, reason } = await this.insert({ text: spaced, pressEnter, app });
    if (!pasted) this._notice({ kind: 'copied', text: reason || 'Copied to your clipboard.', ttl: 6000 });
  }

  pasteLast() {
    // History decides while it is on, so a text that was deleted or corrected there is never pasted.
    const done = this.store.history.filter((e) => e.status === 'ok');
    const text = this.last?.text || (done.find((e) => e.id === this.last?.id) || done[0])?.text;
    if (!text) return this._notice({ kind: 'hint', text: 'Nothing dictated yet.' });
    this.queue = this.queue
      .then(async () => this._deliver({ text, app: await this.getApp().catch(() => null) }))
      .catch((err) => this._notice({ kind: 'error', text: err.message }));
    return this.queue;
  }

  /** Sends a failed recording again. `insert` pastes the result at the cursor, otherwise it only updates History. */
  retry(id, { insert = false } = {}) {
    if (!accepted(this.store.settings)) { this._notReady(); return this.queue; }
    const memory = this.unsaved?.entry.id === id ? this.unsaved : null;
    const entry = memory?.entry || this.store.find(id);
    const wav = memory?.wav || (entry && this.store.readAudio(id));
    if (!entry || !wav) {
      this._notice({ kind: 'error', text: 'That recording is no longer available.' });
      return this.queue;
    }
    this.processing++;
    this._changed();
    const { status, error, text, ...base } = entry;
    const work = this._transcribe(base, wav);
    this.queue = this.queue.then(async () => {
      try {
        const result = await work;
        if (result?.text && insert) await this._deliver({ ...result, app: await this.getApp().catch(() => null) });
      } catch (err) {
        this._notice({ kind: 'error', text: err.message });
      } finally {
        this.processing--;
        this._changed();
      }
    });
    return this.queue;
  }
}
