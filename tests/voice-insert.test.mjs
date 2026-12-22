import assert from 'node:assert/strict';
import test from 'node:test';
import { createInserter } from '../app/voice/insert.mjs';

class Item {
  constructor(data) { this.data = data; }
  get types() { return Object.keys(this.data); }
  async getType(type) { return this.data[type]; }
}
function fakeClipboard(data) {
  let items = data ? [new Item(data)] : [];
  return {
    read: async () => items,
    write: async (next) => { items = next; },
    readText: async () => items[0]?.data['text/plain'] ?? '',
    writeText: async (text) => { items = [new Item({ 'text/plain': text })]; },
    get now() { return items[0]?.data ?? null; },
  };
}
/** `reads` says after how many ms the other app reads the pasted text, or null if it never does. `held` ends when the user lets go. */
function setup({ platform = 'linux', before = null, reply = { ok: true }, status = { running: true, access: true }, restoreClipboard = true, reads = 0, held = null, onPaste = () => {}, ...desktop } = {}) {
  const clipboard = fakeClipboard(before);
  const sent = [];
  const helper = {
    status,
    taken: false,
    released: async () => { await held; },
    next: async () => null,
    request: async (line) => {
      const [command, , b64] = line.split(' ');
      if (command === 'offer' && reply) { helper.taken = false; await clipboard.writeText(Buffer.from(b64, 'base64').toString()); }
      sent.push({ line, clipboard: clipboard.now });
      if (command === 'paste') { onPaste(clipboard); if (reads !== null) setTimeout(() => { helper.taken = true; }, reads); }
      return reply;
    },
  };
  return { clipboard, sent, insert: createInserter({ clipboard, ClipboardItem: Item, helper, settings: () => ({ restoreClipboard }), platform, restoreMs: 30, giveUpMs: 200, ...desktop }) };
}
const commands = (sent) => sent.map((s) => s.line.split(' ').slice(0, 2).join(' ')); // without the text
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('Linux pastes and puts the old clipboard back, formats included', async () => {
  const before = { 'text/plain': 'old', 'text/html': '<b>old</b>' };
  const { clipboard, sent, insert } = setup({ before });
  assert.deepEqual(await insert({ text: 'Hallo', app: { id: 'firefox' } }), { pasted: true });
  assert.deepEqual(commands(sent), ['offer 2', 'paste']);
  assert.equal(sent[1].clipboard['text/plain'], 'Hallo');
  await wait(60);
  assert.deepEqual(clipboard.now, before);
});

test('a busy app gets the text, however late it reads the clipboard', async () => {
  const { clipboard, insert } = setup({ before: { 'text/plain': 'a password' }, reads: 120 });
  const done = insert({ text: 'Hallo' });
  await wait(100);
  assert.equal(await clipboard.readText(), 'Hallo');
  await done;
  await wait(60);
  assert.equal(await clipboard.readText(), 'a password');
});

test('quick dictations in a row still bring back what the user had copied', async () => {
  const { clipboard, insert } = setup({ before: { 'text/plain': 'old' } });
  for (const text of ['One', 'Two', 'Three']) await insert({ text });
  assert.equal(await clipboard.readText(), 'Three');
  await wait(60);
  assert.equal(await clipboard.readText(), 'old');
});

test('Linux keeps what the user copied in the meantime', async () => {
  const { clipboard, insert } = setup({ before: { 'text/plain': 'old' }, onPaste: (c) => c.writeText('copied by the user') });
  await insert({ text: 'Hallo' });
  await wait(60);
  assert.equal(await clipboard.readText(), 'copied by the user');
});

test('the text stays on the clipboard when nothing takes it', async () => {
  const { clipboard, insert } = setup({ before: { 'text/plain': 'old' }, reads: null });
  const r = await insert({ text: 'Hallo', pressEnter: true });
  assert.equal(r.pasted, false);
  assert.match(r.reason, /No text field is selected. Copied/);
  await wait(60);
  assert.equal(await clipboard.readText(), 'Hallo');
});

