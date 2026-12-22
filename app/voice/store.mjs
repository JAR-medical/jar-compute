import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { categorizeApp } from './apps.mjs';
import { STYLE_IDS } from './text.mjs';

const DAY = 24 * 60 * 60 * 1000;
const MAX_HISTORY = 5000;
const RETENTION = ['forever', '24h', 'never'];

export const DEFAULT_SETTINGS = Object.freeze({
  onboarded: false,
  shortcuts: {}, // overrides only, defaults depend on the platform
  showBubble: true, // Android
  bubbleSize: 0.85, // Android, 1 = 56 dp
  haptics: true, // phones
  microphone: null, // { id, label } or null for the system default
  languages: [], // empty = detect automatically
  launchAtLogin: false,
  showBar: true,
  showInDock: true,
  sounds: true,
  muteWhileDictating: false,
  removeFillers: true,
  layoutCommands: true,
  pressEnterCommand: false,
  trailingSpace: true,
  restoreClipboard: true,
  autoLearn: true,
  retention: 'forever',
  styles: { personal: 'formal', work: 'formal', email: 'formal', other: 'formal' },
});

const localDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    // Keep an unreadable file for recovery instead of overwriting it.
    if (err.code !== 'ENOENT') try { fs.renameSync(file, `${file}.unreadable-${Date.now()}`); } catch {}
    return fallback;
  }
}

/** Settings, dictionary, snippets, notes, history and statistics. Everything stays on this device. */
export class VoiceStore {
  constructor(dir, { now = Date.now } = {}) {
    this.dir = path.resolve(dir);
    this.audioDir = path.join(this.dir, 'retry');
    this.now = now;
    fs.mkdirSync(this.audioDir, { recursive: true, mode: 0o700 });
    this.load();
  }

  load() {
    const saved = readJson(this._file('voice'), {});
    this.data = {
      settings: { ...DEFAULT_SETTINGS, ...saved.settings, styles: { ...DEFAULT_SETTINGS.styles, ...saved.settings?.styles } },
      dictionary: Array.isArray(saved.dictionary) ? saved.dictionary : [],
      snippets: Array.isArray(saved.snippets) ? saved.snippets : [],
      notes: Array.isArray(saved.notes) ? saved.notes : [],
      account: saved.account || null, // { email, keyId, prefix, source } without the key itself
      pasteToken: typeof saved.pasteToken === 'string' ? saved.pasteToken : null, // Wayland: null = not allowed yet
    };
    this._loadHistory();
    this.prune();
  }

  _loadHistory() {
    this.history = readJson(this._file('history'), []);
    if (!Array.isArray(this.history)) this.history = [];
    this.stats = { words: 0, ms: 0, fixes: 0, requests: 0, audioMs: 0, latencyMs: 0, backends: {}, days: {}, ...readJson(this._file('stats'), {}) };
  }

  _file(name) { return path.join(this.dir, `${name}.json`); }

  _write(name, value) {
    const file = this._file(name);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  _save() { this._write('voice', this.data); }

  get settings() { return this.data.settings; }

  updateSettings(patch) {
    const s = this.data.settings;
    for (const [key, value] of Object.entries(patch || {})) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      if (key === 'retention') { if (RETENTION.includes(value)) s.retention = value; }
      else if (key === 'languages') {
        if (Array.isArray(value)) s.languages = [...new Set(value.filter((v) => /^[a-z]{2,3}$/.test(v)))].slice(0, 12);
      } else if (key === 'microphone') {
        s.microphone = value?.id ? { id: String(value.id).slice(0, 200), label: String(value.label || '').slice(0, 200) } : null;
      } else if (key === 'styles') {
        for (const [cat, style] of Object.entries(value || {})) {
          if (cat in DEFAULT_SETTINGS.styles && STYLE_IDS.includes(style)) s.styles[cat] = style;
        }
      } else if (key === 'shortcuts') {
        if (value && typeof value === 'object') s.shortcuts = { ...value };
      } else if (typeof value === typeof DEFAULT_SETTINGS[key]) s[key] = value;
    }
    this._save();
    if ('retention' in (patch || {})) this.prune();
    return s;
  }

