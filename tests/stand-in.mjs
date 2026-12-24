/**
 * A stand-in for jar-medical.tech and the transcription service, for tests and for trying the app without a real account:
 *   node tests/stand-in.mjs 8790
 *   JAR_COMPUTE_URL=http://127.0.0.1:8790 JAR_ACCOUNT_URL=http://127.0.0.1:8790 npm start
 * Sign in with anna@example.org and the password "exercise".
 */
import crypto from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const DAY = 24 * 60 * 60 * 1000;
export const USER = { id: '11111111-2222-4333-8444-555555555555', email: 'anna@example.org', password: 'exercise' };
const isoDay = (back) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10);
const newKey = () => `jar_sk_${crypto.randomBytes(32).toString('hex')}`;

/** Plausible numbers that are the same on every run: quiet weekends, slowly growing. */
function usageRows(keyId, seed, days = 400) {
  const rows = [];
  let n = seed;
  const random = () => { n = (n * 1103515245 + 12345) % 2147483648; return n / 2147483648; };
  for (let back = days - 1; back >= 0; back--) {
    const weekday = new Date(Date.now() - back * DAY).getUTCDay();
    const busy = (weekday === 0 || weekday === 6 ? 0.15 : 1) * (0.5 + 0.8 * (1 - back / days)) * random();
    const requests = Math.round(busy * 34);
    if (requests) rows.push({ day: isoDay(back), api_key_id: keyId, model: 'jar-stt-v1', request_count: requests, audio_seconds: Math.round(requests * (9 + random() * 14)), error_count: random() > 0.86 ? 1 : 0 });
  }
  return rows;
}

