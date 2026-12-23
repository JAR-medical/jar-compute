import { spawn } from 'node:child_process';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OS_NAMES = { darwin: 'mac', win32: 'win', linux: 'linux' };

export function helperBinary({ rootDir, resourcesPath = '', packaged = false, platform = process.platform, arch = process.arch }) {
  const name = `jar-auris-${OS_NAMES[platform]}-${arch}${platform === 'win32' ? '.exe' : ''}`;
  return packaged ? path.join(resourcesPath, 'voice-helper', name) : path.join(rootDir, 'voice-helper', 'bin', name);
}

/** The part of the helper that runs inside the app. Only the Mac needs one. */
export const panelModule = (options) => path.join(path.dirname(helperBinary(options)), `panel-mac-${options.arch ?? process.arch}.node`);

/**
 * Runs the native helper and speaks its line protocol (see voice-helper/chord.h).
 * Emits 'key' for shortcut events and 'status' when permissions or availability change.
 */
export class VoiceHelper extends EventEmitter {
  constructor({ binary, args = [], onReady = () => {}, log = () => {} }) {
    super();
    this.binary = binary;
    this.args = args;
    this.onReady = onReady;
    this.log = log;
    this.child = null;
    this.status = { running: false, access: false, keys: false, clipboard: false };
    this.shortcuts = {};
    this.cancelEnabled = false;
    this.waiting = new Map(); // event name -> pending resolvers, oldest first
    this.crashes = [];
    this.stopped = false;
    this.held = new Set(); // shortcuts that are pressed right now
    this.keyAt = 0; // when one was last pressed or released
    this.taken = false; // Linux: an app has read the offered text after the paste keys
  }

  start() {
    if (this.stopped || this.child) return;
    if (!fs.existsSync(this.binary)) {
      this.log(`voice helper missing: ${this.binary}`);
      this._setStatus({ running: false, missing: true });
      return;
    }
    const child = spawn(this.binary, this.args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.child = child;
    child.stdin.on('error', () => {});
    child.on('error', (err) => this.log(`voice helper: ${err.message}`));
    readline.createInterface({ input: child.stdout }).on('line', (line) => this._onLine(line));
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      for (const list of this.waiting.values()) for (const w of list) w(null);
      this.waiting.clear();
      this.held.clear();
      this._setStatus({ running: false, access: false, keys: false });
      if (this.stopped || code === 2) return; // 2 = no display to listen on
      const now = Date.now();
      this.crashes = [...this.crashes.filter((t) => now - t < 60000), now];
      this.log(`voice helper stopped (${code}), attempt ${this.crashes.length}`);
      if (this.crashes.length < 6) setTimeout(() => this.start(), 500 * this.crashes.length);
    });
  }

  stop() {
    this.stopped = true;
    const { child } = this;
    this.child = null;
    if (!child) return;
    child.stdin.end(); // it puts the clipboard back and leaves
    setTimeout(() => child.kill(), 2000).unref();
  }

  _setStatus(patch) {
    this.status = { ...this.status, ...patch };
    this.emit('status', this.status);
  }

  _onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.ev === 'ready') {
      const { ev: _ev, ...status } = msg;
      this._setStatus({ running: true, ...status });
      this.onReady();
      this._sendShortcuts();
    } else if (msg.ev === 'access') {
      this._setStatus({ access: msg.ok });
      this.emit('access', msg.ok);
    } else if (msg.ev === 'token') { // Wayland: lets the desktop skip its question next time
      this.emit('token', msg.value);
    } else if (msg.ev === 'shortcuts') { // Wayland: the user has answered the desktop's question
      this._setStatus({ bound: msg.ok });
    } else if (msg.ev === 'bound') { // Wayland: the keys the desktop really assigned
      this._setStatus({ triggers: { ...this.status.triggers, [msg.id]: msg.trigger } });
    } else if (msg.ev === 'offer' || msg.ev === 'read') {
      this.taken = msg.ev === 'read';
    } else if (msg.ev === 'clipboard') {
      this._setStatus({ clipboard: msg.ok });
    } else if (['down', 'up', 'other', 'capture'].includes(msg.ev)) {
      if (msg.ev === 'down') this.held.add(msg.id);
      else if (msg.ev === 'up') this.held.delete(msg.id);
      this.keyAt = Date.now();
      this.emit('key', msg);
    }
    this.waiting.get(msg.ev)?.shift()?.(msg);
  }

  send(line) {
    if (this.child?.stdin.writable) this.child.stdin.write(`${line}\n`);
  }

  /** Sends a command and waits for the matching reply, or null after the timeout. */
  request(line, ev, timeoutMs = 1500) {
    const reply = this.next(ev, timeoutMs);
    this.send(line);
    return reply;
  }

  /** Waits for the next event with this name, or null after the timeout. */
  next(ev, timeoutMs) {
    if (!this.child) return Promise.resolve(null);
    return new Promise((resolve) => {
      const list = this.waiting.get(ev) || [];
      this.waiting.set(ev, list);
      const done = (msg) => {
        clearTimeout(timer);
        const at = list.indexOf(done);
        if (at >= 0) list.splice(at, 1);
        resolve(msg);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      list.push(done);
    });
  }

  setShortcuts(shortcuts) {
    this.shortcuts = shortcuts;
    this._sendShortcuts();
  }

  _sendShortcuts() {
    this.held.clear();
    this.send('clear');
    for (const [id, chord] of Object.entries(this.shortcuts)) if (chord) this.send(`bind ${id} ${chord}`);
    this.send(`enable cancel ${this.cancelEnabled ? 1 : 0}`);
  }

  /** Esc is only taken from other apps while a dictation is running. */
  setCancelEnabled(on) {
    if (this.cancelEnabled === on) return;
    this.cancelEnabled = on;
    this.send(`enable cancel ${on ? 1 : 0}`);
  }

  capture(on) { this.send(`capture ${on ? 1 : 0}`); }

  /** Waits until no shortcut is held, perhaps already for the next dictation, and for `settleMs` after the last one. */
  async released(settleMs = 0) {
    for (let i = 0; this.held.size && (i < 60 || this.held.has('ptt')); i++) await sleep(50);
    this.held.clear(); // some desktops may never report the release
    await sleep(Math.max(0, this.keyAt + settleMs - Date.now()));
  }

  async frontApp() {
    const msg = await this.request('app', 'app', 800);
    return { id: msg?.id || '', name: msg?.name || '' };
  }
}
