import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AccountAccess, verifyModule, PRODUCTION_COORDINATOR } from '../app/access.mjs';

const email = 'fixture@example.com';
function registration(approved) {
  return Response.json({ authProvider:'jar-medical.tech', accountEmail:email, token:'ephemeral',
    expiresAt:Date.now()+60000, approved }, { status:201 });
}

test('Voice installer contains no Compute page, worker, trainer, sandbox or models', () => {
  const { build } = JSON.parse(readFileSync('package.json'));
  assert.deepEqual(build.extraResources.map(x => x.to), ['voice-helper']);
  for (const file of build.files) assert.doesNotMatch(file, /compute\.|worker|supervisor|sandbox|wasm|model/i);
  assert.doesNotMatch(readFileSync('app/renderer/index.html','utf8'), /compute/i);
});

test('only explicit launch after approval downloads anything, and network loss closes access', async t => {
  const paths = [];
  let online = true, closed = 0;
  const access = new AccountAccess({ onChange() {}, close() { closed++; }, fetchImpl: async (url, opts) => {
    assert.equal(new URL(url).origin, PRODUCTION_COORDINATOR);
    assert.equal(opts.redirect,'error');
    paths.push(new URL(url).pathname);
    if (!online) throw new Error('offline');
    if (url.endsWith('register')) return registration(false);
    assert.equal(opts.headers.Authorization, 'Bearer ephemeral');
    if (url.endsWith('access')) return Response.json({approved:true});
    return new Response(null, {status:403});
  } });
  t.after(() => access.clear());
  await assert.rejects(access.download());
  await access.exchange('fixture',email);
  await assert.rejects(access.download());
  await access.refresh();
  assert.equal(access.status,'approved');
  assert.deepEqual(paths,['/v1/workers/register','/v1/compute/access']);
  await assert.rejects(access.download(), /unavailable/);
  assert.equal(paths.at(-1),'/v1/compute/module');
  assert.equal(access.status,'pending');
  await access.refresh();
  const before = closed;
  online = false;
  await access.refresh();
  assert.ok(closed > before);
  await assert.rejects(access.download());
});

test('sign out while login is in flight discards and revokes a late approval', async () => {
  const {promise,resolve} = Promise.withResolvers();
  let logout;
  const access = new AccountAccess({ onChange() {}, close() {}, fetchImpl:async (url, opts) => {
    if (url.endsWith('register')) return promise;
    logout = opts.headers.Authorization;
  } });
  const result = access.exchange('fixture',email);
  access.clear();
  resolve(registration(true));
  await result;
  assert.equal(access.session,null);
  assert.equal(logout,'Bearer ephemeral');
  await assert.rejects(access.download());
});

test('wrong account and expired sessions cannot launch', async () => {
  const access = new AccountAccess({ onChange() {}, close() {}, fetchImpl: async () => registration(true) });
  await access.exchange('fixture','other@example.com');
  assert.equal(access.status,'offline');
  await access.exchange('fixture',email);
  access.session.expiresAt = Date.now()-1;
  await assert.rejects(access.download());
  await access.refresh();
  assert.equal(access.session,null);
});

test('signed payloads have to match the pinned key, request nonce and module type', () => {
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  function signed(type) {
    const payload = JSON.stringify({html:'fixture',nonce:'request',type});
    return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
  }
  const doc = signed('jar-compute-v1');
  assert.equal(verifyModule(doc,'request',publicKey),'fixture');
  assert.throws(() => verifyModule(doc,'request'));
  assert.throws(() => verifyModule(doc,'different',publicKey));
  assert.throws(() => verifyModule({...doc,payload:doc.payload+' '},'request',publicKey));
  assert.throws(() => verifyModule(signed('other'),'request',publicKey));
});
