import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { VoiceApi } from '../app/voice/api.mjs';
import { LINUX_APP_ID, chordLabels, defaultShortcuts, normalizeChord, triggerLabels, validateChord } from '../app/voice/shortcuts.mjs';
import { categorizeApp } from '../app/voice/apps.mjs';
import { createAccountApiKey } from '../shared/supabase-auth.mjs';

const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const make = (fetchImpl, key = 'jar_sk_test') => new VoiceApi({ baseUrl: 'https://api.example.org', getKey: () => key, fetchImpl, retryDelayMs: 1 });

test('transcription request and reply', async () => {
  let seen = null;
  const api = make(async (url, init) => {
    seen = { url, auth: init.headers.Authorization, redirect: init.redirect, form: Object.fromEntries(init.body) };
    return reply(200, { text: ' Hallo.', language: 'german', duration: 1.5 }, { 'x-jar-backend': 'jar-compute' });
  });
  const r = await api.transcribe({ wav: Buffer.from('RIFF'), language: 'de', prompt: 'TriARge' });
  assert.equal(seen.url, 'https://api.example.org/v1/audio/transcriptions');
  assert.equal(seen.auth, 'Bearer jar_sk_test');
  assert.equal(seen.redirect, 'error'); // a redirect must never carry the key elsewhere
  assert.deepEqual([seen.form.language, seen.form.prompt, seen.form.response_format, seen.form.file.name], ['de', 'TriARge', 'verbose_json', 'dictation.wav']);
  assert.deepEqual([r.text, r.language, r.durationMs, r.backend], [' Hallo.', 'de', 1500, 'jar-compute']);
});

test('transcription errors have a code and a plain message', async () => {
  const wav = Buffer.from('x');
  const code = (api) => api.transcribe({ wav }).then(() => 'none', (e) => e.code);
  assert.equal(await code(make(null, '')), 'no-key');
  assert.equal(await code(make(async () => reply(403, { error: 'Invalid key' }))), 'bad-key');
  assert.equal(await code(make(async () => reply(402, { error: 'Your 30-minute J.A.R. Compute transcription limit has been reached.' }))), 'quota');
  assert.equal(await code(make(async () => reply(413, {}))), 'too-large');
  assert.equal(await code(make(async () => reply(503, { error: 'Transcription is off' }))), 'unavailable');
  assert.equal(await code(make(async () => reply(502, { error: 'stack trace' }))), 'server');
  assert.equal(await code(make(async () => new Response('<html>'))), 'server');
  let calls = 0;
  assert.equal(await code(make(async () => { calls++; throw new TypeError('fetch failed'); })), 'offline');
  assert.equal(calls, 2); // one retry for a dropped connection
});

test('a key is checked without sending audio', async () => {
  assert.equal(await make(async () => reply(400, { error: 'Expected multipart/form-data' })).checkKey('k'), true);
  await assert.rejects(make(async () => reply(403, {})).checkKey('k'), /rejected/);
});

test('warm pings the server once per interval, skips without a key, and ignores errors', async () => {
  const seen = [];
  let t = 100000;
  const api = new VoiceApi({
    baseUrl: 'https://api.example.org',
    getKey: () => 'jar_sk_test',
    now: () => t,
    fetchImpl: async (url, init) => {
      seen.push({ url, method: init.method, auth: init.headers.Authorization, redirect: init.redirect });
      return reply(202, { ok: true, status: 'warming' });
    },
  });
  assert.equal(await api.warm(), true);
  assert.equal(await api.warm(), false); // throttled
  t += 16000;
  assert.equal(await api.warm(), true);
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0], {
    url: 'https://api.example.org/v1/audio/warmup',
    method: 'POST',
    auth: 'Bearer jar_sk_test',
    redirect: 'error',
  });
  assert.equal(await make(async () => { throw new TypeError('offline'); }, '').warm(), false);
  assert.equal(await make(async () => { throw new TypeError('offline'); }).warm(), false);
});

