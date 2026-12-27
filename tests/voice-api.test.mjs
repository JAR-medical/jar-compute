import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { VoiceApi } from '../app/voice/api.mjs';
import { centsOf, creditUse, credits, modelLanguage, money } from '../app/voice/speech.mjs';
import { PRODUCTION_COORDINATOR } from '../shared/coordinator-url.mjs';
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

test('JAR hyper uses the public API, while JAR hypo and general use the coordinator', async () => {
  let seen = null;
  const answer = { language: 'de', duration: 2.4, segments: [{ start: 0, end: 1, text: 'Guten Tag.' }, { start: 1, end: 2.4, text: 'Wie geht es?' }], model: 'jar-hyper' };
  const fetchImpl = async (url, init) => { seen = { url, auth: init.headers.Authorization, form: Object.fromEntries(init.body) }; return reply(200, answer); };
  const api = new VoiceApi({ baseUrl: PRODUCTION_COORDINATOR, getKey: () => 'jar_sk_test', fetchImpl });
  const r = await api.transcribe({ wav: Buffer.from('RIFF'), model: 'jar-hyper', language: 'de' });
  assert.equal(seen.url, 'https://api.jar-medical.tech/v1/transcribe');
  assert.equal(seen.auth, 'Bearer jar_sk_test');
  assert.deepEqual([seen.form.model, seen.form.language, seen.form.audio.name], ['jar-hyper', 'de', 'dictation.wav']);
  assert.deepEqual([r.text, r.language, r.durationMs, r.allowance], ['Guten Tag. Wie geht es?', 'de', 2400, undefined]);
  answer.model = 'jar-stt-v1'; // another model must not pass for the chosen one
  await assert.rejects(api.transcribe({ wav: Buffer.from('RIFF'), model: 'jar-hyper', language: 'de' }), { code: 'server' });
  await api.transcribe({ wav: Buffer.from('RIFF'), model: 'jar-hypo', language: 'de', keep: true }).catch(() => {});
  assert.equal(seen.url, `${PRODUCTION_COORDINATOR}/v1/audio/transcriptions`);
  assert.deepEqual([seen.form.model, seen.form.language, seen.form.store], ['jar-hypo', 'de', 'true']);
  await api.transcribe({ wav: Buffer.from('RIFF'), model: 'general' }).catch(() => {});
  assert.equal(seen.url, `${PRODUCTION_COORDINATOR}/v1/audio/transcriptions`);
  assert.equal(seen.form.model, undefined);
});

test('errors of the public API are explained, and its limit per minute is waited for', async () => {
  const wav = Buffer.from('x');
  const failing = (status, code, headers) => make(async () => reply(status, { error: { code, message: 'internal words' } }, headers));
  const problem = (api) => api.transcribe({ wav, model: 'jar-hyper', language: 'de' }).then(() => null, (e) => e);
  for (const [status, code, expected, text] of [[401, 'invalid_api_key', 'bad-key', /Sign in again/], [402, 'quota_exceeded', 'quota', /credits for JAR hyper/], [404, 'model_unavailable', 'no-model', /JAR hyper isn’t available/],
    [413, 'payload_too_large', 'too-large', /too long/], [429, 'rate_limited', 'busy', /Wait a moment/], [503, 'upstream_busy', 'unavailable', /busy/], [502, 'upstream_unavailable', 'server', /problem/]]) {
    const err = await problem(failing(status, code));
    assert.equal(err.code, expected);
    assert.match(err.message, text);
  }
  let calls = 0;
  const limited = make(async () => (++calls === 1 ? reply(429, {}, { 'Retry-After': '0.01' }) : reply(200, { segments: [{ text: 'Da.' }], model: 'jar-hyper', language: 'de', duration: 1 })));
  assert.equal((await limited.transcribe({ wav, model: 'jar-hyper', language: 'de' })).text, 'Da.');
  assert.equal(calls, 2);
  const stop = new AbortController();
  const waiting = make(async () => reply(429, {}, { 'Retry-After': '50' })).transcribe({ wav, model: 'jar-hyper', language: 'de', signal: stop.signal });
  setTimeout(() => stop.abort(), 10);
  await assert.rejects(waiting, /Stopped/);
});

test('the service is told with every recording whether it may keep it', async () => {
  const sent = [];
  const api = make(async (_url, init) => { sent.push([...init.body].filter(([k]) => k === 'store')); return reply(200, { text: 'x', segments: [{ text: 'x' }], model: 'jar-hyper' }); });
  const wav = Buffer.from('x');
  await api.transcribe({ wav });
  await api.transcribe({ wav, keep: 'yes' }); // only a clear yes counts
  await api.transcribe({ wav, keep: true });
  await api.transcribe({ wav, keep: true, model: 'jar-hypo', language: 'de' });
  await api.transcribe({ wav, keep: true, model: 'jar-hyper', language: 'de' });
  assert.deepEqual(sent, [[['store', 'false']], [['store', 'false']], [['store', 'true']], [['store', 'true']], []]);
});

test('only models that are online can be chosen', async () => {
  const list = (hyper) => make(async (url) => { assert.equal(url, 'https://api.example.org/v1/models'); return reply(200, { models: [{ id: 'jar-stt-v1', available: true }, { id: 'jar-hyper', available: hyper }, { id: 'new', available: true }] }); });
  assert.deepEqual(await list(false).models(), ['jar-hypo', 'general']);
  assert.deepEqual(await list(true).models(), ['jar-hypo', 'general', 'jar-hyper']);
  await assert.rejects(make(async () => { throw new TypeError('offline'); }).models(), { code: 'offline' });
  await assert.rejects(make(async () => reply(500, {})).models(), { code: 'server' });
});

test('credits and prices', () => {
  assert.deepEqual([credits(centsOf(3600)), credits(centsOf(60000)), credits(1000), money(19), money(1000)], ['1.9', '31.7', '100', '€0.19', '€10.00']);
  assert.equal(creditUse(['compute', 'l4', 'eu']), '');
  assert.match(creditUse(['compute']), /JAR hypo and the general model/);
  assert.match(creditUse(['eu']), /paid speech models/);
  assert.equal(modelLanguage({ modelLanguage: '', languages: ['fr', 'en', 'de'] }), 'de');
  assert.equal(modelLanguage({ modelLanguage: 'en', languages: ['en'] }), 'de'); // chosen in an older version
  assert.equal(modelLanguage({ modelLanguage: '', languages: [] }), 'de');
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
