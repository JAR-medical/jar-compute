import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPrompt, countWords, languageCode, learnCorrections, processTranscript } from '../app/voice/text.mjs';

const run = (raw, opts) => processTranscript(raw, opts).text;

test('filler words are removed per language and German "um" survives', () => {
  assert.equal(run('So, um, I think we should go.', { language: 'en' }), 'So, I think we should go.');
  assert.equal(run('Um, I think so too.', { language: 'en' }), 'I think so too.');
  assert.equal(run('I think, um.', { language: 'english' }), 'I think.');
  assert.equal(run('We are done. Uh, call me later.', { language: 'en' }), 'We are done. Call me later.');
  assert.equal(run('Ähm, wir treffen uns um acht Uhr.', { language: 'de' }), 'Wir treffen uns um acht Uhr.');
  assert.equal(run('Der Patient ist, äh, stabil und er atmet.', { language: 'german' }), 'Der Patient ist, stabil und er atmet.');
  assert.equal(run('Wir gehen um acht.', { language: '' }), 'Wir gehen um acht.');
  assert.equal(run('Um, I think so too.', { language: 'en', removeFillers: false }), 'Um, I think so too.');
  assert.equal(run('Hmm.', { language: 'en' }), '');
});

test('silence artefacts never reach the cursor', () => {
  for (const raw of ['[BLANK_AUDIO]', '(Musik)', '* music *', 'Thank you for watching!', 'Vielen Dank fürs Zuschauen.',
    'Untertitel der Amara.org-Community', 'Untertitel im Auftrag des ZDF für funk, 2017', 'Sous-titrage Société Radio-Canada',
    'Субтитры сделал DimaTorzok', '¡Gracias por ver el video!', ' ', '...', '。']) assert.equal(run(raw), '', raw);
  assert.equal(run('TriARge, MANV', { prompt: 'TriARge, MANV' }), '');
  assert.equal(run('Thank you for watching the patient tonight.'), 'Thank you for watching the patient tonight.');
});

test('real speech that looks like an artefact is kept', () => {
  // A dictionary with a single word, and the user says exactly that word.
  assert.equal(run('TriARge.', { prompt: 'TriARge', dictionary: [{ word: 'TriARge' }] }), 'TriARge.');
  for (const said of ['Untertitel für das Video fehlen noch.', 'Subtitles by Friday, please.', 'Sous-titrage à vérifier demain.']) assert.equal(run(said), said);
});

test('every script reaches the cursor', () => {
  for (const [language, said] of Object.entries({
    ru: 'Привет, как дела?', uk: 'Доброго ранку.', el: 'Καλημέρα σε όλους.', ar: 'مرحبا، كيف حالك؟', he: 'שלום לכולם.', zh: '今天天气很好。', ja: '今日はいい天気です。', ko: '안녕하세요.', hi: 'आप कैसे हैं?',
  })) assert.equal(run(said, { language, prompt: 'Анна, Борис' }), said, language);
});

test('spoken layout commands', () => {
  assert.equal(run('Dear Anna, new line, thanks for the update.'), 'Dear Anna\nThanks for the update.');
  assert.equal(run('Erster Punkt. Neuer Absatz. Zweiter Punkt hier.'), 'Erster Punkt.\n\nZweiter Punkt hier.');
  assert.equal(run('We launched a new line of products today.'), 'We launched a new line of products today.');
  assert.equal(run('Das ist eine neue Zeile im Dokument.'), 'Das ist eine neue Zeile im Dokument.');
  const r = processTranscript('See you at noon, press enter.', { pressEnterCommand: true });
  assert.deepEqual([r.text, r.pressEnter], ['See you at noon.', true]);
  assert.equal(processTranscript('Please press enter.').pressEnter, false);
});

test('styles change punctuation and capitals only', () => {
  const s = 'Hey, are you free for lunch tomorrow? Let’s do 12 if that works for you.';
  assert.equal(run(s, { style: 'formal' }), s);
  assert.equal(run(s, { style: 'casual' }), 'Hey are you free for lunch tomorrow? Let’s do 12 if that works for you');
  assert.equal(run(s, { style: 'very_casual' }), 'hey are you free for lunch tomorrow? let’s do 12 if that works for you');
  assert.equal(run('That sounds great.', { style: 'excited' }), 'That sounds great!');
  assert.equal(run('Die MANV Lage ist klar.', { style: 'very_casual' }), 'die MANV lage ist klar');
});

test('dictionary fixes spellings and counts them', () => {
  const dictionary = [{ word: 'TriARge', from: ['tri arge', 'triage'] }, { word: 'MANV' }];
  const r = processTranscript('Tri-Arge helps in a manv, not triages.', { dictionary });
  assert.equal(r.text, 'TriARge helps in a MANV, not triages.');
  assert.equal(r.fixes, 2);
  assert.equal(run('use triarge now', { dictionary, style: 'very_casual' }), 'use TriARge now');
  assert.equal(buildPrompt(dictionary), 'TriARge, MANV');
  assert.ok(buildPrompt(Array.from({ length: 500 }, (_, i) => ({ word: `word${i}` }))).length <= 600);
});

