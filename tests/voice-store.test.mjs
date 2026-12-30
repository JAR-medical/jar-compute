import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SecretFile } from '../app/voice/secret.mjs';
import { VoiceStore } from '../app/voice/store.mjs';

const DAY = 86400000;
const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-voice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const entry = (id, at, extra = {}) => ({ id, at, ms: 2000, status: 'ok', text: `text ${id}`, app: { name: 'Mail' }, ...extra });

test('settings only accept known values and survive a restart', (t) => {
  const dir = folder(t);
  const s = new VoiceStore(dir);
  s.updateSettings({ sounds: false, showBar: 'no', evil: 1, languages: ['de', 'de', 'X'], styles: { work: 'casual', nope: 'casual', email: 'loud' }, retention: 'sometimes', microphone: { id: 'a', label: 'b' } });
  const again = new VoiceStore(dir).settings;
  assert.deepEqual([again.sounds, again.showBar, again.evil, again.languages, again.retention, again.microphone], [false, true, undefined, ['de'], 'forever', { id: 'a', label: 'b' }]);
  assert.deepEqual([again.styles.work, again.styles.email, again.styles.nope], ['casual', 'formal', undefined]);
});

test('the speech model defaults to JAR hypo, replaces the general model of older versions, and only accepts known values', (t) => {
  const s = new VoiceStore(folder(t));
  assert.deepEqual([s.settings.model, s.settings.modelLanguage], ['jar-hypo', 'de']);
  s.updateSettings({ model: 'jar-hyper', modelLanguage: 'de' });
  s.updateSettings({ model: 'whisper', modelLanguage: 'en' });
  assert.deepEqual([s.settings.model, s.settings.modelLanguage], ['jar-hyper', 'de']);

  // Up to 1.10.1 there was a general model. Whoever still had it, also by choice, gets JAR hypo.
  const oldDir = folder(t);
  fs.writeFileSync(path.join(oldDir, 'voice.json'), JSON.stringify({ settings: { model: 'general', modelLanguage: '', defaultModelVersion: 2, languages: ['en'] } }));
  const migrated = new VoiceStore(oldDir);
  assert.deepEqual([migrated.settings.model, migrated.settings.modelLanguage], ['jar-hypo', 'de']);
  migrated.updateSettings({ model: 'general' });
  assert.equal(new VoiceStore(oldDir).settings.model, 'jar-hypo');

  // Existing installations that already chose 'jar-hyper' keep it.
  const hyperDir = folder(t);
  fs.writeFileSync(path.join(hyperDir, 'voice.json'), JSON.stringify({ settings: { model: 'jar-hyper', modelLanguage: 'de' } }));
  assert.equal(new VoiceStore(hyperDir).settings.model, 'jar-hyper');
});

test('a damaged file is kept aside instead of overwritten', (t) => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, 'voice.json'), '{"settings":');
  const s = new VoiceStore(dir);
  s.updateSettings({ onboarded: true });
  assert.equal(new VoiceStore(dir).settings.onboarded, true);
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('voice.json.unreadable-')).length, 1);
});

test('dictionary and snippets reject duplicates and empty entries', (t) => {
  const s = new VoiceStore(folder(t));
  const word = s.saveWord({ word: ' TriARge ', from: 'tri arge, try arch,' });
  assert.deepEqual([word.word, word.from], ['TriARge', ['tri arge', 'try arch']]);
  assert.throws(() => s.saveWord({ word: 'triarge' }), /already/);
  assert.throws(() => s.saveWord({ word: ' ' }), /Enter a word/);
  s.saveWord({ word: 'triarge', from: ['tri-arge'], source: 'learned' });
  assert.equal(s.data.dictionary.length, 1);
  s.saveWord({ id: word.id, word: 'TriARge', from: '' });
  assert.deepEqual(s.data.dictionary[0].from, []);
  s.saveSnippet({ trigger: 'my address', text: 'A\r\nB' });
  assert.equal(s.data.snippets[0].text, 'A\nB');
  assert.throws(() => s.saveSnippet({ trigger: 'My  Address', text: 'x' }), /already/);
  s.remove('snippets', s.data.snippets[0].id);
  s.remove('settings', 'x');
  assert.equal(s.data.snippets.length, 0);
  assert.equal(s.settings.sounds, true);
});

