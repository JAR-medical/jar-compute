import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AccountAccess, verifyControls, verifyModule, PRODUCTION_COORDINATOR } from '../app/access.mjs';

const email = 'fixture@example.com';
function registration(approved) {
  return Response.json({ authProvider:'jar-medical.tech', accountEmail:email, token:'ephemeral',
    expiresAt:Date.now()+60000, approved }, { status:201 });
}

test('the installer contains the speech program, but no Compute page, worker, trainer, sandbox or models', () => {
  const { build } = JSON.parse(readFileSync('package.json'));
  assert.deepEqual(build.extraResources.map(x => x.to), ['voice-helper', 'whisper']);
  assert.doesNotMatch(build.extraResources[1].filter.join(' '), /model|\.bin/i);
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
  await assert.rejects(access.controls());
  await access.exchange('fixture',email);
  await assert.rejects(access.controls());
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
  await access.refresh();
  assert.equal(closed, before, 'a short problem must not stop a download or a job');
  assert.equal(access.status, 'approved');
  online = true;
  await access.refresh(); // an answer starts the count again
  online = false;
  await access.refresh();
  await access.refresh();
  assert.equal(closed, before);
  await access.refresh();
  assert.ok(closed > before);
  await assert.rejects(access.download());
});

test('a server that restarts does not end the approval, but a withdrawn approval does at once', async t => {
  let answer = () => Response.json({ approved: true });
  const access = new AccountAccess({ onChange() {}, close() {}, fetchImpl: async (url) => (url.endsWith('register') ? registration(true) : answer()) });
  t.after(() => access.clear());
  await access.exchange('fixture', email);
  answer = () => new Response(null, { status: 502 });
  await access.refresh();
  assert.equal(access.status, 'approved');
  answer = () => Response.json({ approved: false });
  await access.refresh();
  assert.equal(access.status, 'pending');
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

test('approved controls accept signed text only, separate from the dashboard', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const labels = { title:'Tool', description:'Info', activate:'Start', open:'View' };
  function signed(change = {}) {
    const payload = JSON.stringify({ type:'jar-controls-v1', nonce:'n', ...labels, ...change });
    return { payload, signature:sign(null, Buffer.from(payload), privateKey).toString('base64') };
  }
  assert.deepEqual(verifyControls(signed({ html:'ignored' }), 'n', publicKey), labels);
  assert.throws(() => verifyControls(signed(), 'other', publicKey));
  assert.throws(() => verifyControls(signed(), 'n'));
  assert.throws(() => verifyModule(signed(), 'n', publicKey));
  assert.throws(() => verifyControls(signed({ type:'jar-compute-v1' }), 'n', publicKey));
  assert.throws(() => verifyControls(signed({ activate:{} }), 'n', publicKey));
});

test('opening approved settings requests only controls and handles revoked access', async t => {
  const paths = [];
  const access = new AccountAccess({ onChange() {}, close() {}, fetchImpl: async (url, opts) => {
    paths.push(new URL(url).pathname);
    if (url.endsWith('register')) return registration(true);
    assert.equal(opts.headers.Authorization, 'Bearer ephemeral');
    return new Response(null, {status:403});
  } });
  t.after(() => access.clear());
  await access.exchange('fixture',email);
  assert.deepEqual(paths,['/v1/workers/register']);
  await assert.rejects(access.controls(), /unavailable/);
  assert.equal(access.status, 'pending');
  await assert.rejects(access.download());
  assert.deepEqual(paths,['/v1/workers/register','/v1/compute/controls']);
});
