import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { DEFAULT_SUPABASE_URL as base, DEFAULT_SUPABASE_PUBLISHABLE_KEY as apikey } from '../shared/supabase-auth.mjs';

// The browser returns a one-use code. The verifier never leaves the main
// process except in the direct HTTPS exchange with JAR's auth service.
export async function browserLogin(provider, openExternal, signal, request = fetch) {
  if (!['google', 'github'].includes(provider)) throw new Error('Unsupported sign-in provider.');
  const verifier = randomBytes(48).toString('base64url');
  const route = '/jar/' + randomBytes(24).toString('hex');
  const code = await new Promise((resolve, reject) => {
    let host;
    const server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      if (req.method !== 'GET' || req.headers.host !== host || req.url.split('?')[0] !== route) {
        res.writeHead(404).end();
        return;
      }
      const params = new URLSearchParams(req.url.slice(route.length + 1));
      const value = params.get('code');
      if (params.has('error') || !value || value.length > 2048) {
        res.end('Sign-in cancelled. Return to JAR Auris to try again.');
        finish(new Error('Browser sign-in was cancelled.'));
      } else {
        res.end('Return to JAR Auris to finish signing in. You can close this tab.');
        finish(null, value);
      }
    });
    let settled = false;
    const cancel = () => finish(new Error('Browser sign-in cancelled.'));
    const timer = setTimeout(() => finish(new Error('Sign-in timed out. Please try again.')), 300000);
    function finish(error, value) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      clearTimeout(timer);
      server.close();
      if (error) reject(error); else resolve(value);
    }
    server.on('error', () => finish(new Error('Could not open a local sign-in callback.')));
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    server.listen(0, '127.0.0.1', async () => {
      if (settled) return server.close();
      host = '127.0.0.1:' + server.address().port;
      const params = new URLSearchParams({
        provider, redirect_to: 'http://' + host + route,
        code_challenge_method: 's256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      try { await openExternal(base + '/auth/v1/authorize?' + params); }
      catch { finish(new Error('Could not open your browser.')); }
    });
  });
  const response = await request(base + '/auth/v1/token?grant_type=pkce', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { apikey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
  });
  const data = await response.json().catch(() => null);
  const email = data?.user?.email?.trim().toLowerCase();
  if (!response.ok || !email || !data.user.email_confirmed_at || !data.access_token) {
    throw new Error('Could not verify your JAR account. Try signing in again.');
  }
  return { email, accessToken: data.access_token };
}
