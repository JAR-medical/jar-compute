import { randomBytes, verify } from 'node:crypto';
import { PINNED_PUBLIC_KEY_PEM } from '../shared/trusted-public-key.mjs';

export const PRODUCTION_COORDINATOR = 'https://jar-compute.34.185.152.115.sslip.io';
/** Checks in a row without an answer that end an approval. A large download can delay one, and a server update takes a moment. */
const MISSED_CHECKS = 3;
export const DEFAULT_COORDINATOR_URL = process.env.JAR_COMPUTE_URL || PRODUCTION_COORDINATOR;

function verifiedDocument({ payload, signature }, nonce, key) {
  if (typeof payload !== 'string' || payload.length > 512000 ||
      typeof signature !== 'string' || !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))) {
    throw new Error('Untrusted module');
  }
  const doc = JSON.parse(payload);
  if (doc.nonce !== nonce) throw new Error('Unexpected challenge');
  return doc;
}

export function verifyControls(envelope, nonce, key = PINNED_PUBLIC_KEY_PEM) {
  const doc = verifiedDocument(envelope, nonce, key);
  const fields = ['title', 'description', 'activate', 'open'];
  if (doc.type !== 'jar-controls-v1' || fields.some(field =>
      typeof doc[field] !== 'string' || !doc[field].trim() || doc[field].length > 300)) {
    throw new Error('Unexpected controls');
  }
  return Object.fromEntries(fields.map(field => [field, doc[field]]));
}

export function verifyModule(envelope, nonce, key = PINNED_PUBLIC_KEY_PEM) {
  const doc = verifiedDocument(envelope, nonce, key);
  if (doc.type !== 'jar-compute-v1' || typeof doc.html !== 'string') {
    throw new Error('Unexpected module');
  }
  return doc.html;
}

export function verifyHostConfig(envelope, nonce, key = PINNED_PUBLIC_KEY_PEM) {
  const doc = verifiedDocument(envelope, nonce, key);
  if (doc.type !== 'jar-host-config-v1' || !doc.whisperModel || typeof doc.whisperModel !== 'object') {
    throw new Error('Unexpected host config');
  }
  const m = doc.whisperModel;
  if (typeof m.id !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(m.id) ||
      typeof m.url !== 'string' || !m.url.startsWith('https://') ||
      typeof m.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(m.sha256)) {
    throw new Error('Invalid signed transcription artifact');
  }
  return doc;
}

// Per-process session only. A Voice API key or a remembered email never grants access.
export class AccountAccess {
  constructor({ onChange, close, fetchImpl = globalThis.fetch }) {
    this.fetch = fetchImpl;
    this.onChange = onChange;
    this.close = close;
    this.active = false;
    this.status = 'offline';
    this.generation = 0;
    this.missed = 0;
  }
  request(path, { method = 'GET', body, token } = {}) {
    return this.fetch(PRODUCTION_COORDINATOR + path, {
      method, redirect: 'error', cache: 'no-store', credentials: 'omit',
      signal: AbortSignal.timeout(10000),
      headers: { ...(body && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: 'Bearer ' + token }) },
      body: body && JSON.stringify(body),
    });
  }
  update(status) {
    if (status !== 'approved') { this.active = false; this.close(); }
    if (this.status === status) return;
    this.status = status;
    this.onChange();
  }
  revoke(token) {
    if (token) void this.request('/v1/workers/logout', { method:'POST', token }).catch(() => {});
  }
  clear() {
    this.generation++;
    clearInterval(this.timer);
    this.revoke(this.session?.token);
    this.session = null;
    this.update('offline');
  }
  async exchange(accessToken, email) {
    const generation = this.generation;
    try {
      const response = await this.request('/v1/workers/register', { method: 'POST',
        body: { supabaseAccessToken: accessToken, platform: process.platform, capabilities: { training: false } } });
      if (!response.ok) return;
      const session = await response.json();
      if (generation !== this.generation || session.authProvider !== 'jar-medical.tech' ||
          session.accountEmail !== email || !Number.isFinite(session.expiresAt) ||
          session.expiresAt <= Date.now() || !session.token) {
        this.revoke(session.token);
        return;
      }
      this.session = session;
      this.update(session.approved === true ? 'approved' : 'pending');
      this.timer = setInterval(() => void this.refresh(), 30000);
      this.timer.unref?.();
    } catch { /* An unavailable coordinator must not break Voice sign-in. */ }
  }
  async refresh() {
    const session = this.session;
    if (!session) return;
    if (session.expiresAt <= Date.now()) return this.clear();
    try {
      const res = await this.request('/v1/compute/access', { token: session.token });
      if (res.status >= 500) throw new Error('No answer');
      const approved = res.ok && (await res.json()).approved === true;
      if (this.session !== session) return;
      this.missed = 0;
      if (res.status === 401 || session.expiresAt <= Date.now()) return this.clear();
      this.update(approved ? 'approved' : 'pending');
    } catch {
      if (session === this.session && ++this.missed >= MISSED_CHECKS) this.update('pending');
    }
  }
  controls() { return this.#fetchApproved('controls', verifyControls); }
  download() { return this.#fetchApproved('module', verifyModule); }
  hostConfig() { return this.#fetchApproved('host-config', verifyHostConfig); }
  async #fetchApproved(resource, validate) {
    const session = this.session;
    if (session?.expiresAt <= Date.now()) this.clear();
    if (!session || this.status !== 'approved') throw new Error('Approval required');
    const nonce = randomBytes(32).toString('hex');
    const res = await this.request('/v1/compute/' + resource + '?nonce=' + nonce, { token: session.token });
    if (!res.ok) {
      if (this.session === session && [401, 403].includes(res.status)) this.update('pending');
      throw new Error('Access unavailable');
    }
    const result = validate(await res.json(), nonce);
    if (this.session !== session || this.status !== 'approved' || session.expiresAt <= Date.now()) {
      throw new Error('Session ended');
    }
    return result;
  }
}
