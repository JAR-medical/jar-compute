// Public Supabase Auth configuration for jar-medical.tech.
// The publishable key (sb_publishable_...) is public by design and only grants
// what Postgres RLS policies allow; never put a secret or service_role key here.
export const DEFAULT_SUPABASE_URL = 'https://kocfxyrqajrleihfbevq.supabase.co';
export const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_cJxJTjEmeBrrjnh9lu7ABA_Ps0wzLYz';
export const JAR_MEDICAL_PORTAL_URL = 'https://jar-medical.tech/corporate/';

/** The account website, optionally at 'signin', 'register' or 'forgot'. */
export function portalUrl(section = '') {
  const clean = String(section || '').replace(/^#/, '');
  if (!['', 'signin', 'register', 'forgot'].includes(clean)) throw new Error('Unsupported portal section.');
  return clean ? `${JAR_MEDICAL_PORTAL_URL}#${clean}` : JAR_MEDICAL_PORTAL_URL;
}

export function parseSupabaseUrl(value) {
  const url = new URL(value);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
  ) {
    throw new Error('Supabase Auth requires an HTTPS URL (or loopback HTTP for local development).');
  }
  return url.href.replace(/\/+$/, '');
}

function mapSupabaseAuthError(status, payload) {
  const code = String(payload?.error_code || payload?.code || '').toLowerCase();
  const msg = String(payload?.msg || payload?.error_description || payload?.message || '');
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) {
    return 'Invalid jar-medical.tech email or password.';
  }
  if (code === 'email_not_confirmed' || /email not confirmed/i.test(msg)) {
    return 'Please confirm your jar-medical.tech email address first.';
  }
  if (code === 'user_banned' || /banned/i.test(msg)) {
    return 'This jar-medical.tech account is disabled.';
  }
  if (code.startsWith('over_') || status === 429) {
    return 'Too many sign-in attempts. Try again shortly.';
  }
  if (status >= 500) {
    return 'jar-medical.tech account service is temporarily unavailable.';
  }
  return 'jar-medical.tech sign-in failed. Check your email and password.';
}

/**
 * Authenticates a jar-medical.tech account directly against Supabase Auth
 * using email + password (password is never sent to the J.A.R. coordinator).
 */
export async function signInWithSupabasePassword({
  email,
  password,
  supabaseUrl = DEFAULT_SUPABASE_URL,
  publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
  fetchImpl = globalThis.fetch,
  signal = null,
}) {
  const cleanEmail = String(email || '').trim();
  const rawPassword = String(password || '');
  if (!cleanEmail || !cleanEmail.includes('@') || !rawPassword) {
    throw new Error('Enter your jar-medical.tech email and password.');
  }

  const baseUrl = parseSupabaseUrl(supabaseUrl);
  const key = String(publishableKey || '').trim();
  if (!key) {
    throw new Error('Supabase publishable key is not configured.');
  }

  const timeout = AbortSignal.timeout(12000);
  const reqSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res;
  try {
    res = await fetchImpl(`${baseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: key,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'JAR-Compute-Worker',
      },
      body: JSON.stringify({ email: cleanEmail, password: rawPassword }),
      redirect: 'error',
      signal: reqSignal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error('Could not reach jar-medical.tech account service.');
  }

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(mapSupabaseAuthError(res.status, payload));
  }
  if (typeof payload?.access_token !== 'string' || !payload.access_token) {
    throw new Error('Invalid sign-in response from jar-medical.tech.');
  }

  return {
    accessToken: payload.access_token,
    email: String(payload.user?.email || cleanEmail).trim().toLowerCase(),
    userId: typeof payload.user?.id === 'string' ? payload.user.id : null,
  };
}

/**
 * Best-effort local-scope sign-out so the ephemeral desktop sign-in session
 * does not persist on Supabase without affecting the user's browser sessions.
 */
export async function signOutSupabaseSession({
  accessToken,
  supabaseUrl = DEFAULT_SUPABASE_URL,
  publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
  fetchImpl = globalThis.fetch,
}) {
  if (!accessToken) return;
  try {
    const baseUrl = parseSupabaseUrl(supabaseUrl);
    const key = String(publishableKey || '').trim();
    if (!key) return;
    await fetchImpl(`${baseUrl}/auth/v1/logout?scope=local`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'User-Agent': 'JAR-Compute-Worker',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
  } catch {}
}

async function callAccountRpc(name, body, { accessToken, supabaseUrl, publishableKey, fetchImpl }) {
  let res;
  try {
    res = await fetchImpl(`${parseSupabaseUrl(supabaseUrl)}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'JAR-Compute',
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error('Could not reach jar-medical.tech account service.');
  }
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    if (/limit-reached/.test(String(payload?.message || ''))) {
      throw new Error('Your account already has five active API keys. Remove one on jar-medical.tech, then sign in again.');
    }
    throw new Error('jar-medical.tech could not create an API key for this app.');
  }
  return payload;
}

/**
 * Signs in once and exchanges the short-lived session for a personal transcription API key
 * (the same kind the user can create on jar-medical.tech). The session is ended right after.
 * `replaceKeyId` revokes the key this device used before, so repeated sign-ins don't pile up.
 */
export async function createAccountApiKey({
  email,
  password,
  name,
  replaceKeyId = null,
  onAuthenticated,
  authenticate,
  supabaseUrl = DEFAULT_SUPABASE_URL,
  publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
  fetchImpl = globalThis.fetch,
}) {
  const opts = { supabaseUrl, publishableKey, fetchImpl };
  const session = authenticate ? await authenticate() : await signInWithSupabasePassword({ email, password, ...opts });
  const auth = { ...opts, accessToken: session.accessToken };
  try {
    if (replaceKeyId) await callAccountRpc('revoke_api_key', { p_key_id: replaceKeyId }, auth).catch(() => {});
    const created = await callAccountRpc('create_api_key', { p_name: String(name || '').slice(0, 60) }, auth);
    if (!/^jar_sk_[0-9a-f]{40,128}$/.test(created?.key || '')) throw new Error('jar-medical.tech returned an invalid API key.');
    await onAuthenticated?.(session);
    return { email: session.email, key: created.key, keyId: created.id || null, prefix: created.key.slice(0, 14) };
  } finally {
    await signOutSupabaseSession(auth);
  }
}
