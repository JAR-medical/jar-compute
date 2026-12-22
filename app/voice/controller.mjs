import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import { categorizeApp } from './apps.mjs';
import { buildPrompt, processTranscript } from './text.mjs';

export const TAP_MS = 280; // shorter holds count as a tap
export const DOUBLE_TAP_MS = 420; // two taps within this time start hands-free mode
export const MAX_RECORDING_MS = 10 * 60 * 1000; // stays below the server's 32 MB upload limit
const WARN_BEFORE_MS = 60 * 1000;
const UNDO_MS = 6000;
const SILENCE = 0.0025; // loudest 32 ms window, full scale = 1

/**
 * Dictation state machine: shortcut events in, inserted text out.
 *
 * recorder: { start(id): Promise, stop(id): Promise<{wav, durationMs, peak}>, discard(id) }
 * insert:   async ({ text, pressEnter, app }) => ({ pasted: boolean })
 * getApp:   async () => ({ id, name })
 *
 * Emits 'state' ({ phase, mode, startedAt, processing }) and 'notice' ({ kind, text, action, ttl, sound }).
 */
export class DictationController extends EventEmitter {
  constructor({ store, api, recorder, insert, getApp, now = Date.now, maxRecordingMs = MAX_RECORDING_MS }) {
    super();
    Object.assign(this, { store, api, recorder, insert, getApp, now, maxRecordingMs });
    this.rec = null; // the live recording
    this.processing = 0;
    this.queue = Promise.resolve(); // keeps inserts in the order they were spoken
    this.lastTapAt = -Infinity;
    this.endedByPtt = false; // the hold key is still down after it ended a hands-free recording
    this.cancelled = null; // { rec, audio, timer } while Undo is offered
    this.lastText = '';
    this.unsaved = null; // failed audio when history is off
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
    return this.begin(doubleTap ? 'hands' : 'hold');
  }

  _pttUp() {
    this.endedByPtt = false;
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
    this._dropCancelled();
    const rec = { id: crypto.randomUUID(), mode, startedAt: this.now(), timers: [] };
    this.rec = rec;
    rec.app = Promise.resolve().then(() => this.getApp()).catch(() => ({ id: '', name: '' }));
    rec.ready = Promise.resolve().then(() => this.recorder.start(rec.id));
    rec.ready.catch((err) => {
      if (this.rec !== rec) return;
      this._end();
      this._notice({ kind: 'error', text: err.message || 'The microphone could not be started.', action: 'microphone', sound: 'error', ttl: 8000 });
    });
    rec.timers.push(
      setTimeout(() => this._notice({ kind: 'hint', text: 'One minute left in this recording.' }), Math.max(0, this.maxRecordingMs - WARN_BEFORE_MS)),
      setTimeout(() => { if (this.rec === rec) this.finish(); }, this.maxRecordingMs),
    );
    this._changed();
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
    clearTimeout(this.cancelled?.timer);
    this.cancelled = null;
  }

  undoCancel() {
    if (!this.cancelled) return this.queue;
    const { rec } = this.cancelled;
    this._dropCancelled();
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
    } catch {
      return null; // the microphone error was already shown
    }
    if (audio.durationMs < 250 || audio.peak < SILENCE) {
      this._notice({ kind: 'error', text: 'No speech detected. Check your microphone.', action: 'microphone', sound: 'error' });
      return null;
    }
    const app = await rec.app;
    const entry = { id: rec.id, at: rec.startedAt, ms: audio.durationMs, app, category: categorizeApp(app) };
    return this._transcribe(entry, audio.wav);
  }

  async _transcribe(entry, wav) {
    const { settings, data } = this.store;
    const prompt = buildPrompt(data.dictionary);
    const allowed = settings.languages;
    let r;
    try {
      r = await this.api.transcribe({ wav, prompt, language: allowed.length === 1 ? allowed[0] : '' });
      if (allowed.length > 1 && r.language && !allowed.includes(r.language)) {
        // The model guessed a language the user doesn't speak. Ask again with their first choice.
        r = await this.api.transcribe({ wav, prompt, language: allowed[0] });
      }
    } catch (err) {
      if (settings.retention === 'never') this.unsaved = { entry, wav };
      else this.store.keepAudio(entry.id, wav);
      this.store.record({ ...entry, status: 'failed', text: '', error: err.message });
      this.emit('history');
      const account = err.code === 'no-key' || err.code === 'bad-key';
      this._notice({ kind: 'error', text: err.message, action: account ? 'account' : 'retry', id: entry.id, sound: 'error', ttl: 10000 });
      return null;
    }
    this.store.dropAudio(entry.id);
    this.unsaved = null;
    this.store.countRequest({ backend: r.backend, audioMs: r.durationMs || entry.ms, latencyMs: r.latencyMs });

    const styleKey = entry.category === 'documents' ? 'other' : entry.category;
    const out = processTranscript(r.text, {
      language: r.language || allowed[0] || '',
      dictionary: data.dictionary,
      snippets: data.snippets,
      style: this.store.styleFor(styleKey),
      prompt,
      removeFillers: settings.removeFillers,
      layoutCommands: settings.layoutCommands,
      pressEnterCommand: settings.pressEnterCommand,
    });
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
    this.lastText = out.text;
    this.emit('history');
    return { text: out.text, pressEnter: out.pressEnter, app: entry.app };
  }

  async _deliver({ text, pressEnter, app }) {
    const spaced = text && this.store.settings.trailingSpace && !pressEnter && !/\s$/.test(text) ? `${text} ` : text;
    const { pasted, reason } = await this.insert({ text: spaced, pressEnter, app });
    if (!pasted) this._notice({ kind: 'copied', text: reason || 'Copied to your clipboard.', ttl: 6000 });
  }

  pasteLast() {
    const text = this.lastText || this.store.history.find((e) => e.status === 'ok')?.text;
    if (!text) return this._notice({ kind: 'hint', text: 'Nothing dictated yet.' });
    this.queue = this.queue
      .then(async () => this._deliver({ text, app: await this.getApp().catch(() => null) }))
      .catch((err) => this._notice({ kind: 'error', text: err.message }));
    return this.queue;
  }

  /** Sends a failed recording again. `insert` pastes the result at the cursor, otherwise it only updates History. */
  retry(id, { insert = false } = {}) {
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