test('retention removes old text and recordings', (t) => {
  const dir = folder(t);
  const now = Date.now();
  const s = new VoiceStore(dir, { now: () => now });
  s.record(entry('new', now - 1000));
  s.record(entry('old', now - 2 * DAY));
  s.record(entry('failed', now - 2 * DAY, { status: 'failed', text: '' }));
  s.keepAudio('failed', Buffer.from('wav'));
  s.updateSettings({ retention: '24h' });
  assert.deepEqual(s.history.map((e) => e.id), ['new']);
  assert.equal(s.readAudio('failed'), null);
  s.updateSettings({ retention: 'never' });
  s.record(entry('later', now));
  assert.equal(s.history.length, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'history.json'), 'utf8')), []);
  assert.throws(() => s.keepAudio('../evil', Buffer.from('x')), /Invalid/);
});

test('files are private to the user', { skip: process.platform === 'win32' }, (t) => {
  const dir = folder(t);
  const s = new VoiceStore(dir);
  s.updateSettings({ onboarded: true });
  s.keepAudio('a', Buffer.from('x'));
  assert.equal(fs.statSync(path.join(dir, 'voice.json')).mode & 0o077, 0);
  assert.equal(fs.statSync(path.join(dir, 'retry', 'a.wav')).mode & 0o077, 0);
});

test('streaks and speed', (t) => {
  const now = new Date(2026, 2, 30, 9).getTime(); // the day after clocks change in Europe
  const s = new VoiceStore(folder(t), { now: () => now });
  for (const n of [0, 1, 2, 4, 5, 6, 7]) {
    const d = new Date(2026, 2, 30 - n, 20);
    s.countDictation({ at: d.getTime(), words: 20, ms: 10000, fixes: 1, app: { name: 'Mail' }, category: 'email' });
  }
  s.countRequest({ backend: 'jar-compute', audioMs: 1000, latencyMs: 500 });
  const i = s.insights();
  assert.deepEqual([i.streak, i.longestStreak, i.wpm, i.words, i.categories.email, i.apps.Mail, i.requests], [3, 4, 120, 140, 140, 140, 1]);
});

test('the API key is only written when a real keychain protects it', async (t) => {
  const dir = folder(t);
  const safe = (backend) => ({
    isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => backend,
    encryptStringAsync: async (v) => Buffer.from(v).reverse(), decryptStringAsync: async (b) => ({ result: Buffer.from(b).reverse().toString(), shouldReEncrypt: false }),
  });
  const weak = new SecretFile(dir, safe('basic_text'), 'linux');
  await weak.load();
  await weak.set('jar_sk_secret');
  assert.deepEqual([weak.get(), weak.persistent, fs.existsSync(weak.file)], ['jar_sk_secret', false, false]);
  const strong = new SecretFile(dir, safe('gnome_libsecret'), 'linux');
  await strong.load();
  await strong.set('jar_sk_secret');
  assert.ok(!fs.readFileSync(strong.file, 'utf8').includes('jar_sk_secret'));
  const again = new SecretFile(dir, safe('gnome_libsecret'), 'linux');
  await again.load();
  assert.equal(again.get(), 'jar_sk_secret');
  await again.set('');
  assert.equal(fs.existsSync(again.file), false);
});

test('on macOS the API key is saved in a private file without touching Apple Keychain', async (t) => {
  const dir = folder(t);
  const forbidden = {
    isAsyncEncryptionAvailable: async () => { throw new Error('should not touch keychain'); },
    encryptStringAsync: async () => { throw new Error('should not touch keychain'); },
    decryptStringAsync: async () => { throw new Error('should not touch keychain'); },
  };
  // Legacy Keychain-encrypted file is ignored cleanly.
  fs.writeFileSync(path.join(dir, 'api-key.bin'), Buffer.from('v10legacyciphertext'), { mode: 0o600 });
  const first = new SecretFile(dir, forbidden, 'darwin');
  await first.load();
  assert.deepEqual([first.get(), first.persistent], ['', true]);
  await first.set('jar_sk_mac_key');
  if (process.platform !== 'win32') assert.equal(fs.statSync(first.file).mode & 0o777, 0o600); // Windows has no such modes
  const reloaded = new SecretFile(dir, forbidden, 'darwin');
  await reloaded.load();
  assert.equal(reloaded.get(), 'jar_sk_mac_key');
  await reloaded.set('');
  assert.equal(fs.existsSync(reloaded.file), false);
});