export async function startStandIn({ port = 0, demo = false } = {}) {
  const now = Date.now();
  const key = (name, back, extra = {}) => ({ id: crypto.randomUUID(), name, prefix: newKey().slice(0, 14), created_at: new Date(now - back * DAY).toISOString(), last_used_at: null, revoked_at: null, ...extra });
  const state = {
    requests: [], // [method, path, body]
    sessions: new Map(), // access token -> refresh token
    refresh: new Set(),
    maxKeys: 5,
    profile: { id: USER.id, email: USER.email, full_name: 'Anna Example', organization: 'J.A.R. Medical', role: 'client' },
    keys: demo ? [key('Field app', 60, { last_used_at: new Date(now - 3600000).toISOString() }), key('Old test', 200, { revoked_at: new Date(now - 90 * DAY).toISOString() })] : [],
    bonus: 0, planRequests: [], usage: [], codes: { K7QM4XPA9TRW: { cents: 1000, services: ['compute'] } },
    models: demo ? ['jar-hypo'] : [], // which of the models to choose are online
    apart: null, // [{ day, requests, seconds, errors }] like a server that gives dictations 30 minutes of their own
    limit: 3600, used: 0, // seconds used before the first row of `usage`
    text: demo ? 'The second camera worked too, and we start at nine in front of the main entrance.' : 'Hello world.', language: 'english', status: 200, delay: 0,
    offline: false, usageMissing: false,
  };
  if (demo) {
    state.keys.push(key('JAR Auris (Mac)', 200, { last_used_at: new Date(now - 60000).toISOString() }));
    // The last days are few enough to leave something of the free minutes.
    state.usage = [...usageRows(state.keys[0].id, 3), ...usageRows(state.keys[2].id, 7)].map((r) => ({ ...r, audio_seconds: Math.round(r.audio_seconds / 12) }));
  }
  const monthStart = () => `${new Date().toISOString().slice(0, 7)}-01`;
  /** One count for dictations and all other requests, as on the servers. */
  const usedNow = () => state.used + state.usage.filter((r) => r.day >= monthStart()).reduce((a, r) => a + r.audio_seconds, 0);

  const session = () => {
    const access = `access-${crypto.randomUUID()}`, refresh = `refresh-${crypto.randomUUID()}`;
    state.sessions.set(access, refresh);
    state.refresh.add(refresh);
    return { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'bearer', user: { id: USER.id, email: USER.email, email_confirmed_at: new Date(now).toISOString() } };
  };
  const problem = (status, message, code) => ({ status, body: { message, code } });
  const active = () => state.keys.filter((k) => !k.revoked_at);

  const rpc = {
    get_my_billing: () => {
      const d = new Date();
      const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)), end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
      return { plan_id: 'free', status: 'none', included_seconds: state.limit, used_seconds: usedNow(), bonus_seconds: state.bonus, max_keys: state.maxKeys, requests_per_minute: 10, period_start: start.toISOString(), period_end: end.toISOString(), billing_interval: null, cancel_at_period_end: false, has_customer: false };
    },
    create_api_key: ({ p_name: name }) => {
      if (active().length >= state.maxKeys) return problem(400, 'limit-reached', 'P0001');
      const secret = newKey();
      const row = { id: crypto.randomUUID(), name, prefix: secret.slice(0, 14), created_at: new Date().toISOString(), last_used_at: null, revoked_at: null };
      state.keys.unshift(row);
      return { ...row, key: secret };
    },
    revoke_api_key: ({ p_key_id: id }) => { const k = state.keys.find((e) => e.id === id); if (k) k.revoked_at ??= new Date().toISOString(); return null; },
    redeem_code: ({ p_code: code }) => {
      if (!state.codes[code]) return problem(400, 'code-invalid', 'P0001');
      const { cents, services } = state.codes[code];
      delete state.codes[code];
      state.bonus += Math.round(cents * 3600 / 19);
      return { minutes: null, euro_cents: cents, services, bonus_seconds: state.bonus };
    },
    request_plan: ({ p_plan_id: plan }) => {
      if (state.planRequests.some((r) => r.plan_id === plan)) return problem(409, 'duplicate', 'P0001');
      state.planRequests.unshift({ id: crypto.randomUUID(), plan_id: plan, status: 'open', created_at: new Date().toISOString() });
      return null;
    },
  };

  function account(method, url, body, token) {
    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'password') return body.email === USER.email && body.password === USER.password ? session() : { status: 400, body: { error_code: 'invalid_credentials' } };
      if (!state.refresh.delete(body.refresh_token)) return { status: 400, body: { error_code: 'refresh_token_already_used' } };
      return session();
    }
    if (!state.sessions.has(token)) return problem(401, 'JWT expired', 'PGRST301');
    if (url.pathname === '/auth/v1/logout') { state.refresh.delete(state.sessions.get(token)); state.sessions.delete(token); return null; }
    const [, name] = /^\/rest\/v1\/rpc\/(\w+)$/.exec(url.pathname) || [];
    if (name) return rpc[name] ? rpc[name](body) : problem(404, 'no function', 'PGRST202');
    const [, table] = /^\/rest\/v1\/(\w+)$/.exec(url.pathname) || [];
    if (url.searchParams.get(table === 'profiles' ? 'id' : 'user_id') !== `eq.${USER.id}`) return problem(400, 'only your own rows', 'test');
    if (table === 'profiles') { if (method === 'PATCH') Object.assign(state.profile, body); return [state.profile]; }
    if (table === 'api_keys') return url.searchParams.has('revoked_at') ? active() : state.keys;
    if (table === 'api_usage_daily') return state.usage.filter((r) => r.day >= url.searchParams.get('day').slice(4)).slice(Number(url.searchParams.get('offset')), Number(url.searchParams.get('offset')) + Number(url.searchParams.get('limit')));
    if (table === 'plan_requests') return state.planRequests;
    if (table === 'enrollments') return [{ course_id: 'demo-transkription' }];
    return problem(404, 'no table', 'PGRST205');
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://stand-in');
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    if (state.offline) return res.destroy();
    let body = {};
    if (/json/.test(req.headers['content-type'] || '')) try { body = JSON.parse(raw.toString() || '{}'); } catch {}
    state.requests.push([req.method, url.pathname, body]);
    const send = (status, value, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(value === null ? '' : JSON.stringify(value)); };

    if (url.pathname === '/reply') { Object.assign(state, body); return send(200, {}); } // what the tests change
    if (url.pathname === '/health') return send(200, { ok: true });
    if (url.pathname === '/v1/models') return send(200, { models: ['jar-stt-v1', 'jar-hypo', 'jar-hyper'].map((id) => ({ id, available: id === 'jar-stt-v1' || state.models.includes(id) })) });
    if (/^\/(auth|rest)\//.test(url.pathname)) {
      const out = account(req.method, url, body, token);
      return Number.isInteger(out?.status) && 'body' in out ? send(out.status, out.body) : send(out === null ? 204 : 200, out);
    }
    if (!token.startsWith('jar_sk_') || state.status === 401) return send(401, { error: 'Unauthorized' });
    if (url.pathname === '/v1/audio/warmup') return send(200, { ok: true });
    if (url.pathname === '/v1/usage' && !state.usageMissing) {
      const from = isoDay(Number(url.searchParams.get('days')) - 1);
      if (state.apart) return send(200, { allowance: { limit_seconds: 1800, used_seconds: 1240, remaining_seconds: 560 }, since: isoDay(399), days: state.apart });
      return send(200, { allowance: { limit_seconds: state.limit, used_seconds: usedNow(), remaining_seconds: Math.max(0, state.limit - usedNow()) }, since: null, days: [],
        usage: state.usage.filter((r) => r.day >= from).map((r) => ({ day: r.day, api_key_id: r.api_key_id, key_name: state.keys.find((k) => k.id === r.api_key_id)?.name ?? null, requests: r.request_count, seconds: r.audio_seconds, errors: r.error_count })) });
    }
    if (url.pathname === '/v1/audio/transcriptions') {
      if (!/multipart/.test(req.headers['content-type'] || '')) return send(400, { error: 'A file is missing.' });
      if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
      if (usedNow() >= state.limit) return send(402, { error: 'quota', code: 'quota_exceeded', quota_seconds: state.limit, used_seconds: usedNow(), remaining_seconds: 0 });
      if (state.status !== 200) return send(state.status, { error: 'Something went wrong.' });
      const seconds = Math.max(0, (raw.length - 700) / 32000);
      const id = state.keys.find((k) => token.startsWith(k.prefix))?.id ?? null, day = isoDay(0);
      let row = state.usage.find((r) => r.day === day && r.api_key_id === id);
      if (!row) state.usage.push(row = { day, api_key_id: id, model: 'jar-stt-v1', request_count: 0, audio_seconds: 0, error_count: 0 });
      row.request_count += 1;
      row.audio_seconds += Math.max(1, Math.round(seconds));
      const text = typeof state.text === 'string' ? state.text : state.text.shift() ?? '';
      return send(200, { text, language: state.language, duration: seconds, backend: 'jar-compute' },
        { 'x-jar-backend': 'jar-compute', 'x-jar-quota-limit-seconds': String(state.limit), 'x-jar-quota-used-seconds': String(usedNow()), 'x-jar-quota-remaining-seconds': String(Math.max(0, state.limit - usedNow())) });
    }
    if (url.pathname === '/v1/transcribe') { // the public API
      const field = (name) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(raw.toString('latin1'))?.[1];
      const model = field('model'), language = field('language');
      if (!/name="audio"; filename=/.test(raw.toString('latin1')) || !['de', 'en'].includes(language)) return send(400, { error: { code: 'invalid_request', message: 'Check the fields.' } });
      if (!state.models.includes(model)) return send(404, { error: { code: 'model_unavailable', message: `${model} is not available yet.` } });
      state.asked = { model, language };
      const seconds = Math.ceil(Math.max(0, (raw.length - 700) / 32000));
      return send(200, { language, duration: seconds, segments: [{ start: 0, end: seconds, text: `Transcribed by ${model}.` }], model, usage: { audio_seconds: seconds } });
    }
    return send(404, { error: 'Not found' });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url } = await startStandIn({ port: Number(process.argv[2]) || 8790, demo: true });
  console.log(`Stand-in for jar-medical.tech on ${url}. Sign in with ${USER.email} and "${USER.password}".`);
}
