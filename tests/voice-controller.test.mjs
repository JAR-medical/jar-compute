import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ApiError } from '../app/voice/api.mjs';
import { CONDITIONS } from '../app/voice/conditions.mjs';
import { DictationController, TAP_MS } from '../app/voice/controller.mjs';
import { VoiceStore } from '../app/voice/store.mjs';

function setup(t, { replies = [], audio = {}, settings = {}, signedIn = true, app = { id: 'com.apple.mail', name: 'Mail' } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-voice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new VoiceStore(dir);
  store.updateSettings({ conditions: CONDITIONS, ...settings });
  const clock = { t: Date.now() };
  const calls = { api: [], warm: 0, inserted: [], recorder: [], notices: [] };
  const c = new DictationController({
    store,
    now: () => clock.t,
    signedIn: () => signedIn,
    getApp: async () => app,
    recorder: {
      start: async (id) => { calls.recorder.push('start'); if (audio.startError) throw new Error(audio.startError); },
      stop: async () => { calls.recorder.push('stop'); return { wav: Buffer.from('RIFF'), durationMs: 3000, peak: 0.2, ...audio }; },
      discard: async () => { calls.recorder.push('discard'); },
    },
    api: {
      warm: async () => { calls.warm++; return true; },
      transcribe: async (req) => {
        calls.api.push(req);
        const next = replies.length > 1 ? replies.shift() : replies[0];
        const r = typeof next === 'function' ? await next(req) : next;
        if (r instanceof Error) throw r;
        return { language: 'en', durationMs: 3000, backend: 'jar-compute', latencyMs: 400, ...r };
      },
    },
    insert: async (x) => { calls.inserted.push(x); return { pasted: true }; },
  });
  c.on('notice', (n) => calls.notices.push(n));
  const press = (id, ms) => { c.handle({ ev: 'down', id }); clock.t += ms; c.handle({ ev: 'up', id }); };
  return { store, c, calls, clock, press };
}

test('hold, speak, release inserts the text once and records it', async (t) => {
  const { c, calls, press, store } = setup(t, { replies: [{ text: ' um, the report is ready.' }] });
  press('ptt', 2000);
  await c.queue;
  assert.deepEqual(calls.inserted.map((i) => i.text), ['The report is ready. ']);
  assert.equal(c.getState().phase, 'idle');
  assert.equal(store.history[0].raw, 'um, the report is ready.');
  assert.equal(store.history[0].category, 'email');
  const i = store.insights();
  assert.deepEqual([i.words, i.fixes, i.requests, i.streak, i.categories.email], [4, 1, 1, 1, 4]);
});

test('signed out, nothing is recorded and the user hears why at once', async (t) => {
  const { c, calls, press } = setup(t, { signedIn: false });
  const said = () => calls.notices.map((n) => [n.text, n.action]);
  c.handle({ ev: 'down', id: 'ptt' });
  c.handle({ ev: 'other' }); // Fn+Arrow
  c.handle({ ev: 'up', id: 'ptt' });
  press('ptt', 80);
  await new Promise((r) => setTimeout(r, TAP_MS + 60));
  assert.deepEqual(said(), []);
  c.handle({ ev: 'down', id: 'ptt' });
  await new Promise((r) => setTimeout(r, TAP_MS + 60));
  c.handle({ ev: 'up', id: 'ptt' });
  c.toggleHands();
  assert.deepEqual(said(), Array(2).fill(['Sign in to start dictating.', 'account']));
  assert.deepEqual([calls.recorder, c.getState().phase], [[], 'idle']);
});

test('double tap starts hands-free, another press ends it', async (t) => {
  const { c, calls, clock, press } = setup(t, { replies: [{ text: 'Hands free.' }] });
  press('ptt', 80);
  clock.t += 120;
  press('ptt', 80);
  assert.deepEqual([c.getState().phase, c.getState().mode], ['recording', 'hands']);
  clock.t += 5000;
  press('ptt', 80);
  await c.queue;
  assert.equal(calls.inserted.length, 1);
  assert.equal(c.getState().phase, 'idle');
});

test('the hands-free shortcut starts and stops, although it contains the hold key', async (t) => {
  const { c, calls, clock } = setup(t, { replies: [{ text: 'One.' }] });
  const chord = () => {
    for (const [ev, id] of [['down', 'ptt'], ['down', 'hands'], ['up', 'hands'], ['up', 'ptt']]) { c.handle({ ev, id }); clock.t += 30; }
  };
  for (const round of [1, 2]) {
    chord();
    assert.deepEqual([c.getState().phase, c.getState().mode], ['recording', 'hands']);
    clock.t += 3000;
    chord();
    assert.notEqual(c.getState().phase, 'recording');
    await c.queue;
    assert.deepEqual([c.getState().phase, calls.inserted.length], ['idle', round]);
  }
});

test('holding and adding the hands-free key locks the recording', async (t) => {
  const { c, calls, clock } = setup(t, { replies: [{ text: 'Locked.' }] });
  c.handle({ ev: 'down', id: 'ptt' });
  clock.t += 500;
  c.handle({ ev: 'down', id: 'hands' });
  c.handle({ ev: 'up', id: 'hands' });
  c.handle({ ev: 'up', id: 'ptt' });
  assert.equal(c.getState().mode, 'hands');
  c.handle({ ev: 'down', id: 'hands' });
  await c.queue;
  assert.equal(calls.inserted.length, 1);
});

test('another key right after the shortcut cancels silently', async (t) => {
  const { c, calls, clock } = setup(t, { replies: [{ text: 'x' }] });
  c.handle({ ev: 'down', id: 'ptt' });
  clock.t += 100;
  c.handle({ ev: 'other' });
  c.handle({ ev: 'up', id: 'ptt' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([c.getState().phase, calls.api.length, calls.notices.length], ['idle', 0, 0]);
  assert.ok(calls.recorder.includes('discard'));
});

test('cancel can be undone', async (t) => {
  const { c, calls } = setup(t, { replies: [{ text: 'Bring it back.' }] });
  c.toggleHands();
  c.handle({ ev: 'down', id: 'cancel' });
  assert.equal(calls.notices[0].action, 'undo');
  assert.equal(calls.api.length, 0);
  await c.undoCancel();
  assert.equal(calls.inserted[0].text, 'Bring it back. ');
  await c.undoCancel(); // nothing left to undo
  assert.equal(calls.inserted.length, 1);
});

test('two dictations are inserted in the order they were spoken', async (t) => {
  let release;
  const slow = new Promise((r) => { release = r; });
  const { c, calls, press } = setup(t, { replies: [async () => { await slow; return { text: 'First.' }; }, { text: 'Second.' }] });
  press('ptt', 1000);
  press('ptt', 1000);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.inserted.length, 0);
  release();
  await c.queue;
  assert.deepEqual(calls.inserted.map((i) => i.text), ['First. ', 'Second. ']);
});

test('a failed request keeps the audio for a retry and removes it afterwards', async (t) => {
  const { c, calls, press, store } = setup(t, { replies: [new ApiError('offline', 'Can’t reach it.'), { text: 'Now it works.' }] });
  press('ptt', 1500);
  await c.queue;
  const [entry] = store.history;
  assert.equal(entry.status, 'failed');
  assert.equal(calls.notices.at(-1).action, 'retry');
  assert.ok(store.readAudio(entry.id));
  await c.retry(entry.id, { insert: true });
  assert.equal(store.find(entry.id).status, 'ok');
  assert.equal(store.history.length, 1);
  assert.equal(store.readAudio(entry.id), null);
  assert.equal(calls.inserted[0].text, 'Now it works. ');
});

test('giving up on a slow transcription keeps the recording', async (t) => {
  const never = ({ signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); });
  const { c, calls, press, store } = setup(t, { replies: [never, { text: 'Second try.' }] });
  press('ptt', 1500);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(c.getState().phase, 'processing');
  c.giveUp();
  await c.queue;
  assert.equal(c.getState().phase, 'idle');
  assert.match(store.history[0].error, /Stopped/);
  await c.retry(store.history[0].id);
  assert.equal(store.history[0].text, 'Second try.');
  assert.equal(calls.inserted.length, 0);
});

test('recordings that are not needed any more are released', async (t) => {
  const { c, clock, press } = setup(t, { settings: { retention: 'never' }, replies: [{ text: 'Fine.' }, new ApiError('offline', 'x'), new ApiError('offline', 'x')] });
  const gone = [];
  c.recorder.forget = (id) => gone.push(id);
  const ids = [];
  c.on('state', () => { if (c.rec && !ids.includes(c.rec.id)) ids.push(c.rec.id); });
  for (let i = 0; i < 3; i++) { press('ptt', 1000); await c.queue; }
  assert.deepEqual(gone, [ids[0], ids[1]]); // sent, then replaced by a newer failure. The last one can still be retried.
  c.toggleHands();
  clock.t += 1000;
  c.cancel();
  c.toggleHands(); // Undo is no longer offered
  c._discard();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(gone.at(-1), ids[3]);
});

test('with history off nothing is written, but retry still works in this session', async (t) => {
  const { c, calls, press, store } = setup(t, { settings: { retention: 'never' }, replies: [new ApiError('timeout', 'Slow.'), { text: 'Private.' }] });
  press('ptt', 1500);
  await c.queue;
  assert.equal(fs.readdirSync(store.audioDir).length, 0);
  await c.retry(calls.notices.at(-1).id, { insert: true });
  assert.equal(calls.inserted[0].text, 'Private. ');
  assert.equal(store.history.length, 0);
  await c.pasteLast();
  assert.equal(calls.inserted.length, 2);
});

test('silence is not sent and microphone errors are shown', async (t) => {
  const quiet = setup(t, { audio: { peak: 0.0001 }, replies: [{ text: 'x' }] });
  quiet.press('ptt', 1500);
  await quiet.c.queue;
  assert.equal(quiet.calls.api.length, 0);
  assert.match(quiet.calls.notices[0].text, /No speech/);

  const broken = setup(t, { audio: { startError: 'Microphone blocked.' }, replies: [{ text: 'x' }] });
  broken.c.handle({ ev: 'down', id: 'ptt' });
  await new Promise((r) => setImmediate(r));
  assert.equal(broken.c.getState().phase, 'idle');
  assert.match(broken.calls.notices[0].text, /blocked/);
});

test('a microphone that fails after the key was released still says so', async (t) => {
  const { c, calls, press } = setup(t, { audio: { startError: 'Microphone blocked.' }, replies: [{ text: 'x' }] });
  press('ptt', 1500);
  await c.queue;
  assert.deepEqual(calls.notices.map((n) => n.text), ['Microphone blocked.']);
  assert.equal(c.getState().phase, 'idle');
});

test('paste last follows what happened to the text in History', async (t) => {
  const { c, calls, press, store } = setup(t, { settings: { trailingSpace: false }, replies: [{ text: 'First.' }, { text: 'Second.' }] });
  for (let i = 0; i < 2; i++) { press('ptt', 1000); await c.queue; }
  const pasted = async () => { await c.pasteLast(); return calls.inserted.at(-1).text; };
  assert.equal(await pasted(), 'Second.');
  const [second, first] = store.history;
  store.record({ ...second, text: 'Second, corrected.' });
  assert.equal(await pasted(), 'Second, corrected.');
  store.deleteEntry(second.id);
  assert.equal(await pasted(), 'First.');
  store.deleteEntry(first.id);
  const before = calls.inserted.length;
  await c.pasteLast();
  assert.equal(calls.inserted.length, before);
  assert.match(calls.notices.at(-1).text, /Nothing dictated/);
});

test('language choice: one is sent, several re-check a wrong guess', async (t) => {
  const one = setup(t, { settings: { model: 'general', languages: ['de'] }, replies: [{ text: 'Gut.', language: 'de' }] });
  one.press('ptt', 1000);
  await one.c.queue;
  assert.equal(one.calls.api[0].language, 'de');
  const many = setup(t, { settings: { model: 'general', languages: ['de', 'en'] }, replies: [{ text: 'Goed.', language: 'nl' }, { text: 'Gut.', language: 'de' }] });
  many.press('ptt', 1000);
  await many.c.queue;
  assert.deepEqual(many.calls.api.map((r) => r.language), ['', 'de']);
  assert.equal(many.calls.inserted[0].text, 'Gut. ');
});

test('nothing is recorded or sent before the conditions are accepted, and only a yes to storage is passed on', async (t) => {
  const { store, c, calls, press } = setup(t, { settings: { model: 'general', conditions: null, languages: ['de', 'en'] }, replies: [{ text: 'Eins.', language: 'de' }, { text: 'Zwei.', language: 'fr' }, { text: 'Zwei.', language: 'de' }] });
  for (const wrong of [true, 'yes', CONDITIONS + 1, { version: CONDITIONS }]) store.updateSettings({ conditions: wrong });
  assert.equal(store.settings.conditions, null);
  c.toggleHands();
  c.handle({ ev: 'down', id: 'ptt' });
  await new Promise((r) => setTimeout(r, TAP_MS + 60));
  c.handle({ ev: 'up', id: 'ptt' });
  store.record({ id: 'old', at: 1, ms: 1000, app: {}, category: 'other', status: 'failed', text: '', error: 'x' });
  store.keepAudio('old', Buffer.from('RIFF'));
  await c.retry('old');
  await assert.rejects(c.transcribePiece(Buffer.from('RIFF'), 1000), /accept the conditions/);
  assert.deepEqual(calls.notices.map((n) => n.action), Array(3).fill('conditions'));
  assert.deepEqual([calls.recorder, calls.api], [[], []]);

  store.updateSettings({ conditions: CONDITIONS, shareRecordings: 'true' }); // not a switch position
  press('ptt', 1000); await c.queue;
  store.updateSettings({ shareRecordings: true });
  press('ptt', 1000); await c.queue;
  assert.deepEqual(calls.api.map((r) => r.keep), [false, true, true]);
  assert.ok(!('shareRecordings' in (store.backup().settings || {})), 'nor the choice about storage');
  assert.ok(!('conditions' in (store.backup().settings || {})), 'a backup must not carry the acceptance to another device');
});

test('the next account has to accept the conditions, too', (t) => {
  const { store } = setup(t);
  store.setAccount({ email: 'a@example.org', source: 'sign-in' });
  store.updateSettings({ shareRecordings: true });
  store.setAccount({ email: 'a@example.org', source: 'sign-in', keyId: 'new' });
  assert.equal(store.settings.conditions.version, CONDITIONS);
  store.setAccount({ keyId: 'new' }); // signing out
  assert.equal(new VoiceStore(store.dir).settings.conditions, null);
  assert.equal(store.settings.shareRecordings, false);
});

test('the default JAR hypo model sends German with shareRecordings, and JAR hyper leaves free minutes untouched', async (t) => {
  const hypo = setup(t, { settings: { shareRecordings: true }, replies: [{ text: 'Hallo.', language: 'de', backend: 'jar-compute' }] });
  hypo.press('ptt', 1000);
  await hypo.c.queue;
  assert.deepEqual([hypo.calls.api[0].model, hypo.calls.api[0].language, hypo.calls.api[0].keep, hypo.calls.warm], ['jar-hypo', 'de', true, 0]);

  const { store, c, calls, press } = setup(t, { settings: { model: 'jar-hyper', languages: ['fr', 'en'] }, replies: [{ text: 'Hello.', backend: 'private-eu' }, new ApiError('no-model', 'JAR hyper isn’t available right now.'), { text: 'Hello again.' }] });
  store.setAllowance({ limitSeconds: 1800, usedSeconds: 60, remainingSeconds: 1740 });
  press('ptt', 1000);
  await c.queue;
  assert.deepEqual([calls.api[0].model, calls.api[0].language, calls.warm], ['jar-hyper', 'de', 0]);
  assert.equal(store.insights().allowance.remainingSeconds, 1740);
  // A model that went offline is never replaced by itself. The recording is kept, and is sent to what the user chooses next.
  press('ptt', 1000);
  await c.queue;
  assert.equal(calls.api.length, 2);
  const failed = store.history.find((e) => e.status === 'failed');
  store.updateSettings({ model: 'general' });
  await c.retry(failed.id);
  assert.equal(calls.api[2].model, undefined);
  assert.equal(store.find(failed.id).text, 'Hello again.');
});

test('recording stops by itself at the time limit', async (t) => {
  const { c, calls } = setup(t, { replies: [{ text: 'Long talk.' }] });
  c.maxRecordingMs = 30;
  c.toggleHands();
  await new Promise((r) => setTimeout(r, 60));
  await c.queue;
  assert.equal(calls.inserted.length, 1);
});

test('server warmup runs on hands-free immediately and on hold only after the tap window', async (t) => {
  const hands = setup(t, { settings: { model: 'general' }, replies: [{ text: 'Hi.' }] });
  hands.c.toggleHands();
  await new Promise((r) => setImmediate(r));
  assert.equal(hands.calls.warm, 1);
  hands.c.toggleHands();
  await hands.c.queue;

  const cancelled = setup(t, { settings: { model: 'general' }, replies: [{ text: 'x' }] });
  cancelled.c.handle({ ev: 'down', id: 'ptt' });
  cancelled.c.handle({ ev: 'other' });
  await new Promise((r) => setTimeout(r, 240));
  assert.equal(cancelled.calls.warm, 0);

  const hold = setup(t, { settings: { model: 'general' }, replies: [{ text: 'Held.' }] });
  hold.c.handle({ ev: 'down', id: 'ptt' });
  await new Promise((r) => setTimeout(r, 240));
  assert.equal(hold.calls.warm, 1);
  hold.c.finish();
  await hold.c.queue;
});