test('the desktop’s permission to paste is remembered on Wayland', (t) => {
  const dir = folder(t);
  const s = new VoiceStore(dir);
  assert.equal(s.data.pasteToken, null);
  s.setPasteToken('token-1');
  assert.equal(new VoiceStore(dir).data.pasteToken, 'token-1');
  s.setPasteToken(null);
  assert.equal(new VoiceStore(dir).data.pasteToken, null);
});

test('notes keep their title, pin and time, and go to the trash first', (t) => {
  let now = 1000;
  const dir = folder(t);
  const s = new VoiceStore(dir, { now: () => now });
  const a = s.saveNote({ title: 'Plan', text: 'one' });
  assert.equal(a.created, 1000);
  now = 2000;
  s.saveNote({ id: a.id, pinned: true });
  assert.equal(a.at, 1000, 'pinning is not editing');
  s.saveNote({ id: a.id, text: 'two' });
  assert.deepEqual([a.at, a.title, a.text, a.pinned], [2000, 'Plan', 'two', true]);
  s.saveNote({ id: a.id, title: '' });
  assert.equal('title' in a, false);
  s.saveNote({ id: a.id, deleted: true });
  assert.equal(new VoiceStore(dir, { now: () => now + 29 * 86400000 }).notes.length, 1);
  s.saveNote({ id: a.id, deleted: false });
  assert.equal('deleted' in a, false);
  s.saveNote({ id: a.id, deleted: true });
  assert.equal(new VoiceStore(dir, { now: () => now + 31 * 86400000 }).notes.length, 0, 'emptied after 30 days');
  const b = s.saveNote({ text: 'kept' });
  s.remove('trash');
  assert.deepEqual(s.notes.map((n) => n.id), [b.id]);
  s.remove('notes', b.id);
  assert.equal(s.notes.length, 0);
});

test('notes from before version 1 move to their own file', (t) => {
  const dir = folder(t);
  const old = [{ id: 'a', text: 'Old note', at: 5 }];
  fs.writeFileSync(path.join(dir, 'voice.json'), JSON.stringify({ settings: { onboarded: true }, notes: old, dictionary: [{ id: 'w', word: 'MANV', from: [] }] }));
  assert.deepEqual(new VoiceStore(dir).notes, old);
  assert.equal('notes' in JSON.parse(fs.readFileSync(path.join(dir, 'voice.json'), 'utf8')), false);
  const again = new VoiceStore(dir);
  assert.deepEqual(again.notes, old);
  assert.equal(again.data.dictionary[0].word, 'MANV');
  assert.equal(again.settings.onboarded, true);
});

test('a damaged notes file is kept, and unknown choices are ignored', (t) => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, 'notes.json'), '[{"id":');
  const s = new VoiceStore(dir);
  assert.deepEqual(s.notes, []);
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('notes.json.unreadable')).length, 1);
  s.updateSettings({ theme: 'pink', notesSort: 'title', retention: 'soon' });
  assert.deepEqual([s.settings.theme, s.settings.notesSort, s.settings.retention], ['system', 'title', 'forever']);
});

test('a backup with nonsense in it is cleaned up', (t) => {
  const s = new VoiceStore(folder(t));
  const added = s.restore({
    app: 'JAR Auris', format: 1, notes: [{ id: '../../x', text: 5, at: 'soon', pinned: 'yes' }, null, 'x'], dictionary: [{ word: '  ' }, { word: 'Ok', from: 'x' }],
    snippets: [{ trigger: 'a' }], history: [{ id: 'h', at: 3 }], stats: { words: 5, days: { nonsense: {}, '2026-12-01': { words: 5, count: 1 } } }, settings: { theme: 'dark', onboarded: true, retention: 'never' },
  });
  assert.deepEqual(added, { notes: 1, dictionary: 1, snippets: 0, history: 0 });
  assert.match(s.notes[0].id, /^[\w-]{36}$/);
  assert.equal(s.notes[0].text, '');
  assert.deepEqual([s.settings.theme, s.settings.onboarded, s.settings.retention], ['dark', false, 'forever']);
  assert.deepEqual(Object.keys(s.insights().days), ['2026-12-01']);
  assert.throws(() => s.restore({ app: 'JAR Auris', format: 2, notes: [] }), /newer version/);
});