test('signing in creates one API key and ends the session', async () => {
  const calls = [];
  const key = `jar_sk_${'0a'.repeat(32)}`;
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname + new URL(url).search;
    calls.push(path);
    if (path.startsWith('/auth/v1/token')) return reply(200, { access_token: 'a'.repeat(40), refresh_token: 'r', token_type: 'bearer', expires_in: 3600, user: { id: '00000000-0000-4000-8000-000000000001', email: 'a@example.org' } });
    if (path.endsWith('/create_api_key')) { assert.deepEqual(JSON.parse(init.body), { p_name: 'JAR Auris (Mac)' }); return reply(200, { id: 'new', key }); }
    return reply(200, {});
  };
  const r = await createAccountApiKey({ email: 'a@example.org', password: 'pw', name: 'JAR Auris (Mac)', replaceKeyIds: ['old'], supabaseUrl: 'https://db.example.org', publishableKey: 'sb_publishable_test', fetchImpl });
  assert.deepEqual([r.email, r.key, r.keyId, r.prefix], ['a@example.org', key, 'new', key.slice(0, 14)]);
  assert.equal(calls.length, 4);
  assert.match(calls[1], /revoke_api_key$/);
  assert.match(calls[2], /create_api_key$/);
  assert.match(calls[3], /^\/auth\/v1\/logout/);
});

test('shortcut rules', () => {
  assert.equal(normalizeChord('LMeta+LCtrl'), 'Ctrl+Meta');
  assert.equal(normalizeChord('RAlt'), 'RAlt');
  assert.equal(normalizeChord('V+RMeta+LCtrl'), 'Ctrl+Meta+V');
  const all = defaultShortcuts('darwin');
  assert.equal(validateChord('ptt', 'RAlt', all), '');
  assert.equal(validateChord('ptt', 'F13', all), '');
  assert.equal(validateChord('cancel', 'Escape', all), '');
  for (const [id, chord] of [['ptt', 'A'], ['ptt', ''], ['ptt', 'Shift'], ['hands', 'Shift+A'], ['paste', 'Ctrl'], ['paste', 'Fn+Space'], ['hands', 'Ctrl+A+B'], ['ptt', 'Other'], ['paste', 'Ctrl+Alt+Shift+V']]) {
    assert.notEqual(validateChord(id, chord, all), '', `${id} ${chord}`);
  }
  for (const platform of ['darwin', 'win32', 'linux']) {
    const defaults = defaultShortcuts(platform);
    for (const [id, chord] of Object.entries(defaults)) assert.equal(validateChord(id, chord, defaults), '', `${platform} ${id}`);
  }
  assert.deepEqual(chordLabels('Ctrl+Meta+V', 'darwin'), ['⌃', '⌘', 'V']);
  assert.deepEqual(chordLabels('Ctrl+Meta', 'win32'), ['Ctrl', 'Win']);
  // Wayland desktops only accept one normal key plus modifiers, and Alt would open menus.
  for (const [id, chord] of Object.entries(defaultShortcuts('linux', true))) if (id !== 'cancel') assert.match(chord, /^((Ctrl|Shift|Meta)\+)+(Space|[A-Z])$/, id);
  for (const text of ['Ctrl+Alt+Space', 'Press <Control><Alt>space', 'CTRL+ALT+space']) assert.deepEqual(triggerLabels(text), ['Ctrl', 'Alt', 'Space']);
  assert.deepEqual(triggerLabels(undefined), []);
  assert.equal(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).desktopName, `${LINUX_APP_ID}.desktop`);
});

test('apps are sorted into writing styles', () => {
  const of = (id, name) => categorizeApp({ id, name });
  assert.equal(of('com.apple.MobileSMS', 'Messages'), 'personal');
  assert.equal(of('com.tinyspeck.slackmacgap', 'Slack'), 'work');
  assert.equal(of('OUTLOOK.EXE', 'Outlook'), 'email');
  assert.equal(of('org.gnome.TextEditor', 'gedit'), 'documents');
  assert.equal(of('com.google.Chrome', 'Google Chrome'), 'other');
  assert.equal(of('io.elementary.files', 'Files'), 'other');
  // Phones report bundle ids and package names.
  assert.equal(of('com.google.android.gm', 'Gmail'), 'email');
  assert.equal(of('com.whatsapp', 'WhatsApp'), 'personal');
  assert.equal(of('com.google.android.apps.docs.editors.docs', 'Docs'), 'documents');
  assert.equal(of('com.android.chrome', 'Chrome'), 'other');
  assert.equal(categorizeApp(null), 'other');
});
