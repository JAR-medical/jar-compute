/**
 * The few web functions the shared code uses, for JavaScriptCore on iOS, which has none of them. Android uses the
 * same ones, because pages there may not call the transcription service, and hidden pages get slow timers.
 * The build script swaps them in for the globals of the same name.
 */
import host, { ask } from './host.mjs';

// ---- Timers --------------------------------------------------------------------------------------

let lastTimer = 0;
const timers = new Map();
export function setTimeout(fn, ms = 0) {
  timers.set(++lastTimer, fn);
  host.timer(lastTimer, Math.max(0, Math.round(ms)));
  return lastTimer;
}
export const clearTimeout = (id) => { timers.delete(id); };
export function runTimer(id) {
  const fn = timers.get(id);
  if (timers.delete(id)) fn();
}

// ---- Requests ------------------------------------------------------------------------------------

export class AbortSignal {
  constructor() {
    this.aborted = false;
    this.listeners = [];
  }
  addEventListener(_type, fn) { this.listeners.push(fn); }
  abort() {
    if (this.aborted) return;
    this.aborted = true;
    for (const fn of this.listeners) fn();
  }
  static timeout(ms) {
    const signal = new AbortSignal();
    setTimeout(() => signal.abort(), ms);
    return signal;
  }
  static any(signals) {
    const either = new AbortSignal();
    for (const s of signals) if (s.aborted) either.abort(); else s.addEventListener('abort', () => either.abort());
    return either;
  }
}

export class AbortController {
  signal = new AbortSignal();
  abort() { this.signal.abort(); }
}

/** Holds the path of a recording. The phone reads the file itself while it uploads. */
export class Blob {
  constructor([content], { type = '' } = {}) {
    this.path = content.path;
    this.type = type;
  }
}
export class FormData {
  parts = [];
  append(name, value, filename) {
    this.parts.push(value instanceof Blob ? { name, filename, type: value.type, path: value.path } : { name, value: String(value) });
  }
}

/** Never follows redirects. */
export async function fetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
  if (signal?.aborted) throw new Error('Aborted');
  const request = ask('http', { url, method, headers, ...(body instanceof FormData ? { parts: body.parts } : { body }) });
  signal?.addEventListener('abort', () => ask('http-abort', { id: request.id }).catch(() => {}));
  const r = await request;
  return {
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    headers: { get: (name) => r.headers[name.toLowerCase()] ?? null },
    text: async () => r.body,
    json: async () => JSON.parse(r.body),
  };
}

export class URL {
  constructor(value) {
    const m = /^(https?:)\/\/(?:([^/?#@]*)@)?(\[[^\]/]+\]|[^/?#:@]+)(:\d+)?(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i.exec(String(value).trim());
    if (!m) throw new TypeError('Invalid URL');
    const [, protocol, user = '', hostname, port = '', pathname = '/', search = '', hash = ''] = m;
    Object.assign(this, { protocol: protocol.toLowerCase(), hostname: hostname.toLowerCase(), port: port.slice(1), pathname, search, hash });
    [this.username, this.password = ''] = user.split(':');
    this.href = `${this.protocol}//${user && `${user}@`}${this.hostname}${port}${pathname}${search}${hash}`;
  }
}
