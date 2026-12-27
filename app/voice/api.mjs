import { PRODUCTION_COORDINATOR, PUBLIC_API, parseCoordinatorUrl } from '../../shared/coordinator-url.mjs';
import { MODELS, isChosen, modelOf } from './speech.mjs';
import { languageCode } from './text.mjs';

const MAX_WAITS = 3; // for the limit of requests per minute

export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // no-key | bad-key | quota | no-model | busy | offline | timeout | too-large | unavailable | server
  }
}

/**
 * Client for the J.A.R. transcription service (OpenAI-compatible, POST /v1/audio/transcriptions), which runs the general
 * model, and for the public API (POST /v1/transcribe), which runs the models that the user can choose.
 */
export class VoiceApi {
  constructor({ baseUrl, getKey, fetchImpl = globalThis.fetch, userAgent = 'JAR-Auris', timeoutMs = 240000, retryDelayMs = 400, now = Date.now }) {
    this.baseUrl = parseCoordinatorUrl(baseUrl);
    this.publicUrl = this.baseUrl === PRODUCTION_COORDINATOR ? PUBLIC_API : this.baseUrl; // a test server stands in for both
    this.getKey = getKey;
    this.fetch = fetchImpl;
    this.userAgent = userAgent;
    this.timeoutMs = timeoutMs; // a cold cloud GPU can take a while to start
    this.retryDelayMs = retryDelayMs;
    this.now = now;
    this._lastWarmAt = -Infinity;
  }

