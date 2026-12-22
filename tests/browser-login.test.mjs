import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { browserLogin } from '../app/browser-login.mjs';

function mockExchange(challenge, expectedCode = 'fixture') {
  return async (url, opts) => {
    assert.match(url, /grant_type=pkce$/);
    const { auth_code, code_verifier } = JSON.parse(opts.body);
    assert.equal(auth_code, expectedCode);
    assert.equal(createHash('sha256').update(code_verifier).digest('base64url'), challenge);
    return Response.json({ user: { email: 'Person@example.org', email_confirmed_at: 'confirmed' }, access_token: 'fixture' });
  };
}

for (const provider of ['google', 'github']) test(provider + ' uses loopback and PKCE', async () => {
  let challenge;
  let callbackHref;
  const session = await browserLogin(provider, async url => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('provider'), provider);
    challenge = params.get('code_challenge');
    const callback = new URL(params.get('redirect_to'));
    callbackHref = callback.href;
    assert.equal(callback.hostname, '127.0.0.1');
    assert.equal((await fetch(callback.origin + '/wrong?code=bad')).status, 404);
    assert.equal((await fetch(callback.href, { method: 'HEAD' })).status, 200);
    const res = await fetch(callback.href + '?code=fixture#');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    assert.match(await res.text(), /Return to JAR Auris/);
  }, undefined, (url, opts) => mockExchange(challenge)(url, opts), { lingerMs: 500 });
  assert.equal(session.email, 'person@example.org');
  assert.equal(session.accessToken, 'fixture');
  // Follow-up reload right after sign-in still serves confirmation instead of ECONNREFUSED.
  const followUp = await fetch(callbackHref + '?code=fixture');
  assert.equal(followUp.status, 200);
  assert.match(await followUp.text(), /Return to JAR Auris/);
});

test('ignores preview bots and prefetchers hitting the OAuth callback', async () => {
  let challenge;
  const botUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0';
  const session = await browserLogin('google', async url => {
    const params = new URL(url).searchParams;
    challenge = params.get('code_challenge');
    const callback = new URL(params.get('redirect_to'));
    // Preview bot hits with duplicate-exchange server_error AND with a code, plus Sec-Purpose prefetch.
    assert.equal((await fetch(callback.href + '?error=server_error&error_code=unexpected_failure', { headers: { 'user-agent': botUA } })).status, 200);
    assert.equal((await fetch(callback.href + '?code=bot-code', { headers: { 'user-agent': botUA } })).status, 200);
    assert.equal((await fetch(callback.href + '?error=access_denied', { headers: { 'sec-purpose': 'prefetch' } })).status, 200);
    // Missing query params also leave the listener open.
    assert.equal((await fetch(callback.href)).status, 200);
    // Real browser arrives afterwards and succeeds.
    assert.equal((await fetch(callback.href + '?code=fixture')).status, 200);
  }, undefined, (url, opts) => mockExchange(challenge)(url, opts), { lingerMs: 0, errorGraceMs: 50 });
  assert.equal(session.email, 'person@example.org');
  assert.equal(session.accessToken, 'fixture');
});

test('allows a valid code to win after a non-bot server_error within the grace window', async () => {
  let challenge;
  const session = await browserLogin('google', async url => {
    const params = new URL(url).searchParams;
    challenge = params.get('code_challenge');
    const callback = new URL(params.get('redirect_to'));
    const errRes = await fetch(callback.href + '?error=server_error');
    assert.equal(errRes.status, 200);
    await new Promise(r => setTimeout(r, 20));
    const okRes = await fetch(callback.href + '?code=fixture');
    assert.equal(okRes.status, 200);
  }, undefined, (url, opts) => mockExchange(challenge)(url, opts), { lingerMs: 0, errorGraceMs: 500 });
  assert.equal(session.email, 'person@example.org');
});

test('rejects server_error after grace window when no code follows', async () => {
  await assert.rejects(
    browserLogin('google', url => fetch(new URL(url).searchParams.get('redirect_to') + '?error=server_error'), undefined, fetch, { lingerMs: 0, errorGraceMs: 60 }),
    /could not be completed/,
  );
});

test('rejects unknown providers and cancelled sign-in', async () => {
  await assert.rejects(browserLogin('other', () => {}), /Unsupported/);
  const controller = new AbortController();
  await assert.rejects(browserLogin('google', () => controller.abort(), controller.signal), /cancelled/);
  await assert.rejects(browserLogin('google', url => fetch(new URL(url).searchParams.get('redirect_to') + '?error=access_denied'), undefined, fetch, { lingerMs: 0 }), /cancelled/);
});
