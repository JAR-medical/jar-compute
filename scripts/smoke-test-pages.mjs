#!/usr/bin/env node
/**
 * Starts the app like a person would, opens every page in light and dark mode and takes pictures.
 * Fails if a page stays empty, is wider than its window or reports an error.
 *
 *   node scripts/smoke-test-pages.mjs [executable] [folder for the pictures]
 *   node scripts/smoke-test-pages.mjs --source [folder]   the app from this folder: also signs in, dictates with a
 *                                                         made-up microphone and opens the dashboard (tests/stand-in.mjs)
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { packagedApp, rootDir } from './packaged-app.mjs';
import { USER, startStandIn } from '../tests/stand-in.mjs';

const fromSource = process.argv.includes('--source');
const given = process.argv.slice(2).filter((arg) => arg !== '--source');
const executable = fromSource ? createRequire(import.meta.url)('electron') : given[0] || packagedApp().exePath;
const folder = path.resolve(given[fromSource ? 0 : 1] || path.join(rootDir, 'build', 'pictures'));
const { version } = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const PAGES = ['Home', 'Notes', 'Insights', 'Dictionary', 'Snippets', 'Style', 'Dashboard'];
const SMALLEST = { width: 844, height: 560 }; // the smallest window without its frame
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const problems = [];
const check = (ok, problem) => { if (!ok) problems.push(problem); return ok; };

const CONTENT = {
  notes: [
    { title: 'Ideas', text: 'A short video for the open day: thirty seconds, no text on screen. #ideas #meeting' },
    { title: 'Packing list', text: '☐ Tablets\n☐ Marker sheets\n☑ Radios\n☐ Tape and cable ties' },
    { text: 'Questions for the meeting on Friday\n\nWho brings the tablets? How long does the first round take? #meeting' },
    { title: 'Exercise debrief', text: 'Place: Training site #exercise\n\nWent well\n• The second camera worked too\n• Markers were found within two seconds\n\nTo improve\n☑ Print larger markers\n☐ Charge the spare batteries', pinned: true },
  ],
  dictionary: [{ word: 'TriARge', from: 'tri arge, try arch' }, { word: 'Suprarenin' }],
  snippets: [{ trigger: 'report header', text: 'Exercise report, {date}, {time}' }],
};

/** One window of the app, over Chromium's debugging port. */
class Window {
  static async find(port, file, timeoutMs = 60000) {
    for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(200)) {
      const windows = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
      const found = windows.find((w) => w.type === 'page' && w.url.includes(`/${file}`));
      if (found) return new Window(file, found.webSocketDebuggerUrl).open();
      if (stopped) break;
    }
    throw new Error(`${file} did not open`);
  }

  constructor(name, url) {
    this.name = name;
    this.waiting = new Map();
    this.socket = new WebSocket(url);
    this.socket.onmessage = ({ data }) => {
      const { id, result, error, method, params } = JSON.parse(data);
      if (id) this.waiting.get(id)?.(error ? { error } : { result });
      else if (method === 'Runtime.exceptionThrown') problems.push(`${name}: ${params.exceptionDetails.exception?.description || params.exceptionDetails.text}`);
      else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') problems.push(`${name}: ${params.args.map((a) => a.value ?? a.description).join(' ')}`);
      else if (method === 'Log.entryAdded' && params.entry.level === 'error') problems.push(`${name}: ${params.entry.text} ${params.entry.url || ''}`);
    };
  }

  async open() {
    await new Promise((resolve, reject) => { this.socket.onopen = resolve; this.socket.onerror = () => reject(new Error(`No connection to ${this.name}`)); });
    for (const method of ['Runtime.enable', 'Log.enable', 'Page.enable']) await this.send(method);
    return this;
  }

  send(method, params = {}, timeoutMs = 20000) {
    const id = this.waiting.size + 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.name}: no answer to ${method}`)), timeoutMs);
      this.waiting.set(id, ({ result, error }) => { clearTimeout(timer); if (error) reject(new Error(`${method}: ${error.message}`)); else resolve(result); });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async js(code) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(`${this.name}: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
    return result.value;
  }

  async until(code, what, timeoutMs = 20000) {
    for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(100)) {
      const value = await this.js(code).catch(() => null); // the page may be loading
      if (value) return value;
    }
    throw new Error(`${what} did not happen`);
  }

  async picture(name) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(folder, `${name}.png`), Buffer.from(data, 'base64'));
  }
}

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