  async _post(body, { key, headers = {}, signal, timeoutMs = this.timeoutMs, url = `${this.baseUrl}/v1/audio/transcriptions` }) {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      return await this.fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'User-Agent': this.userAgent, ...headers },
        body,
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (timeout.aborted) throw new ApiError('timeout', 'Transcription took too long.');
      throw new ApiError('offline', 'Can’t reach the J.A.R. transcription service.');
    }
  }

  async _fail(res) {
    const body = await res.json().catch(() => null);
    const { error } = body || {};
    const detail = typeof error === 'string' ? error.slice(0, 200) : '';
    if (res.status === 401 || res.status === 403) return new ApiError('bad-key', 'Your API key was rejected. Sign in again in Settings.');
    if (res.status === 402) {
      const { quota_seconds: limit, used_seconds: used } = body || {};
      return Object.assign(new ApiError('quota', 'Your included minutes and your credits are used up. Your recording is kept.'),
        Number.isFinite(limit) ? { allowance: { limitSeconds: limit, usedSeconds: Number(used) || limit, remainingSeconds: 0 } } : {});
    }
    if (res.status === 413) return new ApiError('too-large', 'This recording is too long to send.');
    if (res.status === 503) return new ApiError('unavailable', detail || 'Transcription is switched off right now.');
    if (res.status >= 500) return new ApiError('server', 'The transcription service had a problem.');
    return new ApiError('server', detail || `The transcription service returned an error (${res.status}).`);
  }

  /** Errors of the public API: { error: { code, message } } */
  async _failChosen(res, name) {
    const body = await res.json().catch(() => null);
    const code = body?.error?.code;
    if (res.status === 401) return new ApiError('bad-key', 'Your API key was rejected. Sign in again in Settings.');
    if (res.status === 402) return new ApiError('quota', `Your credits for ${name} are used up. Your recording is kept. You can switch to the general model in Settings.`);
    if (res.status === 404 && code === 'model_unavailable') return new ApiError('no-model', `${name} isn’t available right now. Your recording is kept. Choose another model in Settings, then try again.`);
    if (res.status === 413) return new ApiError('too-large', 'This recording is too long to send.');
    if (res.status === 429) return new ApiError('busy', 'Too many requests in this minute. Wait a moment and try again.');
    if (res.status === 503) return new ApiError('unavailable', `${name} is busy right now. Try again in a moment.`);
    return new ApiError('server', 'The transcription service had a problem.');
  }

  /** Sends a request again if the connection was dropped. */
  async _send(form, options) {
    try {
      return await this._post(form(), options);
    } catch (err) {
      if (err.code !== 'offline') throw err;
      await new Promise((r) => setTimeout(r, this.retryDelayMs)); // dropped keep-alive connections recover at once
      return this._post(form(), options);
    }
  }

  /** JAR hypo or JAR hyper. Never falls back to another model, because each has its own price. */
  async _transcribeChosen({ wav, model, language, signal, key }) {
    const { name } = modelOf(model);
    const form = () => {
      const fd = new FormData();
      fd.append('audio', new Blob([wav], { type: 'audio/wav' }), 'dictation.wav');
      fd.append('model', model);
      fd.append('language', language);
      return fd;
    };
    const t0 = Date.now();
    let res;
    for (let waits = 0; ; waits++) {
      res = await this._send(form, { key, signal, url: `${this.publicUrl}/v1/transcribe` });
      // The parts of a long recording can reach the plan's limit of requests per minute.
      const seconds = res.status === 429 && waits < MAX_WAITS ? Number(res.headers.get('retry-after')) : 0;
      if (!(seconds > 0 && seconds <= 60)) break;
      await new Promise((resolve) => { const timer = setTimeout(resolve, seconds * 1000); signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }); });
      if (signal?.aborted) throw new Error('Stopped.');
    }
    if (!res.ok) throw await this._failChosen(res, name);
    const data = await res.json().catch(() => null);
    if (!Array.isArray(data?.segments) || data.model !== model) throw new ApiError('server', 'The transcription service sent an unreadable reply.');
    return {
      text: data.segments.map((s) => String(s?.text ?? '').trim()).filter(Boolean).join(' '),
      language: languageCode(data.language) || language,
      durationMs: Math.round(Number(data.duration || 0) * 1000),
      backend: 'private-eu',
      latencyMs: Date.now() - t0,
    };
  }

  /** The ids of the models that can be used right now. Throws if the service can't be asked. */
  async models() {
    let data = null;
    try {
      const res = await this.fetch(`${this.publicUrl}/v1/models`, { headers: { 'User-Agent': this.userAgent }, redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (res.ok) data = await res.json();
    } catch { throw new ApiError('offline', 'Can’t reach the J.A.R. transcription service.'); }
    if (!Array.isArray(data?.models)) throw new ApiError('server', 'The transcription service had a problem.');
    const ready = data.models.filter((m) => m?.available === true).map((m) => m.id);
    return MODELS.filter((m) => !isChosen(m.id) || ready.includes(m.id)).map((m) => m.id);
  }

  /**
   * keep: the user allows the service to store this recording and its text. Without that the service keeps neither.
   * The models that can be chosen never store anything, so they are not told.
   * @returns {{text, language, durationMs, backend, latencyMs}}
   */
  async transcribe({ wav, language = '', prompt = '', model = '', keep = false, signal = null }) {
    const key = await this.getKey();
    if (!key) throw new ApiError('no-key', 'Sign in to start dictating.');
    if (isChosen(model)) return this._transcribeChosen({ wav, model, language, signal, key });
    const useModel = model && model !== 'general' ? model : '';
    const form = () => {
      const fd = new FormData();
      fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'dictation.wav');
      fd.append('response_format', 'verbose_json');
      fd.append('temperature', '0');
      fd.append('store', String(keep === true));
      if (useModel) {
        fd.append('model', useModel);
        fd.append('language', language || 'de');
      } else {
        if (language) fd.append('language', language);
        if (prompt) fd.append('prompt', prompt);
      }
      return fd;
    };
    const t0 = Date.now();
    const res = await this._send(form, { key, signal });
    if (!res.ok) throw await this._fail(res);
    const data = await res.json().catch(() => null);
    if (typeof data?.text !== 'string') throw new ApiError('server', 'The transcription service sent an unreadable reply.');
    this._lastWarmAt = this.now();
    const numHeader = (name) => {
      const v = res.headers.get(name);
      if (v == null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    return {
      text: data.text,
      language: languageCode(data.language),
      durationMs: Math.round(Number(data.duration || 0) * 1000),
      backend: res.headers.get('x-jar-backend') || data.backend || '',
      latencyMs: Date.now() - t0,
      /** What is left of the account's minutes. No limit is null. */
      allowance: { limitSeconds: numHeader('x-jar-quota-limit-seconds'), usedSeconds: numHeader('x-jar-quota-used-seconds'), remainingSeconds: numHeader('x-jar-quota-remaining-seconds') },
    };
  }

  /** What this account used per day, with every key and on all devices. Null if the server doesn't count it yet. */
  async usage(days) {
    const key = await this.getKey();
    if (!key) throw new ApiError('no-key', 'Sign in to see your usage.');
    let res;
    try {
      res = await this.fetch(`${this.baseUrl}/v1/usage?days=${Math.round(days)}`, {
        headers: { Authorization: `Bearer ${key}`, 'User-Agent': this.userAgent }, redirect: 'error', signal: AbortSignal.timeout(12000),
      });
    } catch { throw new ApiError('offline', 'Can’t reach the J.A.R. transcription service.'); }
    if (res.status === 404) return null;
    if (!res.ok) throw await this._fail(res);
    const data = await res.json().catch(() => null);
    if (!Array.isArray(data?.days)) throw new ApiError('server', 'The transcription service sent an unreadable reply.');
    const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
    const rows = (list) => (Array.isArray(list) ? list : []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d?.day)).map((d) => ({ day: d.day, requests: num(d.requests), seconds: num(d.seconds), errors: num(d.errors), ...('api_key_id' in d ? { source: String(d.api_key_id || 'playground'), name: String(d.key_name || '') } : {}) }));
    const { limit_seconds: limit, used_seconds: used } = data.allowance || {};
    return {
      since: typeof data.since === 'string' ? data.since : null,
      allowance: { limitSeconds: Number.isFinite(limit) ? limit : null, usedSeconds: num(used), remainingSeconds: Number.isFinite(limit) ? Math.max(0, limit - num(used)) : null },
      days: rows(data.days),
      usage: Array.isArray(data.usage) ? rows(data.usage) : null, // null = this server counts dictations apart, in `days`
    };
  }

  /** Best-effort hint when dictation begins so the server/GPU wakes before speech ends. */
  async warm({ minIntervalMs = 15000 } = {}) {
    const t = this.now();
    if (t - this._lastWarmAt < minIntervalMs) return false;
    let key;
    try { key = await this.getKey(); } catch { return false; }
    if (!key) return false;
    this._lastWarmAt = t;
    try {
      const res = await this.fetch(`${this.baseUrl}/v1/audio/warmup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'User-Agent': this.userAgent },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** Checks a key without sending audio: the server authenticates before it looks at the upload. */
  async checkKey(key) {
    const res = await this._post('{}', { key, headers: { 'Content-Type': 'application/json' }, timeoutMs: 15000 });
    if (res.status === 400) return true;
    throw await this._fail(res);
  }

  /** Reachability only. The server doesn't tell without a key whether transcription is switched on. */
  async status() {
    const t0 = Date.now();
    try {
      const res = await this.fetch(`${this.baseUrl}/health`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      return { online: res.ok, pingMs: Date.now() - t0 };
    } catch {
      return { online: false, pingMs: null };
    }
  }
}
