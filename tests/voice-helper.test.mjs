import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { VoiceHelper, helperBinary } from '../app/voice/helper.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binary = helperBinary({ rootDir });
const built = fs.existsSync(binary);
const linux = process.platform === 'linux';

async function until(what, check) {
  for (const end = Date.now() + 5000; ;) {
    const value = check();
    if (value) return value;
    assert.ok(Date.now() < end, `timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('the helper reports shortcuts and no other keys', { skip: !built ? 'run npm run build:voice first' : linux && !process.env.DISPLAY && 'no display' }, async (t) => {
  const helper = new VoiceHelper({ binary });
  t.after(() => helper.stop());
  let events = [];
  helper.on('key', (e) => events.push([e.ev, e.id || e.keys].filter(Boolean).join(' ')));
  helper.setShortcuts({ ptt: 'Ctrl+Meta', hands: 'Ctrl+Meta+Space', cancel: 'Escape' });
  helper.start();
  await until('helper is running', () => helper.status.running);
  /** "+Ctrl" presses, "-Ctrl" releases. Returns what was reported and which keys were kept from other apps. */
  const keys = async (...list) => {
    events = [];
    const kept = [];
    for (const key of list) if ((await helper.request(`sim ${key[0] === '+' ? 1 : 0} ${key.slice(1)}`, 'sim')).swallow) kept.push(key);
    return { events, kept };
  };

  assert.deepEqual(await keys('+H', '-H', '+Shift', '+I', '-I', '-Shift'), { events: [], kept: [] });
  assert.deepEqual(await keys('+Ctrl', '+Meta', '-Meta', '-Ctrl'), { events: ['down ptt', 'up ptt'], kept: [] });
  assert.deepEqual(await keys('+Meta', '+Ctrl', '+Space', '-Space', '-Ctrl', '-Meta'),
    { events: ['down ptt', 'down hands', 'up hands', 'up ptt'], kept: ['+Space', '-Space'] });
  assert.deepEqual(await keys('+Ctrl', '+Meta', '+C', '-C', '-Meta', '-Ctrl'), { events: ['down ptt', 'other', 'up ptt'], kept: [] });
  assert.deepEqual(await keys('+Escape', '-Escape'), { events: [], kept: [] });
  helper.setCancelEnabled(true);
  assert.deepEqual(await keys('+Escape', '-Escape'), { events: ['down cancel', 'up cancel'], kept: ['+Escape', '-Escape'] });
  helper.capture(true);
  assert.deepEqual((await keys('+Alt', '+K', '-K', '-Alt')).events, ['capture Alt', 'capture Alt+K', 'capture Alt+K']);

  const { child } = helper;
  helper.stopped = true;
  child.stdin.end();
  await until('helper ends with the app', () => child.exitCode !== null);
});

const canRead = linux && built && process.env.DISPLAY && spawnSync('xclip', ['-version']).status === 0;
/** Another program reads the offered text. Only a read after the paste keys counts as the app that was meant. */
async function checkOffer(helper) {
  const text = `Grüße 👍\n${'lang '.repeat(5000)}`;
  const read = (selection, target = 'UTF8_STRING') => spawnSync('xclip', ['-o', '-selection', selection, '-target', target], { encoding: 'utf8', timeout: 3000 }).stdout;
  const kept = helper.next('kept', 3000);
  assert.equal((await helper.request(`offer 3 ${Buffer.from(text).toString('base64')}`, 'offer')).ok, true);
  assert.deepEqual([read('clipboard') === text, read('primary') === text], [true, true]);
  assert.match(read('clipboard', 'TARGETS'), /text\/plain;charset=utf-8\nx-kde-passwordManagerHint/);
  assert.ok(await kept, 'a clipboard manager reads it at once');
  assert.equal(helper.taken, false);
  assert.equal((await helper.request('paste', 'sent', 3000)).ok, true);
  assert.equal(read('clipboard') === text, true);
  await until('the read is noticed', () => helper.taken);
  assert.equal((await helper.request('offer 0 bmV1', 'offer')).ok, true);
  assert.deepEqual([helper.taken, read('clipboard'), read('clipboard', 'TARGETS').includes('Hint')], [false, 'neu', false]);
}
test('on X11 the helper notices when another app reads the text', { skip: !canRead && 'needs Linux with a display and xclip' }, async (t) => {
  const helper = new VoiceHelper({ binary });
  t.after(() => helper.stop());
  helper.start();
  await until('helper is running', () => helper.status.running);
  await checkOffer(helper);
});

const canMock = linux && built && spawnSync('python3', ['-c', 'from gi.repository import Gio']).status === 0;
test('on Wayland the helper goes through the desktop portals', { skip: !canMock && 'needs Linux with python3-gi' }, async (t) => {
  const daemon = spawn('dbus-daemon', ['--session', '--nofork', '--print-address'], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => daemon.kill());
  const address = await new Promise((resolve) => readline.createInterface({ input: daemon.stdout }).once('line', resolve));
  process.env.DBUS_SESSION_BUS_ADDRESS = address;
  const portal = spawn('python3', [path.join(rootDir, 'tests', 'portal-mock.py')], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => portal.kill());
  let calls = [];
  readline.createInterface({ input: portal.stdout }).on('line', (line) => calls.push(JSON.parse(line)));
  const methods = () => calls.map((c) => c.method);
  await until('portal is ready', () => calls.shift());

  const helper = new VoiceHelper({ binary, args: ['--wayland', 'tech.example.App'] });
  t.after(() => helper.stop());
  const events = [], tokens = [];
  helper.on('key', (e) => events.push(`${e.ev} ${e.id}`));
  helper.on('token', (token) => tokens.push(token));
  helper.start();
  await until('helper is running', () => helper.status.running);
  assert.deepEqual([helper.status.access, helper.status.keys, helper.status.paste, helper.status.configure], [false, true, true, true]);
  assert.deepEqual(calls[0].args, ['tech.example.App', {}]);
  assert.deepEqual(await helper.frontApp(), { id: 'org.gnome.TextEditor', name: 'TextEditor' }, 'finds the app in focus, even if another one hangs');

  calls = [];
  helper.setShortcuts({ ptt: 'Ctrl+Alt+Space', paste: 'Alt+Shift+Z', cancel: '' });
  await until('shortcuts are bound', () => helper.status.bound);
  assert.deepEqual(methods(), ['CreateSession', 'BindShortcuts']);
  assert.deepEqual(calls[1].args[1].map(([id, p]) => [id, p.preferred_trigger]), [['ptt', 'CTRL+ALT+space'], ['paste', 'ALT+SHIFT+z']]);
  assert.equal(helper.status.triggers.ptt, 'Press CTRL+ALT+space');
  helper.setShortcuts({ ptt: 'Ctrl+Alt+Space', paste: 'Alt+Shift+Z', cancel: '' });
  portal.stdin.write('Activated ptt\n');
  await until('press arrives', () => events.length);
  let released = false;
  const letGo = helper.released().then(() => { released = true; });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(released, false, 'waits while the shortcut is held');
  portal.stdin.write('Deactivated ptt\n');
  await letGo;
  assert.deepEqual(events, ['down ptt', 'up ptt']);
  assert.equal(calls.length, 2, 'unchanged shortcuts are not asked for again');

  calls = [];
  assert.equal((await helper.request('paste', 'sent')).ok, false, 'no keys before the user agreed');
  assert.equal(calls.length, 0);
  helper.send('trust');
  await until('permission', () => helper.status.access);
  assert.deepEqual([methods(), tokens], [['CreateSession', 'SelectDevices', 'Start'], ['token-1']]);
  assert.deepEqual([calls[1].args[1].types, calls[1].args[1].persist_mode], [1, 2]);

  const pressed = async (command, ok = true) => {
    assert.equal((await helper.request(command, 'sent', 3000)).ok, ok);
    await until('keys arrive', () => calls.length && calls.at(-1).args?.[3] === 0);
    return calls.filter((c) => c.method.startsWith('Notify')).map((c) => `${c.args[3] ? '+' : '-'}${c.args[2]}`).join(' ');
  };
  calls = [];
  assert.equal(await pressed('paste'), '+29 +118 -118 -29');
  calls = [];
  assert.equal(await pressed('paste shift'), '+29 +42 +118 -118 -42 -29');
  calls = [];
  assert.equal(await pressed('enter'), '+28 -28');
  calls = [];
  portal.stdin.write('fail\n');
  await until('the next key will be refused', () => calls.length);
  assert.equal(await pressed('paste shift', false), '+29 -118 -42 -29', 'reports the refusal and holds no key');

  if (canRead) await checkOffer(helper); // GNOME shares its clipboard with X11 programs

  // A new start uses the saved token, so the desktop doesn't ask again.
  helper.stop();
  const again = new VoiceHelper({ binary, args: ['--wayland', 'tech.example.App'], onReady: () => again.send('token token-1') });
  t.after(() => again.stop());
  again.start();
  await until('permission is remembered', () => again.status.access);
  calls = [];
  assert.equal((await again.request('paste', 'sent', 3000)).ok, true);
  assert.equal(calls.find((c) => c.method === 'SelectDevices').args[1].restore_token, 'token-1');

  // The user says no.
  const denied = new VoiceHelper({ binary, args: ['--wayland', 'tech.example.App'] });
  t.after(() => denied.stop());
  denied.start();
  await until('helper is running', () => denied.status.running);
  portal.stdin.write('deny\n');
  denied.setShortcuts({ hands: 'Ctrl+Shift+Space' });
  await until('refusal arrives', () => denied.status.bound === false);
  denied.setShortcuts({ hands: 'Ctrl+Shift+Space' });
  await until('a second try works', () => denied.status.bound);
});