fs.mkdirSync(folder, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-pages-'));
fs.mkdirSync(path.join(profile, 'JARCompute')); // without it the app would take over the profile of J.A.R. Compute
const server = fromSource ? await startStandIn({ demo: true }) : null;
const port = await freePort();
const flags = [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
if (fromSource) flags.push(...(process.platform === 'linux' ? ['--no-sandbox'] : []), rootDir);
const started = Date.now();
let output = '';
let stopped = false;
const app = spawn(executable, flags, {
  env: { ...process.env, ...(server && { JAR_COMPUTE_URL: server.url, JAR_ACCOUNT_URL: server.url }) },
  stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
});
for (const stream of [app.stdout, app.stderr]) stream.on('data', (data) => { output += data; });
const ended = new Promise((resolve) => { app.once('error', (err) => { output += err.message; resolve(null); }); app.once('exit', resolve); }).then((code) => { stopped = true; return code; });

async function click(hub, page) {
  await hub.js(`[...document.querySelectorAll('.nav-item')].find((b) => b.textContent.trim() === '${page}').click()`);
  await sleep(page === 'Dashboard' ? 900 : 300);
}

async function openPages(hub, name) {
  for (const page of PAGES) {
    await click(hub, page);
    const seen = await hub.js(`const page = [...document.querySelectorAll('.page')].find((p) => !p.hidden);
      return { id: page?.id, text: page?.innerText.trim().length, extra: Math.max(document.documentElement.scrollWidth - innerWidth, page ? page.scrollWidth - page.clientWidth : 0) };`);
    check(seen.id === `page-${page.toLowerCase()}`, `${name}: ${page} did not open`);
    check(seen.text > 20, `${name}: ${page} is empty`);
    check(seen.extra <= 1, `${name}: ${page} is ${seen.extra} px wider than its window`);
    await hub.picture(`${name}-${page.toLowerCase()}`);
  }
}

/** Changes the setting of the whole computer, so only in CI. Linux has no desktop there. */
function setSystemTheme(dark) {
  if (process.platform === 'win32') return spawnSync('reg', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme', '/t', 'REG_DWORD', '/d', dark ? '0' : '1', '/f']).status === 0;
  if (process.platform === 'darwin') return spawnSync('osascript', ['-e', `tell application "System Events" to tell appearance preferences to set dark mode to ${dark}`], { timeout: 20000 }).status === 0;
  return false;
}
/** An open window has to follow the system without a restart. */
async function followSystem(hub) {
  await hub.js(`await jarVoice.settings({ theme: 'system' })`);
  const seen = async (dark) => hub.until(`return matchMedia('(prefers-color-scheme: dark)').matches === ${dark} && getComputedStyle(document.body).backgroundColor`, `Switching to ${dark ? 'dark' : 'light'} with the system`, 10000);
  if (process.env.CI && setSystemTheme(true)) {
    const dark = await seen(true);
    setSystemTheme(false);
    const light = await seen(false);
    check(dark !== light, 'Light and dark look the same');
    console.log(`[pages] Follows the system: dark ${dark}, light ${light}`);
  } else console.log('[pages] The setting of this system was not changed');
}

/** The whole way of a new user: sign in, finish the setup, dictate into a note, look at the dashboard, sign out. */
async function useIt(hub) {
  const forward = `[...document.querySelectorAll('.ob-foot button')].at(-1)`;
  const buttons = (expected) => `return [...document.querySelectorAll('.ob-foot button')].map((b) => b.textContent + (b.disabled ? ' off' : '')).join() === '${expected}'`;
  check(await hub.js(buttons('Manage preferences,Yes, accept')), 'The conditions can be skipped');
  // Without storage, everything else works the same.
  await hub.js(`document.querySelector('.ob-foot .btn-quiet').click()`);
  check(await hub.js(buttons('Back,Save and accept')) && await hub.js(`return document.querySelector('#onboarding .switch').getAttribute('aria-checked') === 'true'`), 'The preferences');
  await hub.picture('preferences');
  await hub.js(`document.querySelector('#onboarding .switch').click(); ${forward}.click()`);
  await hub.until(`return document.querySelector('#onboarding form')`, 'Accepting the conditions');
  check(await hub.js(`return (await jarVoice.state()).settings.shareRecordings === false`), 'Turning storage off');
  await hub.picture('setup-account');
  await hub.js(`const form = document.querySelector('#onboarding form');
    form.email.value = '${USER.email}'; form.password.value = '${USER.password}'; form.requestSubmit();`);
  await hub.until(`return (await jarVoice.state()).account?.email === '${USER.email}'`, 'Signing in');
  for (let step = 0; step < 8 && await hub.js(`return !document.getElementById('onboarding').hidden`); step++) {
    await sleep(400);
    await hub.picture(`setup-${step + 2}`);
    await hub.js(`[...document.querySelectorAll('.ob-foot button')].filter((b) => !b.disabled && b.textContent !== 'Back').at(-1).click()`);
  }
  check(await hub.js(`return (await jarVoice.state()).settings.onboarded`), 'The setup did not finish');
  await hub.js(`await jarVoice.settings({ launchAtLogin: false, sounds: false })`);

  const microphone = await hub.js(`return (await jarVoice.state()).permissions.microphone`);
  if (!process.env.CI) console.log('[pages] No dictation: it goes to the window in front, which is only safe to take in CI');
  else if (check(microphone === 'granted' || process.platform === 'darwin', `Microphone: ${microphone}`) && microphone === 'granted') {
    await hub.send('Page.bringToFront');
    await click(hub, 'Notes');
    await hub.js(`document.querySelector('[data-new-note]').click()`);
    await sleep(300);
    await hub.js(`document.querySelector('.editor textarea').focus(); await jarVoice.dictate({ action: 'toggle' })`);
    await hub.until(`return (await jarVoice.state()).dictation?.phase === 'recording'`, 'Recording');
    await sleep(2500);
    await hub.picture('dictating');
    await hub.js(`await jarVoice.dictate({ action: 'toggle' })`);
    await hub.until(`return (await jarVoice.history({})).total > 0`, 'Transcribing');
    await sleep(600);
    const text = await hub.js(`return document.querySelector('.editor textarea').value`);
    console.log(`[pages] Dictated: ${JSON.stringify(text)}`);
    check(text.includes('second camera'), `The dictation is not in the note, but: ${JSON.stringify(text)}`);
    await hub.picture('dictated');
  } else console.log(`[pages] No dictation, microphone: ${microphone}`);
}

try {
  const hub = await Window.find(port, 'index.html');
  await hub.until(`return !document.getElementById('app').hidden && !document.getElementById('onboarding').hidden && document.querySelector('#onboarding h1')`, 'The setup');
  console.log(`[pages] First page after ${((Date.now() - started) / 1000).toFixed(1)} s`);
  await hub.picture('setup-1');
  if (fromSource) await useIt(hub);
  await hub.js(`await jarVoice.settings({ onboarded: true, conditions: 1 });
    for (const [kind, entries] of Object.entries(${JSON.stringify(CONTENT)})) for (const entry of entries) await jarVoice.save({ kind, entry });
    `);
  await hub.send('Page.reload'); // the app stops pages that load themselves again
  await sleep(500);
  await hub.until(`return !document.getElementById('app').hidden && document.getElementById('onboarding').hidden`, 'The start after the setup');
  for (const theme of ['light', 'dark']) {
    await hub.js(`await jarVoice.settings({ theme: '${theme}' })`);
    await sleep(200);
    await openPages(hub, theme);
  }
  await followSystem(hub);
  await hub.send('Emulation.setDeviceMetricsOverride', { ...SMALLEST, deviceScaleFactor: 0, mobile: false });
  await openPages(hub, 'small');
  await hub.send('Emulation.clearDeviceMetricsOverride');

  await click(hub, 'Settings');
  await hub.picture('settings');
  const shown = await hub.js(`return document.querySelector('.settings-nav footer').textContent`);
  if (!fromSource) check(shown === `Version ${version.split('.')[0]} (${version})`, `The settings show “${shown}”`);

  if (fromSource) {
    check((await hub.js(`return (await jarVoice.dashboard({ action: 'load', days: 30 })).value?.keys?.length ?? 0`)) > 0, 'The dashboard has no API keys');
    await hub.js(`await jarVoice.signOut()`);
    check(await hub.js(`return !(await jarVoice.state()).account`), 'Signing out');
    // Whoever signs in next, or updates from a version without the conditions, has to accept them.
    await hub.js(`await jarVoice.signIn(${JSON.stringify({ email: USER.email, password: USER.password })})`);
    await hub.until(`return !document.getElementById('onboarding').hidden && document.querySelector('.ob-foot .btn-quiet') && !document.querySelector('dialog[open]')`, 'Asking for the conditions');
    await sleep(300);
    await hub.picture('conditions');
    await hub.js(`document.querySelector('.ob-foot .btn-dark').click()`);
    await hub.until(`return document.getElementById('onboarding').hidden && (await jarVoice.state()).settings.shareRecordings === true`, 'Accepting the conditions later');
    await hub.js(`await jarVoice.signOut()`);
  }
  await hub.js(`document.getElementById('settings')?.close(); await jarVoice.dictate({ action: 'scratchpad' })`);
  const scratchpad = await Window.find(port, 'scratchpad.html', 15000);
  await sleep(600);
  await scratchpad.picture('scratchpad');
  check(await scratchpad.js(`return Boolean(document.querySelector('textarea'))`), 'The scratchpad is empty');
  const bar = await Window.find(port, 'bar.html', 15000);
  await bar.picture('bar');
  check(!stopped, 'The app stopped by itself');
  hub.send('Browser.close').catch(() => {});
} catch (err) {
  problems.push(err.message);
}

if (await Promise.race([ended, sleep(15000).then(() => 'open')]) === 'open') {
  if (!problems.length) problems.push('The app did not quit');
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(app.pid), '/T', '/F']); else try { process.kill(-app.pid, 'SIGKILL'); } catch {}
}
await server?.close();
const log = path.join(profile, 'JARCompute', 'app.log');
const messages = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
check(!messages.includes('UNCAUGHT'), 'The app has an uncaught error in its log');
check(!messages.includes('can come to the front'), 'A click on the dictation bar brings the app to the front');
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(`[pages] ${fs.readdirSync(folder).length} pictures in ${folder}`);
if (problems.length) {
  console.error(`[pages] FAIL\n${problems.join('\n')}\n--- app.log\n${messages}\n--- output\n${output.slice(-4000)}`);
  process.exit(1);
}
console.log('[pages] PASS');
process.exit(0);
