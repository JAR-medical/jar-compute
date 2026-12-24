import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AccountSession, parseCode } from '../app/voice/account.mjs';
import { VoiceApi } from '../app/voice/api.mjs';
import { createCalls } from '../app/voice/calls.mjs';
import { VoiceStore } from '../app/voice/store.mjs';
import { buckets, sourceName, total, usageRows } from '../app/voice/usage.mjs';
import { USER, startStandIn } from './stand-in.mjs';

const box = (value = '') => ({ get: () => value, set: async (next) => { value = next; } });

async function setUp(t, options) {
  const server = await startStandIn(options);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-account-'));
  t.after(async () => { await server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let time = Date.now();
  const kept = box(), secret = box();
  const session = new AccountSession({ secret: kept, url: server.url, now: () => time });
  const store = new VoiceStore(dir);
  const api = new VoiceApi({ baseUrl: server.url, getKey: async () => secret.get() });
  const saved = [];
  const calls = createCalls({
    store, api, controller: {}, secret, session, deviceName: 'JAR Auris (test)', copyText: async () => {}, saveFile: async (name, content) => { saved.push([name, content]); return name; },
    notePdf: async (note) => `pdf of ${note.id}`, changed() {}, historyChanged() {},
  });
  return { server, state: server.state, session, kept, secret, store, calls, saved, later: (ms) => { time += ms; } };
}
const signIn = (calls) => calls.signIn({ email: USER.email, password: USER.password });

test('signing in keeps a session for the dashboard, and signing out ends it on the server', async (t) => {
  const { state, session, kept, secret, store, calls } = await setUp(t);
  await signIn(calls);
  assert.match(secret.get(), /^jar_sk_/);
  assert.equal(session.saved.email, USER.email);
  assert.equal(store.data.account.keyId, state.keys[0].id);
  assert.equal(state.sessions.size, 1);
  assert.doesNotMatch(kept.get(), /access-/, 'the short-lived token stays in memory');
  await calls.signOut();
  assert.equal(secret.get() + kept.get(), '');
  assert.equal(state.sessions.size + state.refresh.size, 0);
  assert.ok(state.keys[0].revoked_at, 'the key of this device takes up no place in the plan');
  assert.equal(store.data.account, null);
});

test('a key that can’t be revoked when signing out is revoked with the next sign-in', async (t) => {
  const { state, secret, store, calls } = await setUp(t);
  await signIn(calls);
  const [{ id }] = state.keys;
  state.offline = true;
  await calls.signOut();
  assert.deepEqual([secret.get(), store.data.account], ['', { keyId: id }]);
  state.offline = false;
  await signIn(calls);
  assert.deepEqual(state.keys.map((k) => Boolean(k.revoked_at)), [false, true]);
});

test('signing in again while the last sign-out is still running wins', async (t) => {
  const { state, session, secret, store, calls } = await setUp(t);
  await signIn(calls);
  const leaving = calls.signOut();
  await signIn(calls);
  await leaving;
  assert.match(secret.get(), /^jar_sk_/);
  assert.ok(session.saved);
  assert.equal(store.data.account.keyId, state.keys.find((k) => !k.revoked_at).id);
});

test('revoking the key of this device signs it out', async (t) => {
  const { state, session, secret, store, calls } = await setUp(t);
  await signIn(calls);
  await calls.dashboard({ action: 'revokeKey', id: store.data.account.keyId });
  assert.deepEqual([secret.get(), session.saved, store.data.account, state.refresh.size], ['', null, null, 0]);
});

test('a pasted key is only kept if the service accepts it', async (t) => {
  const { state, store, secret, calls } = await setUp(t);
  const key = `jar_sk_${'a'.repeat(64)}`;
  state.status = 401;
  await assert.rejects(calls.useKey({ key }), /isn’t valid/);
  assert.equal(secret.get(), '');
  assert.equal(store.data.account, null);
  state.status = 200;
  await calls.useKey({ key: ` ${key}\n` });
  assert.equal(secret.get(), key);
  assert.equal(store.data.account.source, 'key');
});

test('an expired session is renewed once, also when several requests need it', async (t) => {
  const { state, session, calls, later } = await setUp(t);
  await signIn(calls);
  const first = session.saved.refresh;
  later(2 * 60 * 60 * 1000);
  const before = state.requests.length;
  await Promise.all([session.rpc('get_my_billing'), session.rpc('get_my_billing'), session.mine('api_keys', 'select=id')]);
  assert.equal(state.requests.slice(before).filter(([, p]) => p === '/auth/v1/token').length, 1);
  assert.notEqual(session.saved.refresh, first);
  await session.rpc('get_my_billing');
});

test('a session that was ended elsewhere asks for a new sign-in and leaves dictation alone', async (t) => {
  const { state, session, secret, calls } = await setUp(t);
  await signIn(calls);
  state.sessions.clear();
  state.refresh.clear();
  const result = await calls.dashboard({ action: 'load', days: 30 });
  assert.equal(result.signedIn, false);
  assert.match(result.errors.billing, /Sign in again/);
  assert.equal(session.saved, null);
  assert.match(secret.get(), /^jar_sk_/);
  assert.ok(result.dictation, 'the dictations are counted by API key');
});

test('without a connection the session stays', async (t) => {
  const { state, session, calls } = await setUp(t);
  await signIn(calls);
  state.offline = true;
  const result = await calls.dashboard({ action: 'load', days: 7 });
  assert.equal(result.signedIn, true);
  assert.match(result.errors.keys, /Can’t reach/);
  assert.match(result.errors.dictation, /Can’t reach/);
  assert.ok(session.saved);
});

test('if the plan has no key left, the user chooses one to replace', async (t) => {
  const { state, session, secret, calls } = await setUp(t);
  state.maxKeys = 1;
  state.keys = [{ id: 'aaaa', name: 'Website', prefix: 'jar_sk_1234567', created_at: '2026-12-01T00:00:00Z', last_used_at: null, revoked_at: null }];
  const { keys } = await signIn(calls);
  assert.deepEqual(keys.map((k) => k.name), ['Website']);
  assert.equal(secret.get(), '', 'not signed in yet');
  await calls.signIn({ replace: keys[0].id });
  assert.match(secret.get(), /^jar_sk_/);
  assert.ok(session.saved);
  assert.ok(state.keys.find((k) => k.id === 'aaaa').revoked_at);
  await assert.rejects(calls.signIn({ replace: 'aaaa' }), /Sign in again/);
});

test('giving up on that choice ends the session', async (t) => {
  const { state, calls } = await setUp(t);
  state.maxKeys = 0;
  assert.deepEqual((await signIn(calls)).keys, []);
  calls.stopWaiting();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(state.sessions.size, 0);
});

test('the dashboard loads the period twice and shows only the own rows', async (t) => {
  const { state, calls, store } = await setUp(t, { demo: true });
  await signIn(calls);
  const r = await calls.dashboard({ action: 'load', days: 30 });
  assert.deepEqual(r.errors, {});
  const from = new Date(Date.now() - 59 * 86400000).toISOString().slice(0, 10);
  assert.ok(r.usage.length > 30 && r.usage.every((row) => row.day >= from));
  assert.ok(r.dictation.usage.length > 30 && r.dictation.usage.every((row) => row.day >= from));
  assert.equal(r.profile.full_name, 'Anna Example');
  assert.equal(r.keys.length, state.keys.length);
  assert.equal(store.stats.allowance.limitSeconds, 3600);
  assert.equal(store.stats.allowance.usedSeconds, r.billing.used_seconds, 'one count for dictations and API keys');
  assert.equal((await calls.dashboard({ action: 'load', days: 12 })).days, 30, 'only the offered periods');
});

test('dictations and requests with other keys are one usage', async (t) => {
  const { state, calls, saved } = await setUp(t);
  await signIn(calls);
  const day = new Date().toISOString().slice(0, 10), [own] = state.keys;
  state.keys.push({ ...own, id: 'bbbb', name: 'Field app', prefix: 'jar_sk_other' });
  const row = (id, request_count, audio_seconds) => ({ day, api_key_id: id, model: 'm', request_count, audio_seconds, error_count: 0 });
  state.usage = [row(own.id, 2, 60), row('bbbb', 3, 90), row(null, 1, 30)];
  const r = await calls.dashboard({ action: 'load', days: 30 });
  const signedIn = usageRows(r), withKey = usageRows({ dictation: r.dictation });
  for (const rows of [signedIn, withKey]) {
    assert.deepEqual(total(rows), { requests: 6, seconds: 180, errors: 0 });
    assert.equal(buckets(rows, 30).at(-1).seconds, 180);
  }
  const names = [own.name, 'Field app', 'Playground'];
  assert.deepEqual(signedIn.map((u) => sourceName(u, r.keys)), names);
  assert.deepEqual(withKey.map((u) => sourceName(u)), names, 'with only an API key, the server says the names');
  await calls.dashboard({ action: 'export', days: 30 });
  assert.match(saved.at(-1)[1], /Field app/);
  // A server that still counts dictations apart. They are added once.
  state.apart = [{ day, requests: 4, seconds: 40, errors: 0 }];
  const old = await calls.dashboard({ action: 'load', days: 30 });
  assert.equal(old.dictation.usage, null, 'the dashboard shows two allowances then');
  assert.equal(total(usageRows(old)).seconds, 220);
  const apart = { days: [{ day, requests: 4, seconds: 40, errors: 0 }] };
  assert.equal(total(usageRows({ dictation: apart, usage: r.usage })).seconds, 220);
  assert.equal(sourceName(usageRows({ dictation: apart })[0]), 'JAR Auris');
});

test('more than a thousand usage rows are read page by page', async (t) => {
  const { state, calls } = await setUp(t);
  await signIn(calls);
  const day = new Date().toISOString().slice(0, 10);
  state.usage = Array.from({ length: 2300 }, () => ({ day, api_key_id: null, model: 'm', request_count: 1, audio_seconds: 1, error_count: 0 }));
  assert.equal((await calls.dashboard({ action: 'load', days: 7 })).usage.length, 2300);
});

test('keys, codes, plans and the profile can be changed', async (t) => {
  const { state, secret, session, calls } = await setUp(t);
  await signIn(calls);
  const { key } = await calls.dashboard({ action: 'createKey', name: ' Field app ' });
  assert.match(key, /^jar_sk_/);
  assert.equal(state.keys[0].name, 'Field app');
  await calls.dashboard({ action: 'revokeKey', id: state.keys[0].id });
  assert.ok(state.keys[0].revoked_at);
  assert.deepEqual(await calls.dashboard({ action: 'redeem', code: 'jar-k7qm-4xpa-9trw' }), { cents: 1000, services: ['compute'] });
  await assert.rejects(calls.dashboard({ action: 'redeem', code: 'JAR-K7QM-4XPA-9TRW' }), /doesn’t exist/);
  await assert.rejects(calls.dashboard({ action: 'redeem', code: 'hello' }), /twelve characters/);
  await calls.dashboard({ action: 'requestPlan', plan: 'pro', message: 'For exercises' });
  await assert.rejects(calls.dashboard({ action: 'requestPlan', plan: 'pro' }), /already asked/);
  await calls.dashboard({ action: 'saveProfile', name: 'Anna B.', organization: 'JAR' });
  assert.equal(state.profile.full_name, 'Anna B.');
  await assert.rejects(calls.dashboard({ action: 'saveProfile', name: '', organization: 'JAR' }), /Enter your name/);
  await assert.rejects(calls.dashboard({ action: 'constructor' }), /Unknown action/);
  // Revoking the key of this device signs it out.
  await calls.dashboard({ action: 'revokeKey', id: state.keys.find((k) => !k.revoked_at).id });
  assert.equal(secret.get(), '');
  assert.equal(session.saved, null);
});

test('an older transcription service only leaves its own numbers out', async (t) => {
  const { state, calls } = await setUp(t);
  await signIn(calls);
  state.usageMissing = true;
  const r = await calls.dashboard({ action: 'load', days: 7 });
  assert.equal(r.dictation, null);
  assert.deepEqual(r.errors, {});
});

test('codes are read however they were typed', () => {
  assert.equal(parseCode('jar k7qm 4xpa 9trw'), 'K7QM4XPA9TRW');
  assert.equal(parseCode('JAR-OOOO-IIII-LLLL'), '000011111111');
  assert.equal(parseCode('JAR-K7QM'), null);
  assert.equal(parseCode('https://dashboard.jar-medical.tech/'), null);
});

test('notes are exported, backed up and restored on another device', async (t) => {
  const { store, calls, saved } = await setUp(t);
  const note = calls.save({ kind: 'notes', entry: { title: 'Plan', text: '☐ Tents', pinned: true } });
  calls.save({ kind: 'notes', entry: { text: 'Second note' } });
  calls.save({ kind: 'dictionary', entry: { word: 'TriARge' } });
  calls.save({ kind: 'snippets', entry: { trigger: 'my address', text: 'Street 1' } });
  store.record({ id: 'one', at: 5, ms: 1000, status: 'ok', text: 'Hello', words: 1, app: { id: 'a', name: 'Mail' }, category: 'email' });
  store.updateSettings({ theme: 'dark', languages: ['de'] });
  assert.equal(await calls.exportNote({ id: note.id, as: 'md' }), 'Plan.md');
  assert.equal(await calls.exportNote({ id: note.id, as: 'pdf' }), 'Plan.pdf');
  assert.deepEqual(saved.map(([, c]) => c), ['# Plan\n\n- [ ] Tents\n', `pdf of ${note.id}`]);
  await calls.exportNotes();
  assert.equal(saved[2][1], '# Plan\n\n- [ ] Tents\n\n---\n\n# Second note\n');
  await calls.backup();
  const file = saved[3][1];

  const other = await setUp(t);
  other.calls.save({ kind: 'dictionary', entry: { word: 'triarge' } });
  const added = other.calls.restore({ text: file });
  assert.deepEqual(added, { notes: 2, dictionary: 0, snippets: 1, history: 1 });
  assert.equal(other.store.notes.find((n) => n.id === note.id).pinned, true);
  assert.equal(other.store.settings.theme, 'dark');
  assert.deepEqual(other.store.settings.languages, ['de']);
  assert.deepEqual(other.calls.restore({ text: file }), { notes: 0, dictionary: 0, snippets: 0, history: 0 }, 'twice changes nothing');
  assert.throws(() => other.calls.restore({ text: '{"app":"x"}' }), /isn’t a JAR Auris backup/);
  assert.throws(() => other.calls.restore({ text: 'no json' }), /isn’t a JAR Auris backup/);
});

test('several words are added at once', async (t) => {
  const { store, calls } = await setUp(t);
  calls.save({ kind: 'dictionary', entry: { word: 'MANV' } });
  assert.deepEqual(calls.addWords({ text: 'manv, Suprarenin\n\n TriARge ;Suprarenin' }), { added: 2, known: 1 });
  assert.equal(store.data.dictionary.length, 3);
});
