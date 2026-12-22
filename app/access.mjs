import { randomBytes, verify } from 'node:crypto';
import { PINNED_PUBLIC_KEY_PEM } from '../shared/trusted-public-key.mjs';

export const PRODUCTION_COORDINATOR = 'https://jar-compute.34.185.152.115.sslip.io';
export const DEFAULT_COORDINATOR_URL = process.env.JAR_COMPUTE_URL || PRODUCTION_COORDINATOR;

export function verifyModule({ payload, signature }, nonce, key = PINNED_PUBLIC_KEY_PEM) {
  if (typeof payload !== 'string' || payload.length > 512000 ||
      typeof signature !== 'string' || !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))) {
    throw new Error('Untrusted module');
  }
  const doc = JSON.parse(payload);
  if (doc.type !== 'jar-compute-v1' || doc.nonce !== nonce || typeof doc.html !== 'string') {
    throw new Error('Unexpected module');
  }
  return doc.html;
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
      const approved = res.ok && (await res.json()).approved === true;
      if (this.session !== session) return;
      if (res.status === 401 || session.expiresAt <= Date.now()) return this.clear();
      this.update(approved ? 'approved' : 'pending');
    } catch {
      if (session === this.session) this.update('pending');
    }
  }
  async download() {
    const session = this.session;
    if (session?.expiresAt <= Date.now()) this.clear();
    if (!session || this.status !== 'approved') throw new Error('Approval required');
    const nonce = randomBytes(32).toString('hex');
    const res = await this.request('/v1/compute/module?nonce=' + nonce, { token: session.token });
    if (!res.ok) {
      if (this.session === session) this.update('pending');
      throw new Error('Access unavailable');
    }
    const html = verifyModule(await res.json(), nonce);
    if (this.session !== session || this.status !== 'approved' || session.expiresAt <= Date.now()) {
      throw new Error('Session ended');
    }
    return html;
  }
}
