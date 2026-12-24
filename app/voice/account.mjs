/** The jar-medical.tech account behind the dashboard. Dictation itself only needs the API key. */
import { DEFAULT_SUPABASE_PUBLISHABLE_KEY, DEFAULT_SUPABASE_URL, parseSupabaseUrl, signOutSupabaseSession } from '../../shared/supabase-auth.mjs';
import { centsOf } from './speech.mjs';

const DAY = 24 * 60 * 60 * 1000;
export const PERIODS = [7, 30, 90, 180];

const MESSAGES = {
  'signed-out': 'Sign in again to see your account.',
  offline: 'Can’t reach jar-medical.tech right now.',
  server: 'jar-medical.tech has a problem. Try again in a moment.',
  busy: 'That was a lot at once. Wait a moment and try again.',
  missing: 'This isn’t available for your account yet.',
  forbidden: 'Your account isn’t allowed to do this.',
  'invalid-input': 'Check what you entered.',
  'limit-reached': 'Your plan has no free API key left. Revoke one first.',
  'profile-incomplete': 'Add your name and your organisation under Account first.',
  duplicate: 'You have already asked for this.',
  'subscription-active': 'You already have a paid plan. You can change it on the website.',
  'code-invalid': 'This code doesn’t exist. Check it for typing mistakes.',
  'code-expired': 'This code has expired.',
  'code-used-up': 'This code has been used up.',
  'code-already-redeemed': 'You have already redeemed a code of this kind.',
  'code-not-needed': 'Your plan has no limit, so you don’t need extra credits.',
};
const NOT_THERE = ['PGRST202', 'PGRST205', '42P01', '42883'];

export class AccountError extends Error {
  constructor(code) {
    super(MESSAGES[code] || MESSAGES.server);
    this.code = code;
  }
}

function failure(status, data) {
  const text = String(data?.message || ''), code = String(data?.code || '');
  if (Object.hasOwn(MESSAGES, text)) return new AccountError(text);
  if (NOT_THERE.includes(code)) return new AccountError('missing');
  if (code === '23505') return new AccountError('duplicate');
  if (status === 401) return new AccountError('signed-out');
  if (status === 403 || code === '42501') return new AccountError('forbidden');
  if (status === 429) return new AccountError('busy');
  return new AccountError(status === 400 ? 'invalid-input' : 'server');
}

/**
 * Keeps the user signed in. The refresh token is stored like the API key. Each one works only once, so requests for a
 * new one never overlap, and the new one is saved before anything else happens.
 */
export class AccountSession {
  constructor({ secret, fetchImpl = globalThis.fetch, url = DEFAULT_SUPABASE_URL, publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY, now = Date.now }) {
    Object.assign(this, { secret, fetchImpl, publishableKey, now });
    this.url = parseSupabaseUrl(url);
    this.access = null; // { token, until }, only in memory
    this.renewing = null;
  }

  /** { refresh, userId, email } or null */
  get saved() {
    try {
      const s = JSON.parse(this.secret.get() || 'null');
      return typeof s?.refresh === 'string' && /^[0-9a-f-]{36}$/i.test(s.userId) ? s : null;
    } catch { return null; }
  }

  async adopt({ accessToken, refreshToken, expiresIn, userId, email }) {
    if (!refreshToken || !userId) return;
    this.access = { token: accessToken, until: this.now() + (Number(expiresIn) || 3600) * 1000 - 60000 };
    await this.secret.set(JSON.stringify({ refresh: refreshToken, userId, email }));
  }

  /** Signs out here and on the server. Other devices stay signed in. */
  async end() {
    if (!this.saved) return;
    const accessToken = await this.token().catch(() => null);
    this.access = null;
    await this.secret.set('');
    if (accessToken) await signOutSupabaseSession({ accessToken, supabaseUrl: this.url, publishableKey: this.publishableKey, fetchImpl: this.fetchImpl });
  }

