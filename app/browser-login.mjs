import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { DEFAULT_SUPABASE_URL as base, DEFAULT_SUPABASE_PUBLISHABLE_KEY as apikey } from '../shared/supabase-auth.mjs';

const PREVIEW_BOT_UA = /facebookexternalhit|facebot|twitterbot|slackbot|discordbot|whatsapp|telegrambot|linkedinbot|applebot|linkpresentation/i;

function isPrefetchRequest(req) {
  if (req.method === 'HEAD') return true;
  const ua = String(req.headers['user-agent'] || '');
  if (PREVIEW_BOT_UA.test(ua)) return true;
  const purpose = `${req.headers['purpose'] || ''} ${req.headers['sec-purpose'] || ''} ${req.headers['x-moz'] || ''}`;
  return /\b(prefetch|preview|prerender)\b/i.test(purpose);
}

function callbackPage(message) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><title>JAR Auris</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#f4f1ea;color:#1f1f1f;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{max-width:420px;padding:24px 28px;border-radius:14px;background:#fff;box-shadow:0 8px 30px rgba(0,0,0,.06)}h1{margin:0 0 8px;font-size:18px}p{margin:0;color:#555}</style></head><body><main><h1>JAR Auris</h1><p>${message}</p></main></body></html>`;
}

// The browser returns a one-use code. The verifier never leaves the main
// process except in the direct HTTPS exchange with JAR's auth service.
export async function browserLogin(provider, openExternal, signal, request = fetch, options = {}) {
  if (!['google', 'github'].includes(provider)) throw new Error('Unsupported sign-in provider.');
  const { errorGraceMs = 5000, lingerMs = 15000, timeoutMs = 300000 } = options;
  const verifier = randomBytes(48).toString('base64url');
  const route = '/jar/' + randomBytes(24).toString('hex');
  const code = await new Promise((resolve, reject) => {
    let host;
    let settled = false;
    let errorTimer = null;
    let lingerTimer = null;
    const closeServer = () => {
      clearTimeout(lingerTimer);
      server.close();
    };
    const respond = (res, message) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(res.req.method === 'HEAD' ? undefined : callbackPage(message));
    };
    const server = createServer((req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'");
      res.setHeader('Connection', 'close');
      let url;
      try { url = new URL(req.url || '/', 'http://' + host); }
      catch { res.writeHead(400).end(); return; }
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.headers.host !== host || url.pathname !== route) {
        res.writeHead(404).end();
        return;
      }
      if (settled) {
        respond(res, 'Return to JAR Auris to finish signing in. You can close this tab.');
        return;
      }
      // Link previewers and prefetchers (e.g. macOS Safari Link Presentation) often
      // replay the single-use OAuth callback URL and must neither consume nor cancel it.
      if (isPrefetchRequest(req)) {
        respond(res, 'Finishing sign-in in your browser…');
        return;
      }
      const params = url.searchParams;
      const value = params.get('code');
      const oauthError = params.get('error');
      if (value && !oauthError && value.length <= 2048) {
        clearTimeout(errorTimer);
        respond(res, 'Return to JAR Auris to finish signing in. You can close this tab.');
        finish(null, value);
      } else if (oauthError === 'access_denied') {
        respond(res, 'Sign-in cancelled. Return to JAR Auris to try again.');
        finish(new Error('Browser sign-in was cancelled.'));
      } else if (oauthError) {
        // Hold briefly before failing in case a duplicate callback error raced ahead
        // of the browser's valid redirect carrying ?code=...
        respond(res, 'Confirming sign-in… If this tab does not continue, return to JAR Auris and try again.');
        if (!errorTimer) {
          errorTimer = setTimeout(() => {
            finish(new Error('Sign-in could not be completed. Return to JAR Auris and try again.'));
          }, errorGraceMs);
        }
      } else {
        respond(res, 'Waiting for sign-in confirmation… Return to JAR Auris to try again if needed.');
      }
    });
    const cancel = () => finish(new Error('Browser sign-in cancelled.'));
    const timer = setTimeout(() => finish(new Error('Sign-in timed out. Please try again.')), timeoutMs);
    function finish(error, value) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      clearTimeout(timer);
      clearTimeout(errorTimer);
      if (error) {
        closeServer();
        reject(error);
      } else {
        // Keep serving the confirmation page briefly so reloads or duplicate
        // browser redirects never land on a dead port ("can't connect / not found").
        if (lingerMs > 0) {
          lingerTimer = setTimeout(closeServer, lingerMs);
          lingerTimer.unref?.();
          server.unref?.();
        } else {
          closeServer();
        }
        resolve(value);
      }
    }
    server.on('error', () => finish(new Error('Could not open a local sign-in callback.')));
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    server.listen(0, '127.0.0.1', async () => {
      if (settled) return closeServer();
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
  return { email, accessToken: data.access_token, refreshToken: data.refresh_token || null, expiresIn: Number(data.expires_in) || 3600, userId: data.user.id || null };
}