  setAccount(account) {
    this.data.account = account;
    this._save();
  }

  setPasteToken(token) {
    this.data.pasteToken = /^\S{0,500}$/.test(token ?? ' ') ? token : null;
    this._save();
  }

  styleFor(category) { return this.settings.styles[category] || this.settings.styles.other; }

  // ---- Dictionary, snippets, notes -----------------------------------------

  saveWord({ id, word, from = [], source = 'manual' }) {
    const clean = String(word || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!clean) throw new Error('Enter a word.');
    const misspellings = [...new Set((Array.isArray(from) ? from : String(from).split(',')).map((f) => String(f).trim()).filter(Boolean))]
      .filter((f) => f !== clean).slice(0, 10);
    const list = this.data.dictionary;
    const same = list.find((e) => e.id !== id && e.word.toLowerCase() === clean.toLowerCase());
    if (same && source === 'manual') throw new Error(`“${same.word}” is already in your dictionary.`);
    if (same) {
      same.from = [...new Set([...same.from, ...misspellings])].slice(0, 10);
      this._save();
      return same;
    }
    const existing = list.find((e) => e.id === id);
    if (existing) Object.assign(existing, { word: clean, from: misspellings });
    else list.unshift({ id: crypto.randomUUID(), word: clean, from: misspellings, source, at: this.now() });
    this._save();
    return existing || list[0];
  }

