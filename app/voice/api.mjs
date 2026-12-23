import { parseCoordinatorUrl } from '../../shared/coordinator-url.mjs';
import { languageCode } from './text.mjs';

export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // no-key | bad-key | offline | timeout | too-large | unavailable | server
  }
}

/** Client for the J.A.R. transcription API (OpenAI-compatible, POST /v1/audio/transcriptions). */
export class VoiceApi {
  constructor({ baseUrl, getKey, fetchImpl = globalThis.fetch, userAgent = 'JAR-Auris', timeoutMs = 240000, retryDelayMs = 400, now = Date.now }) {
    this.baseUrl = parseCoordinatorUrl(baseUrl);
    this.getKey = getKey;
    this.fetch = fetchImpl;
    this.userAgent = userAgent;
    this.timeoutMs = timeoutMs; // a cold cloud GPU can take a while to start
    this.retryDelayMs = retryDelayMs;
    this.now = now;
    this._lastWarmAt = -Infinity;
  }

  async _post(body, { key, headers = {}, signal, timeoutMs = this.timeoutMs }) {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      return await this.fetch(`${this.baseUrl}/v1/audio/transcriptions`, {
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
      return Object.assign(new ApiError('quota', 'Your free transcription minutes are used up. Your recording is kept.'),
        Number.isFinite(limit) ? { allowance: { limitSeconds: limit, usedSeconds: Number(used) || limit, remainingSeconds: 0 } } : {});
    }
    if (res.status === 413) return new ApiError('too-large', 'This recording is too long to send.');
    if (res.status === 503) return new ApiError('unavailable', detail || 'Transcription is switched off right now.');
    if (res.status >= 500) return new ApiError('server', 'The transcription service had a problem.');
    return new ApiError('server', detail || `The transcription service returned an error (${res.status}).`);
  }

  /** @returns {{text, language, durationMs, backend, latencyMs}} */
  async transcribe({ wav, language = '', prompt = '', signal = null }) {
    const key = await this.getKey();
    if (!key) throw new ApiError('no-key', 'Sign in to start dictating.');
    const form = () => {
      const fd = new FormData();
      fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'dictation.wav');
      fd.append('response_format', 'verbose_json');
      fd.append('temperature', '0');
      if (language) fd.append('language', language);
      if (prompt) fd.append('prompt', prompt);
      return fd;
    };
    const t0 = Date.now();
    let res;
    try {
      res = await this._post(form(), { key, signal });
    } catch (err) {
      if (err.code !== 'offline') throw err;
      await new Promise((r) => setTimeout(r, this.retryDelayMs)); // dropped keep-alive connections recover at once
      res = await this._post(form(), { key, signal });
    }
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

  /** Minutes and requests per day of this account, on all its devices. Null if the server doesn't count them yet. */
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
    const { limit_seconds: limit, used_seconds: used } = data.allowance || {};
    return {
      since: typeof data.since === 'string' ? data.since : null,
      allowance: { limitSeconds: Number.isFinite(limit) ? limit : null, usedSeconds: num(used), remainingSeconds: Number.isFinite(limit) ? Math.max(0, limit - num(used)) : null },
      days: data.days.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d?.day)).map((d) => ({ day: d.day, requests: num(d.requests), seconds: num(d.seconds), errors: num(d.errors) })),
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