test('Linux terminals get their own paste keys, Enter follows the text', async () => {
  for (const [id, lines] of [
    ['org.gnome.Terminal', ['offer 2', 'paste shift', 'enter']],
    ['kgx', ['offer 2', 'paste shift', 'enter']],
    ['XTerm', ['offer 3', 'paste insert', 'enter']], // pastes the selected text
    ['footloose', ['offer 2', 'paste', 'enter']],
  ]) {
    const { sent, insert } = setup();
    await insert({ text: 'ls', app: { id }, pressEnter: true });
    assert.deepEqual(commands(sent), lines);
  }
});

test('text is never lost when pasting fails', async () => {
  for (const [options, reason] of [
    [{ reply: null }, /desktop doesn’t allow/],
    [{ platform: 'darwin', status: { running: true, access: false } }, /Accessibility access is off.*⌘V/],
    [{ platform: 'win32', status: { running: false } }, /isn’t available.*Ctrl\+V/],
    [{ platform: 'win32', reply: { ok: false } }, /didn’t work/],
  ]) {
    const { clipboard, insert } = setup({ before: { 'text/plain': 'old' }, ...options });
    const r = await insert({ text: 'Wichtig', pressEnter: true });
    assert.equal(r.pasted, false);
    assert.match(r.reason, reason);
    assert.equal(await clipboard.readText(), 'Wichtig');
  }
});

test('Mac and Windows hand the text to the helper and leave the clipboard to it', async () => {
  const { clipboard, sent, insert } = setup({ platform: 'darwin', before: { 'text/plain': 'old' }, restoreClipboard: false, reply: { ok: true, focus: true } });
  assert.deepEqual(await insert({ text: 'Zeile 1\nZeile 2 äöü' }), { pasted: true });
  const [, restore, b64] = sent[0].line.split(' ');
  assert.equal(restore, '0');
  assert.equal(Buffer.from(b64, 'base64').toString(), 'Zeile 1\nZeile 2 äöü');
  assert.equal(await clipboard.readText(), 'old');
  const none = setup({ platform: 'darwin', reply: { ok: true, focus: false } });
  assert.match((await none.insert({ text: 'x' })).reason, /No text field/);
});

test('text waits while the user already holds the shortcut for the next dictation', async () => {
  for (const platform of ['linux', 'win32']) {
    let letGo;
    const { sent, insert } = setup({ platform, held: new Promise((resolve) => { letGo = resolve; }) });
    const done = insert({ text: 'Hallo', pressEnter: true });
    await wait(30);
    assert.deepEqual(sent, [], platform);
    letGo();
    await done;
    assert.equal(sent.at(-1).line, 'enter');
  }
  const mac = setup({ platform: 'darwin', held: new Promise(() => {}) }); // it keeps the keys apart
  assert.deepEqual(await mac.insert({ text: 'Hallo' }), { pasted: true });
});

test('Wayland: the clipboard goes the way each desktop allows', async (t) => {
  const { PATH } = process.env;
  process.env.PATH = ''; // never run wl-copy, wtype or ydotool from this computer
  t.after(() => { process.env.PATH = PATH; });
  const before = { 'text/plain': 'old' };

  const gnome = setup({ before, wayland: true, desktop: 'ubuntu:GNOME' });
  assert.deepEqual(await gnome.insert({ text: 'Hallo', pressEnter: true }), { pasted: true });
  assert.deepEqual(commands(gnome.sent), ['offer 2', 'paste', 'enter']);
  await wait(60);
  assert.deepEqual(gnome.clipboard.now, before);

  const kde = setup({ before, wayland: true, desktop: 'KDE' });
  assert.deepEqual(await kde.insert({ text: 'Grüße' }), { pasted: true });
  assert.deepEqual(kde.sent.map((s) => s.line), [`copy ${Buffer.from('Grüße').toString('base64')}`, 'paste']);

  const refused = setup({ before, wayland: true, desktop: 'GNOME', status: { running: true, access: false, paste: true } });
  const r = await refused.insert({ text: 'Hallo' });
  assert.match(r.reason, /isn’t allowed yet, see Settings. Copied. Press Ctrl\+V/);
  assert.deepEqual([r.pasted, commands(refused.sent), await refused.clipboard.readText()], [false, ['offer 2'], 'Hallo']);

  const impossible = setup({ wayland: true, desktop: 'sway', status: { running: true, access: false, paste: false } });
  assert.match((await impossible.insert({ text: 'Hallo' })).reason, /desktop doesn’t allow/);
});