  saveSnippet({ id, trigger, text }) {
    const t = String(trigger || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const body = String(text || '').replace(/\r\n?/g, '\n').slice(0, 10000);
    if (!t) throw new Error('Enter the phrase you want to say.');
    if (!body.trim()) throw new Error('Enter the text to insert.');
    const list = this.data.snippets;
    if (list.some((s) => s.id !== id && s.trigger.toLowerCase() === t.toLowerCase())) {
      throw new Error(`You already have a snippet for “${t}”.`);
    }
    const existing = list.find((s) => s.id === id);
    if (existing) Object.assign(existing, { trigger: t, text: body });
    else list.unshift({ id: crypto.randomUUID(), trigger: t, text: body, at: this.now() });
    this._save();
    return existing || list[0];
  }

  saveNote({ id, text }) {
    const body = String(text ?? '').slice(0, 200000);
    const list = this.data.notes;
    let note = list.find((n) => n.id === id);
    if (note) Object.assign(note, { text: body, at: this.now() });
    else {
      note = { id: crypto.randomUUID(), text: body, at: this.now() };
      list.unshift(note);
    }
    this._save();
    return note;
  }

  remove(kind, id) {
    if (!['dictionary', 'snippets', 'notes'].includes(kind)) return;
    this.data[kind] = this.data[kind].filter((e) => e.id !== id);
    this._save();
  }

  // ---- History ---------------------------------------------------------------

  /** Adds or updates one dictation. */
  record(entry) {
    if (this.settings.retention === 'never') return entry;
    const at = this.history.findIndex((e) => e.id === entry.id);
    if (at >= 0) this.history[at] = entry;
    else this.history.unshift(entry);
    if (this.history.length > MAX_HISTORY) for (const old of this.history.splice(MAX_HISTORY)) this.dropAudio(old.id);
    this._write('history', this.history);
    return entry;
  }

  find(id) { return this.history.find((e) => e.id === id) || null; }

  queryHistory({ q = '', offset = 0, limit = 100 } = {}) {
    const needle = String(q).trim().toLowerCase();
    const hits = needle ? this.history.filter((e) => `${e.text || ''} ${e.app?.name || ''}`.toLowerCase().includes(needle)) : this.history;
    return { total: hits.length, items: hits.slice(offset, offset + Math.min(500, limit)) };
  }

  deleteEntry(id) {
    this.history = this.history.filter((e) => e.id !== id);
    this.dropAudio(id);
    this._write('history', this.history);
  }

  clearHistory() {
    for (const e of this.history) this.dropAudio(e.id);
    this.history = [];
    this._write('history', this.history);
  }

  /** Applies the retention setting. */
  prune() {
    const { retention } = this.settings;
    const cutoff = retention === 'never' ? Infinity : retention === '24h' ? this.now() - DAY : -Infinity;
    const keep = this.history.filter((e) => e.at >= cutoff);
    if (keep.length !== this.history.length) {
      this.history = keep;
      this._write('history', keep);
    }
    // Audio exists only for dictations that still need a retry.
    const wanted = new Set(keep.filter((e) => e.status === 'failed').map((e) => `${e.id}.wav`));
    for (const f of fs.readdirSync(this.audioDir)) if (!wanted.has(f)) fs.rmSync(path.join(this.audioDir, f), { force: true });
  }

  _audioFile(id) {
    if (!/^[\w-]{1,64}$/.test(id)) throw new Error('Invalid recording id');
    return path.join(this.audioDir, `${id}.wav`);
  }

  keepAudio(id, wav) { fs.writeFileSync(this._audioFile(id), wav, { mode: 0o600 }); }

  readAudio(id) {
    try { return fs.readFileSync(this._audioFile(id)); } catch { return null; }
  }

  dropAudio(id) { try { fs.rmSync(this._audioFile(id), { force: true }); } catch {} }

  // ---- Statistics --------------------------------------------------------------

  countDictation({ at, words, ms, fixes, app, category }) {
    const s = this.stats;
    const day = (s.days[localDay(at)] ??= { words: 0, ms: 0, count: 0, fixes: 0, apps: {}, categories: {} });
    for (const target of [s, day]) {
      target.words += words;
      target.ms += ms;
      target.fixes += fixes;
    }
    day.count++;
    const name = app?.name || 'Unknown app';
    day.apps[name] = (day.apps[name] || 0) + words;
    day.categories[category] = (day.categories[category] || 0) + words;
    this._write('stats', s);
  }

  countRequest({ backend, audioMs, latencyMs }) {
    const s = this.stats;
    s.requests++;
    s.audioMs += audioMs;
    s.latencyMs += latencyMs;
    s.backends[backend || 'unknown'] = (s.backends[backend || 'unknown'] || 0) + 1;
    this._write('stats', s);
  }

  countFixes(n) {
    this.stats.fixes += n;
    this._write('stats', this.stats);
  }

  insights() {
    const { days, ...totals } = this.stats;
    const has = (ms) => Boolean(days[localDay(ms)]?.count);
    // Step by calendar day, so daylight-saving changes don't break a streak.
    const back = (n) => { const d = new Date(this.now()); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return d.getTime(); };
    let streak = 0;
    for (let n = has(back(0)) ? 0 : 1; has(back(n)); n++) streak++;
    let longest = 0, run = 0, prev = null;
    for (const key of Object.keys(days).filter((k) => days[k].count).sort()) {
      const noon = new Date(`${key}T12:00:00`).getTime();
      run = prev !== null && Math.round((noon - prev) / DAY) === 1 ? run + 1 : 1;
      longest = Math.max(longest, run);
      prev = noon;
    }
    const categories = {}, apps = {};
    for (const d of Object.values(days)) {
      for (const [k, v] of Object.entries(d.categories || {})) categories[k] = (categories[k] || 0) + v;
      for (const [k, v] of Object.entries(d.apps || {})) apps[k] = (apps[k] || 0) + v;
    }
    const wpm = totals.ms > 5000 ? Math.round(totals.words / (totals.ms / 60000)) : 0;
    return { ...totals, wpm, streak, longestStreak: Math.max(longest, streak), days, categories, apps };
  }
}

export { categorizeApp, localDay };