test('snippets expand alone, inline, and never recursively', () => {
  const snippets = [
    { id: 'a', trigger: 'my address', text: 'Hauptstr. 1\n85579 Neubiberg' },
    { id: 'b', trigger: 'sign off', text: 'Best, my address' },
  ];
  assert.equal(run('My address.', { snippets }), 'Hauptstr. 1\n85579 Neubiberg');
  assert.equal(run('Send it to my address please.', { snippets }), 'Send it to Hauptstr. 1\n85579 Neubiberg please.');
  assert.deepEqual(processTranscript('Ok sign off now.', { snippets }).snippets, ['b']);
  assert.equal(run('Ok, sign off', { snippets }), 'Ok, Best, my address');
});

test('corrections teach spellings but not rewrites', () => {
  assert.deepEqual(learnCorrections('The tri arge hub is up.', 'The TriARge hub is up.'), [{ word: 'TriARge', from: ['tri arge'] }]);
  assert.deepEqual(learnCorrections('ask anna meyer', 'ask Anna Meyer'), [{ word: 'Anna Meyer', from: [] }]);
  assert.deepEqual(learnCorrections('use supabase now', 'use Supabase now'), []);
  assert.deepEqual(learnCorrections('use jarcompute now', 'use JARCompute now'), [{ word: 'JARCompute', from: [] }]);
  // Different letters are only a hint. They must never be replaced by themselves later.
  assert.deepEqual(learnCorrections('ask Doktor Meier', 'ask Doktor Meyer'), [{ word: 'Meyer', from: [] }]);
  assert.deepEqual(learnCorrections('the try arch hub', 'the TriARge hub'), [{ word: 'TriARge', from: [] }]);
  for (const [was, now] of [
    ['see you on Monday', 'see you on Thursday'], ['bis Juni', 'bis Juli'], ['Patient ist SK1', 'Patient ist SK2'], ['um 9 Uhr 15', 'um 9 Uhr 45'],
    ['am Haupteingang', 'am Südeingang'], ['für den Patient', 'für den Patienten'], ['put it there', 'put it their'], ['', 'x'],
  ]) assert.deepEqual(learnCorrections(was, now), [], `${was} -> ${now}`);
});

test('learned words are hints, chosen words are always applied', () => {
  const learned = [{ word: 'Morgen', from: [], source: 'learned' }, { word: 'TriARge', from: ['tri arge'], source: 'learned' }];
  assert.equal(run('Wir sehen uns morgen bei tri arge.', { dictionary: learned }), 'Wir sehen uns morgen bei TriARge.');
  assert.equal(buildPrompt(learned), 'Morgen, TriARge');
  // A replacement is not replaced again by another entry.
  assert.equal(run('ask Anna.', { dictionary: [{ word: 'Berta', from: ['Anna'] }, { word: 'Clara', from: ['Berta'] }] }), 'Ask Berta.');
});

test('helpers', () => {
  assert.equal(languageCode('German'), 'de');
  assert.equal(languageCode('en'), 'en');
  assert.equal(languageCode('unknown'), '');
  // The first two letters of a language name are often another language.
  assert.deepEqual(['swedish', 'Chinese', 'estonian', 'slovak', 'de-DE', 'yue', ''].map(languageCode), ['sv', 'zh', 'et', 'sk', 'de', 'yue', '']);
  assert.equal(countWords("Don't count - dashes, 12.5 mg"), 5);
});

test('lists can be dictated', () => {
  assert.equal(run('Bullet point milk. Bullet point eggs.'), '• Milk\n• Eggs');
  assert.equal(run('Shopping list, bullet point milk, bullet point eggs'), 'Shopping list\n• Milk\n• Eggs');
  assert.equal(run('bullet point milk bullet point eggs'), '• Milk\n• Eggs');
  assert.equal(run('Kontrollkästchen Zelte aufbauen, Kontrollkästchen Material prüfen', { language: 'de' }), '☐ Zelte aufbauen\n☐ Material prüfen');
  assert.equal(run('Checkbox send the plan to the whole team.'), '☐ Send the plan to the whole team');
  assert.equal(run('Bullet point we met Dr. Meyer. He agreed.'), '• We met Dr. Meyer. He agreed.', 'whole sentences keep their punctuation');
  assert.equal(run('Bullet point milk', { layoutCommands: false }), 'Bullet point milk');
});

test('ordinary words are not turned into lists', () => {
  for (const said of ['That is a good bullet point for the talk.', 'The first bullet point is the most important one.', 'Please tick the check box at the bottom.', 'Das ist ein guter Stichpunkt.']) assert.equal(run(said), said);
});

test('snippets can contain the current date and time', () => {
  const now = new Date(2026, 11, 23, 9, 5);
  const snippets = [{ id: 'a', trigger: 'stand', text: 'Stand {date}, {time} {other}' }];
  assert.equal(run('Stand', { snippets, language: 'de', now }), 'Stand 23. Dezember 2026, 09:05 {other}');
  assert.match(run('stand', { snippets, language: 'en', now }), /^Stand .*2026, .*9:05/);
});