  /** The active keys of an account that has just signed in, for the user to choose one to revoke. */
  async keysOf({ accessToken, userId }) {
    const res = await this._send(`/rest/v1/api_keys?user_id=eq.${userId}&revoked_at=is.null&select=id,name,prefix,created_at,last_used_at&order=created_at.desc&limit=100`, { token: accessToken });
    const data = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(data)) throw failure(res.status, data);
    return data;
  }

  async token() {
    const { saved } = this;
    if (!saved) throw new AccountError('signed-out');
    if (this.access?.until > this.now()) return this.access.token;
    this.renewing ??= this._renew(saved).finally(() => { this.renewing = null; });
    return this.renewing;
  }

  async _renew(saved) {
    const res = await this._send('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: saved.refresh } });
    const data = await res.json().catch(() => null);
    if ([400, 401, 403].includes(res.status)) { // ended on the website, or the account is gone
      this.access = null;
      await this.secret.set('');
      throw new AccountError('signed-out');
    }
    if (!res.ok || !data?.access_token || !data.refresh_token) throw new AccountError(res.status === 429 ? 'busy' : 'server');
    if (this.saved?.refresh !== saved.refresh) throw new AccountError('signed-out'); // signed out in the meantime
    await this.adopt({ accessToken: data.access_token, refreshToken: data.refresh_token, expiresIn: data.expires_in, userId: saved.userId, email: saved.email });
    return data.access_token;
  }

  async _send(path, { method = 'GET', body, token }) {
    try {
      return await this.fetchImpl(this.url + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: {
          apikey: this.publishableKey, Accept: 'application/json', 'User-Agent': 'JAR-Auris',
          ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(method === 'PATCH' ? { Prefer: 'return=representation' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { throw new AccountError('offline'); }
  }

  async request(path, options = {}) {
    for (let again = false; ; again = true) {
      const res = await this._send(path, { ...options, token: await this.token() });
      const data = await res.json().catch(() => null);
      if (res.ok) return data;
      if (res.status !== 401 || again) throw failure(res.status, data);
      this.access = null; // the clock of this device may be wrong
    }
  }
  rpc(name, body = {}) { return this.request(`/rest/v1/rpc/${name}`, { method: 'POST', body }); }
  /** Only the user's own rows. Administrators could read more. */
  mine(table, query) { return this.request(`/rest/v1/${table}?${table === 'profiles' ? 'id' : 'user_id'}=eq.${this.saved?.userId}&${query}`); }
}

/** A free code as typed or printed, reduced to its 12 characters. Null if it can't be one. */
export function parseCode(text) {
  let s = String(text ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replaceAll('O', '0');
  if (s.length === 15 && s.startsWith('JAR')) s = s.slice(3);
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(s) ? s : null;
}

/** What the dashboard shows and does: the same as on dashboard.jar-medical.tech. */
export function createDashboard({ session, api, now = Date.now }) {
  const dayBefore = (days) => new Date(now() - days * DAY).toISOString().slice(0, 10);

  async function apiUsage(days) {
    const rows = [];
    for (;;) {
      const part = await session.mine('api_usage_daily', `select=day,api_key_id,model,request_count,audio_seconds,error_count&day=gte.${dayBefore(days - 1)}&order=day,id&limit=1000&offset=${rows.length}`);
      rows.push(...(part || []));
      if (!part || part.length < 1000 || rows.length > 20000) return rows;
    }
  }
  const PARTS = {
    profile: async () => (await session.mine('profiles', 'select=email,full_name,organization,role&limit=1'))?.[0] || null,
    billing: () => session.rpc('get_my_billing'),
    keys: () => session.mine('api_keys', 'select=id,name,prefix,created_at,last_used_at,revoked_at&order=created_at.desc&limit=200'),
    planRequests: () => session.mine('plan_requests', 'select=id,plan_id,status,created_at&order=created_at.desc&limit=20'),
    courses: async () => (await session.mine('enrollments', 'select=course_id&limit=200'))?.length ?? 0,
    usage: (days) => apiUsage(2 * days),
  };

  return {
    /** One part that fails doesn't hide the others. Twice the period is loaded, to compare it with the one before. */
    async load({ days }) {
      const period = PERIODS.includes(days) ? days : 30;
      const parts = { dictation: () => api.usage(2 * period), ...(session.saved ? PARTS : {}) };
      const result = { days: period, errors: {} };
      await Promise.all(Object.entries(parts).map(async ([name, get]) => {
        try { result[name] = await get(period); } catch (err) { result.errors[name] = err.message; }
      }));
      return { ...result, signedIn: Boolean(session.saved), email: session.saved?.email || null };
    },
    async createKey({ name }) {
      const label = String(name || '').trim().slice(0, 60);
      if (!label) throw new AccountError('invalid-input');
      const { key } = await session.rpc('create_api_key', { p_name: label });
      return { key };
    },
    revokeKey: ({ id }) => session.rpc('revoke_api_key', { p_key_id: String(id) }),
    async redeem({ code }) {
      const clean = parseCode(code);
      if (!clean) throw new Error('A code has twelve characters after “JAR”, for example JAR-K7QM-4XPA-9TRW.');
      const { minutes, euro_cents: cents, services } = await session.rpc('redeem_code', { p_code: clean });
      return { cents: Number.isFinite(cents) ? cents : centsOf((Number(minutes) || 0) * 60), services: Array.isArray(services) ? services : [] };
    },
    requestPlan: ({ plan, message }) => session.rpc('request_plan', { p_plan_id: String(plan), p_interval: 'month', p_message: String(message || '').trim().slice(0, 1000) }),
    async saveProfile({ name, organization }) {
      const full_name = String(name || '').trim(), org = String(organization || '').trim();
      if (!full_name || !org || full_name.length > 120 || org.length > 120) throw new Error('Enter your name and your organisation.');
      await session.request(`/rest/v1/profiles?id=eq.${session.saved?.userId}`, { method: 'PATCH', body: { full_name, organization: org } });
    },
  };
}
