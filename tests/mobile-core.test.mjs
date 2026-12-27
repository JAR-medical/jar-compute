import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { CONDITIONS } from '../app/voice/conditions.mjs';
import { bundle, outdated } from '../mobile/build.mjs';

const { 'core.js': source } = await bundle();
const KEY = `jar_sk_${'a'.repeat(64)}`;

/** A phone made of maps. The core runs in an empty context, like JavaScriptCore on iOS, without any web functions. */
function phone(t, { role = 'app', platform = 'ios', files = new Map(), key = KEY, replies = [{ text: 'Hello from the phone.' }], field = { before: '', after: '' }, app = null, slowStop = false, accepted = true } = {}) {
  if (accepted) {
    const saved = JSON.parse(files.get('voice/voice.json') || '{}');
    files.set('voice/voice.json', JSON.stringify({ ...saved, settings: { conditions: { version: CONDITIONS, at: 1 }, shareRecordings: true, ...saved.settings } }));
  }
  const timers = new Set();
  const seen = { http: [], inserted: [], copied: [], notices: [], pages: [], states: [] };
  const world = { files, key, seen, field, replies, audio: { durationMs: 2000, peak: 0.2 }, recording: null };
  const inFolder = (folder) => [...files.keys()].filter((p) => p.startsWith(`${folder}/`)).map((p) => p.slice(folder.length + 1)).filter((p) => !p.includes('/'));
  const slow = {
    record({ file }) { if (world.micError) throw new Error(world.micError); world.recording = file; files.set(file, 'RIFF'); },
    async 'record-stop'() { if (slowStop) await new Promise((r) => setTimeout(r, 40)); world.recording = null; return world.audio; },
    cursor: () => world.field,
    insert(x) { if (!world.field) return { pasted: false }; seen.inserted.push(x); return { pasted: true }; },
    copy: ({ text }) => { seen.copied.push(text); },
    app: () => app,
    permission: ({ kind }) => { seen.permission = kind; },
    'open-url': ({ url }) => { seen.url = url; },
    'save-file': ({ name, text }) => { seen.saved = text; return name; },
    'http-abort': ({ id }) => { world.aborted = id; world.abort?.(new Error('aborted')); },
    async http(req) {
      if (req.url.endsWith('/v1/audio/warmup')) { seen.warm = (seen.warm || 0) + 1; return { status: 200, headers: {}, body: '{}' }; }
      const upload = req.parts?.find((p) => p.path);
      seen.http.push({ ...req, audio: upload && files.get(upload.path) });
      const reply = replies.length > 1 ? replies.shift() : replies[0];
      if (reply === 'hang') return new Promise((_, reject) => { world.abort = reject; });
      if (reply === 'offline') throw new Error('offline');
      const { status = 200, ...body } = reply;
      return { status, headers: { 'x-jar-backend': 'jar-compute' }, body: JSON.stringify({ language: 'en', duration: 2, ...body }) };
    },
  };
  const JarHost = {
    read: (p) => files.get(p) ?? null,
    write: (p, text) => { files.set(p, text); return true; },
    move: (a, b) => { if (!files.has(a)) return false; files.set(b, files.get(a)); files.delete(a); return true; },
    remove: (p) => { files.delete(p); },
    exists: (p) => files.has(p),
    list: (folder) => JSON.stringify(inFolder(folder)),
    makeFolder() {},
    uuid: () => crypto.randomUUID(),
    getKey: () => world.key,
    setKey: (k) => { world.key = k; },
    timer: (id, ms) => { const timer = setTimeout(() => { timers.delete(timer); world.core.timer(id); }, ms); timers.add(timer); },
    ask(id, name, json) {
      Promise.resolve().then(() => slow[name](JSON.parse(json))).then((v) => world.core.answer(id, null, JSON.stringify(v ?? null)), (e) => world.core.answer(id, e.message, null));
    },
    emit(name, json) {
      const value = JSON.parse(json);
      if (name === 'page-reply') { world.waiting.get(value.id)(value.value); world.waiting.delete(value.id); }
      else if (name === 'notice') seen.notices.push(value);
      else if (name === 'page') {
        seen.pages.push(value);
        if (value.event !== 'ask') return;
        const { id, name: question, arg } = value.value;
        if (question === 'insert') seen.typed = arg.text;
        void world.page('answer', { id, value: question === 'cursor' ? { before: 'Note:', after: '' } : { pasted: true } });
      }
      else if (name === 'dictation') { seen.states.push(value); world.phase = value.phase; }
      else if (name === 'settings') world.settings = value;
    },
  };
  t.after(() => { for (const timer of timers) clearTimeout(timer); });
  world.waiting = new Map();
  const context = vm.createContext({ JarHost });
  vm.runInContext(source, context);
  world.core = context.JarCore;
  world.core.start(JSON.stringify({ role, platform, device: 'Test phone', version: '9.9.9', baseUrl: 'https://voice.test' }));
  let id = 0;
  world.page = (name, arg) => new Promise((resolve) => { world.waiting.set(++id, resolve); world.core.page(id, name, JSON.stringify(arg ?? {})); });
  world.run = (name, arg) => world.core.run(name, JSON.stringify(arg ?? {}));
  world.until = async (check) => { for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(check(), String(check)); };
  world.idle = () => world.until(() => world.phase === 'idle');
  world.dictate = async (arg = {}) => {
    world.run('dictate', { action: 'toggle' });
    await world.until(() => world.recording);
    world.run('dictate', { action: 'finish', ...arg });
    await world.idle();
  };
  world.json = (name) => JSON.parse(files.get(`voice/${name}.json`) || 'null');
  world.recordings = () => [...files.keys()].filter((p) => p.endsWith('.wav'));
  return world;
}

