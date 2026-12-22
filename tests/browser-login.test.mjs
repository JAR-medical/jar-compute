import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { browserLogin } from '../app/browser-login.mjs';

for (const provider of ['google','github']) test(provider + ' uses loopback and PKCE', async () => {
  let challenge;
  const session = await browserLogin(provider, async url => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('provider'), provider);
    challenge = params.get('code_challenge');
    const callback = new URL(params.get('redirect_to'));
    assert.equal(callback.hostname,'127.0.0.1');
    assert.equal((await fetch(callback.origin + '/wrong?code=bad')).status,404);
    await fetch(callback.href + '?code=fixture');
  }, undefined, async (url, opts) => {
    assert.match(url,/grant_type=pkce$/);
    const {auth_code,code_verifier} = JSON.parse(opts.body);
    assert.equal(auth_code,'fixture');
    assert.equal(createHash('sha256').update(code_verifier).digest('base64url'),challenge);
    return Response.json({user:{email:'Person@example.org',email_confirmed_at:'confirmed'},access_token:'fixture'});
  });
  assert.equal(session.email,'person@example.org');
  assert.equal(session.accessToken,'fixture');
});

test('rejects unknown providers and cancelled sign-in', async () => {
  await assert.rejects(browserLogin('other',()=>{}),/Unsupported/);
  const controller = new AbortController();
  await assert.rejects(browserLogin('google',()=>controller.abort(),controller.signal),/cancelled/);
  await assert.rejects(browserLogin('google',url=>fetch(new URL(url).searchParams.get('redirect_to')+'?error=access_denied')),/cancelled/);
});
