import fs from 'node:fs';
import path from 'node:path';
import { VoiceStore, readJson } from '../../app/voice/store.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOTES = ['record', 'deleteEntry', 'countDictation', 'countRequest', 'countFixes'];
const inbox = (store) => path.join(store.dir, 'inbox');

/**
 * The iPhone keyboard runs in a process of its own with little memory, so it never opens the history. It leaves a
 * note about everything that belongs there, and the app adds the notes when it is used next.
 */
export class KeyboardStore extends VoiceStore {
  noted = 0;

  load() {
    fs.mkdirSync(inbox(this));
    super.load();
  }
  _loadHistory() {
    this.history ??= []; // only what was dictated since the keyboard started, for Retry
    this.stats = { words: 0, ms: 0, fixes: 0, requests: 0, audioMs: 0, latencyMs: 0, backends: {}, days: {} };
  }
  /** The keyboard has no notes, and leaves older ones in voice.json for the app to move. */
  _loadNotes() { this.notes = []; }
  _write(name, value) { if (name === 'voice') super._write(name, value); }
  /** The app may have saved something since. The keyboard only ever changes the style. */
  _save() {
    const now = readJson(this._file('voice'), {});
    this._write('voice', { ...now, settings: { ...now.settings, styles: this.settings.styles } });
  }

  /** The app removes recordings and old texts. The keyboard only shortens notes it can still reach. */
  prune() {
    if (this.settings.retention === 'forever') return;
    const cutoff = this.settings.retention === '24h' ? this.now() - DAY : Infinity;
    for (const name of fs.readdirSync(inbox(this))) {
      const [kind, arg] = readJson(path.join(inbox(this), name), []);
      if (kind === 'record' && arg.at < cutoff) fs.rmSync(path.join(inbox(this), name));
    }
  }
}
for (const name of NOTES) {
  KeyboardStore.prototype[name] = function note(arg) {
    const result = VoiceStore.prototype[name].call(this, arg);
    if (name === 'record' && this.settings.retention === 'never') return result;
    this.noted++;
    fs.writeFileSync(path.join(inbox(this), `${this.now()}-${String(this.noted).padStart(5, '0')}.json`), JSON.stringify([name, arg]));
    return result;
  };
}

export class AppStore extends VoiceStore {
  load() {
    fs.mkdirSync(inbox(this));
    super.load();
  }
  _loadHistory() {
    super._loadHistory();
    this.changed = new Map(); // write each file once, not after every note
    const names = fs.readdirSync(inbox(this)).filter((n) => n.endsWith('.json')).sort();
    for (const name of names) {
      const [kind, arg] = readJson(path.join(inbox(this), name), []);
      if (NOTES.includes(kind)) super[kind](arg);
    }
    const { changed } = this;
    this.changed = null;
    for (const [name, value] of changed) super._write(name, value());
    for (const name of names) fs.rmSync(path.join(inbox(this), name));
  }
  _write(name, value) {
    if (this.changed) this.changed.set(name, () => (name === 'history' ? this.history : this.stats));
    else super._write(name, value);
  }
}