test('a dictation is uploaded from its file, inserted, kept in the history and the recording is deleted', async (t) => {
  const p = phone(t, { platform: 'android', app: { id: 'com.google.android.gm', name: 'Gmail' }, field: { before: 'Hi Anna,', after: ' Bye' } });
  await p.page('settings', { languages: ['de'] });
  await p.page('save', { kind: 'dictionary', entry: { word: 'TriARge' } });
  await p.dictate();
  const [req] = p.seen.http;
  assert.equal(req.url, 'https://voice.test/v1/audio/transcriptions');
  assert.equal(req.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(req.headers['User-Agent'], 'JAR-Auris/9.9.9');
  assert.equal(req.audio, 'RIFF');
  assert.deepEqual(req.parts.filter((x) => !x.path).map((x) => [x.name, x.value]), [['response_format', 'verbose_json'], ['temperature', '0'], ['store', 'true'], ['model', 'jar-hypo'], ['language', 'de']]);
  assert.deepEqual(p.seen.inserted, [{ text: ' Hello from the phone.', pressEnter: false }]);
  const { items: [entry] } = await p.page('history');
  assert.deepEqual([entry.text, entry.app.name, entry.category, entry.words], ['Hello from the phone.', 'Gmail', 'email', 4]);
  assert.deepEqual(p.recordings(), []);
});

test('phones can use the other models, too', async (t) => {
  const p = phone(t, { replies: [{ models: [{ id: 'jar-hyper', available: true }] }, { model: 'jar-hyper', language: 'de', segments: [{ text: 'Hallo.' }] }] });
  assert.deepEqual((await p.page('models')).value, ['jar-hypo', 'general', 'jar-hyper']);
  await p.page('settings', { model: 'jar-hyper', modelLanguage: 'de' });
  await p.dictate();
  const { url, parts, audio } = p.seen.http.at(-1);
  assert.equal(url, 'https://voice.test/v1/transcribe');
  assert.equal(audio, 'RIFF');
  assert.deepEqual(parts.map((x) => [x.name, x.value ?? x.filename]), [['audio', 'dictation.wav'], ['model', 'jar-hyper'], ['language', 'de']]);
  assert.match(p.seen.inserted[0].text, /Hallo\./);
  assert.deepEqual(p.recordings(), []);
  assert.equal(p.seen.warm, undefined);
});

test('without a text field the text is copied, and the user is told', async (t) => {
  const p = phone(t, { field: null });
  await p.dictate();
  assert.deepEqual(p.seen.copied, ['Hello from the phone.']);
  assert.match(p.seen.notices.at(-1).text, /Copied/);
});

test('the button in the app writes into the app’s own pages', async (t) => {
  const p = phone(t);
  await p.page('state');
  await p.page('dictate', { action: 'toggle' });
  await p.until(() => p.recording);
  await p.page('dictate', { action: 'finish' });
  await p.idle();
  assert.equal(p.seen.typed, ' Hello from the phone. ');
  assert.equal(p.seen.inserted.length, 0);
  assert.equal((await p.page('history')).items[0].app.name, 'JAR Auris');
});

test('a new dictation right after a cancelled one is not ended by the late stop', async (t) => {
  const p = phone(t, { slowStop: true });
  p.run('dictate', { action: 'toggle' });
  await p.until(() => p.recording);
  const first = p.recording;
  p.run('dictate', { action: 'cancel' });
  p.run('dictate', { action: 'toggle' });
  await p.until(() => p.recording && p.recording !== first);
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(p.recording, 'the second recording is still running');
  p.run('dictate', { action: 'finish' });
  await p.idle();
  assert.equal(p.seen.inserted.length, 1);
});

test('offline: the recording is kept, sent again from History and then deleted', async (t) => {
  const p = phone(t, { replies: ['offline', 'offline', { text: 'Now it works.' }] });
  await p.dictate();
  assert.equal(p.seen.notices.at(-1).action, 'retry');
  const { items: [failed] } = await p.page('history');
  assert.equal(failed.status, 'failed');
  assert.deepEqual(p.recordings(), [`voice/retry/${failed.id}.wav`]);
  await p.page('entry', { id: failed.id, action: 'retry' });
  await p.idle();
  assert.equal((await p.page('history')).items[0].text, 'Now it works.');
  assert.deepEqual(p.recordings(), []);
  assert.equal(p.seen.inserted.length, 0);
});

test('a transcription that takes too long can be stopped', async (t) => {
  const p = phone(t, { replies: ['hang'] });
  p.run('dictate', { action: 'toggle' });
  await p.until(() => p.recording);
  p.run('dictate', { action: 'finish' });
  await p.until(() => p.abort);
  p.run('dictate', { action: 'cancel' });
  await p.idle();
  assert.match(p.seen.notices.at(-1).text, /Stopped/);
  assert.equal(p.recordings().length, 1);
});

test('microphone problems and silence are reported, and no recording is left behind', async (t) => {
  const p = phone(t);
  p.micError = 'Allow the microphone first.';
  p.run('dictate', { action: 'toggle' });
  await p.until(() => p.seen.notices.length === 1);
  assert.equal(p.seen.notices[0].text, 'Allow the microphone first.');
  p.micError = null;
  p.audio = { durationMs: 2000, peak: 0 };
  await p.dictate();
  assert.match(p.seen.notices.at(-1).text, /No speech/);
  assert.equal(p.seen.http.length, 0);
  assert.deepEqual(p.recordings(), []);
});

test('the iPhone keyboard shares lists and settings, and its dictations reach the app', async (t) => {
  const files = new Map();
  const app = phone(t, { files });
  await app.page('state');
  await app.page('settings', { onboarded: true, removeFillers: true, styles: { other: 'casual' } });
  await app.page('save', { kind: 'snippets', entry: { trigger: 'my address', text: 'Hauptstr. 1' } });

  const keyboard = phone(t, { files, role: 'keyboard', replies: [{ text: 'Um, send it to my address.' }, 'offline', 'offline'] });
  await keyboard.until(() => keyboard.settings?.style === 'casual');
  await keyboard.dictate();
  assert.equal(keyboard.seen.inserted[0].text, 'Send it to Hauptstr. 1 ');
  await keyboard.dictate(); // offline
  assert.equal(app.json('history'), null); // the keyboard never writes the history itself
  keyboard.run('reload'); // the keyboard was closed and opened again
  assert.equal([...files.keys()].filter((f) => f.startsWith('voice/inbox/')).length, 4); // request, text, statistics, failure

  keyboard.run('style', { style: 'very_casual' });
  app.run('reload');
  const s = await app.page('state');
  assert.equal(s.settings.styles.other, 'very_casual');
  assert.equal(s.settings.onboarded, true);
  assert.deepEqual([s.insights.words, s.insights.requests, s.insights.fixes], [5, 1, 1]);
  const { items } = await app.page('history');
  assert.deepEqual(items.map((e) => e.status), ['failed', 'ok']);
  assert.equal([...files.keys()].filter((f) => f.startsWith('voice/inbox/')).length, 0);
  assert.equal(app.recordings().length, 1); // the failed one, ready for a retry in the app
  app.run('reload');
  assert.equal((await app.page('state')).insights.words, 5); // nothing is counted twice
});

test('with history off, the keyboard leaves no text on the phone', async (t) => {
  const files = new Map();
  const app = phone(t, { files });
  await app.page('settings', { retention: 'never' });
  const keyboard = phone(t, { files, role: 'keyboard', replies: [{ text: 'Private words here.' }] });
  await keyboard.dictate();
  assert.equal(keyboard.seen.inserted[0].text, 'Private words here. ');
  assert.ok(![...files.values()].some((v) => v.includes('Private')));
  app.run('reload');
  assert.equal((await app.page('state')).insights.words, 3);
  keyboard.run('dictate', { action: 'paste-last' });
  await keyboard.until(() => keyboard.seen.inserted.length === 2);
});

test('if the pages close while text is on its way to them, it is copied instead', async (t) => {
  const p = phone(t, { replies: [{ text: 'Late.' }] });
  await p.page('state');
  await p.page('dictate', { action: 'toggle' });
  await p.until(() => p.recording);
  p.run('pages-closed');
  await p.page('dictate', { action: 'finish' });
  await p.idle();
  assert.deepEqual(p.seen.copied, ['Late.']);
});

test('a page that was asked for early opens once the pages are ready', async (t) => {
  const p = phone(t);
  p.run('open', { page: 'settings' });
  await p.page('state');
  await p.until(() => p.seen.pages.some((x) => x.event === 'open' && x.value.page === 'settings'));
});

test('sign in, sign out and the account website', async (t) => {
  const p = phone(t, { key: '', replies: [{ access_token: 't', user: { email: 'A@b.de' } }, { id: 'k1', key: KEY }, {}] });
  assert.equal((await p.page('state')).account, null);
  p.run('dictate', { action: 'toggle' });
  assert.equal(p.seen.notices.at(-1).action, 'account');
  assert.deepEqual([p.recording, p.recordings(), p.seen.http], [null, [], []]); // nothing that couldn't be sent anyway
  const r = await p.page('signIn', { email: 'a@b.de', password: 'pw' });
  assert.deepEqual(r, { ok: true });
  assert.match(JSON.stringify(p.seen.http[1].body), /JAR Auris \(Test phone\)/);
  assert.equal(p.key, KEY);
  assert.equal((await p.page('state')).account.email, 'a@b.de');
  assert.ok(![...p.files.values()].some((v) => v.includes(KEY))); // only in the key store
  await p.page('signOut');
  assert.equal(p.key, '');
  await p.page('openPortal', { section: 'register' });
  assert.equal(p.seen.url, 'https://jar-medical.tech/corporate/#register');
});

test('the phone apps have the version of the desktop app and current pages', async () => {
  const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(fs.readFileSync(new URL('../mobile/ios/Support/Config.xcconfig', import.meta.url), 'utf8'), new RegExp(`^MARKETING_VERSION = ${version}$`, 'm'));
  assert.deepEqual(await outdated(), [], 'Run "npm run build:mobile"');
});

test('app and keyboard record nothing before the conditions are accepted', async (t) => {
  for (const role of ['app', 'keyboard']) {
    const p = phone(t, { role, accepted: false });
    p.run('dictate', { action: 'toggle' });
    await p.until(() => p.seen.notices.length);
    assert.deepEqual([p.seen.notices[0].action, p.recording, p.seen.http], ['conditions', null, []]);
  }
  const p = phone(t, { accepted: false });
  await p.page('settings', { conditions: CONDITIONS, shareRecordings: false }); // no storage, but dictation works
  await p.dictate();
  assert.equal(p.seen.http.length, 1);
});
