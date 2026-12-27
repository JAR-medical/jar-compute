import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { categorizeApp } from './apps.mjs';
import { CONDITIONS } from './conditions.mjs';
import { DEFAULT_MODEL, MODELS, MODEL_LANGUAGES } from './speech.mjs';
import { STYLE_IDS } from './text.mjs';

const DAY = 24 * 60 * 60 * 1000;
const MAX_HISTORY = 5000;
const TRASH_DAYS = 30;
const CHOICES = { retention: ['forever', '24h', 'never'], theme: ['system', 'light', 'dark'], notesSort: ['edited', 'created', 'title'], model: MODELS.map((m) => m.id), modelLanguage: ['', ...MODEL_LANGUAGES] };
/** Settings that make sense on another device, too. */
const PORTABLE = ['languages', 'styles', 'removeFillers', 'layoutCommands', 'pressEnterCommand', 'trailingSpace', 'autoLearn', 'theme', 'notesSort'];

export const DEFAULT_SETTINGS = Object.freeze({
  onboarded: false,
  shortcuts: {}, // overrides only, defaults depend on the platform
  showBubble: true, // Android
  bubbleSize: 0.85, // Android, 1 = 56 dp
  haptics: true, // phones
  microphone: null, // { id, label } or null for the system default
  languages: [], // empty = detect automatically
  model: DEFAULT_MODEL,
  modelLanguage: MODEL_LANGUAGES[0], // for the models that can't detect it, empty = decided by the languages
  defaultModelVersion: 2, // bumped when the standard default model changed to jar-hypo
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
  conditions: null, // { version, at } once accepted, never part of a backup
  shareRecordings: false, // whether the service may store recordings and texts, decided together with the conditions, never part of a backup
  theme: 'system', // computers, phones follow the system
  notesSort: 'edited',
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

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const clean = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').slice(0, max) : '');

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
    const settings = { ...DEFAULT_SETTINGS, ...saved.settings, styles: { ...DEFAULT_SETTINGS.styles, ...saved.settings?.styles } };
    let migrated = false;
    if (saved.settings && Number(saved.settings.defaultModelVersion || 0) < DEFAULT_SETTINGS.defaultModelVersion) {
      if (!saved.settings.model || saved.settings.model === 'general') {
        settings.model = DEFAULT_MODEL;
        settings.modelLanguage = MODEL_LANGUAGES[0];
      }
      settings.defaultModelVersion = DEFAULT_SETTINGS.defaultModelVersion;
      migrated = true;
    }
    this.data = {
      settings,
      dictionary: Array.isArray(saved.dictionary) ? saved.dictionary : [],
      snippets: Array.isArray(saved.snippets) ? saved.snippets : [],
      account: saved.account || null, // { email, keyId, prefix, source } without the key itself
      pasteToken: typeof saved.pasteToken === 'string' ? saved.pasteToken : null, // Wayland: null = not allowed yet
    };
    this._loadNotes(saved.notes);
    this._loadHistory();
    this.prune();
    if (migrated) this._save();
  }

  /** Notes have a file of their own since version 1. Before, they were in voice.json. */
  _loadNotes(older) {
    const notes = readJson(this._file('notes'), null);
    this.notes = Array.isArray(notes) ? notes : Array.isArray(older) ? older : [];
    if (!Array.isArray(older)) return;
    if (!Array.isArray(notes)) this._write('notes', this.notes);
    this._save(); // without the notes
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
  _saveNotes() { this._write('notes', this.notes); }

  get settings() { return this.data.settings; }

  updateSettings(patch) {
    const s = this.data.settings;
    for (const [key, value] of Object.entries(patch || {})) {
      if (!(key in DEFAULT_SETTINGS) || key === 'defaultModelVersion') continue;
      if (CHOICES[key]) { if (CHOICES[key].includes(value)) s[key] = value; }
      else if (key === 'languages') {
        if (Array.isArray(value)) s.languages = [...new Set(value.filter((v) => /^[a-z]{2,3}$/.test(v)))].slice(0, 12);
      } else if (key === 'microphone') {
        s.microphone = value?.id ? { id: String(value.id).slice(0, 200), label: String(value.label || '').slice(0, 200) } : null;
      } else if (key === 'conditions') {
        if (value === CONDITIONS) s.conditions = { version: value, at: this.now() };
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
    // Whoever signs in next has to accept the conditions and decide about storage, too.
    const before = this.data.account;
    if (before?.source && before.email !== account?.email) Object.assign(this.settings, { conditions: null, shareRecordings: false });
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

  /** Several words at once. Returns how many were new. */
  addWords(words) {
    const known = new Set(this.data.dictionary.map((e) => e.word.toLowerCase()));
    let added = 0;
    for (const raw of words) {
      const word = String(raw).trim().replace(/\s+/g, ' ').slice(0, 80);
      if (!word || known.has(word.toLowerCase())) continue;
      known.add(word.toLowerCase());
      this.data.dictionary.unshift({ id: crypto.randomUUID(), word, from: [], source: 'manual', at: this.now() });
      added++;
    }
    if (added) this._save();
    return added;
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

  /** Changes only what is given. `deleted` moves a note to the trash and back. */
  saveNote({ id, title, text, pinned, deleted }) {
    let note = this.notes.find((n) => n.id === id);
    if (!note) {
      note = { id: crypto.randomUUID(), text: '', created: this.now(), at: this.now() };
      this.notes.unshift(note);
    }
    const next = { title: title === undefined ? note.title || '' : clean(String(title), 200).replace(/\n/g, ' '), text: text === undefined ? note.text : clean(String(text), 200000) };
    if (next.title !== (note.title || '') || next.text !== note.text) Object.assign(note, next, { at: this.now() });
    if (!note.title) delete note.title;
    if (pinned === true) note.pinned = true; else if (pinned === false) delete note.pinned;
    if (deleted === true) note.deleted = this.now(); else if (deleted === false) delete note.deleted;
    this._saveNotes();
    return note;
  }

  /** For good. Notes usually go to the trash first, see saveNote. */
  remove(kind, id) {
    if (kind === 'notes') {
      this.notes = this.notes.filter((n) => n.id !== id);
      this._saveNotes();
    } else if (kind === 'trash') {
      this.notes = this.notes.filter((n) => !n.deleted);
      this._saveNotes();
    } else if (['dictionary', 'snippets'].includes(kind)) {
      this.data[kind] = this.data[kind].filter((e) => e.id !== id);
      this._save();
    }
  }

  // ---- Backup ----------------------------------------------------------------

  backup() {
    return {
      app: 'JAR Auris', format: 1, saved: new Date(this.now()).toISOString(),
      settings: Object.fromEntries(PORTABLE.map((k) => [k, this.settings[k]])),
      dictionary: this.data.dictionary, snippets: this.data.snippets, notes: this.notes,
      history: this.history.filter((e) => e.status === 'ok'), stats: this.stats,
    };
  }

  /** Adds what is missing here. Of two versions of a note, the newer one stays. Nothing is deleted. */
  restore(file) {
    if (!isObject(file) || file.app !== 'JAR Auris' || !Array.isArray(file.notes)) throw new Error('This file isn’t a JAR Auris backup.');
    if (file.format !== 1) throw new Error('This backup is from a newer version. Update JAR Auris first.');
    const list = (v) => (Array.isArray(v) ? v.filter(isObject) : []);
    const id = (v) => (/^[\w-]{1,64}$/.test(v) ? v : crypto.randomUUID());
    const added = { notes: 0, dictionary: 0, snippets: 0, history: 0 };

    for (const n of list(file.notes)) {
      const note = { id: id(n.id), text: clean(n.text, 200000), created: count(n.created) || count(n.at) || this.now(), at: count(n.at) || this.now() };
      if (clean(n.title, 200)) note.title = clean(n.title, 200);
      if (n.pinned === true) note.pinned = true;
      if (count(n.deleted)) note.deleted = n.deleted;
      const at = this.notes.findIndex((e) => e.id === note.id);
      if (at < 0) this.notes.push(note); else if (this.notes[at].at < note.at) this.notes[at] = note; else continue;
      added.notes++;
    }
    for (const e of list(file.dictionary)) {
      const word = clean(e.word, 80).trim();
      if (!word || this.data.dictionary.some((d) => d.word.toLowerCase() === word.toLowerCase())) continue;
      this.data.dictionary.push({ id: crypto.randomUUID(), word, from: (Array.isArray(e.from) ? e.from : []).map((f) => clean(f, 80)).filter(Boolean).slice(0, 10), source: e.source === 'learned' ? 'learned' : 'manual', at: count(e.at) || this.now() });
      added.dictionary++;
    }
    for (const e of list(file.snippets)) {
      const trigger = clean(e.trigger, 80).trim(), text = clean(e.text, 10000);
      if (!trigger || !text.trim() || this.data.snippets.some((d) => d.trigger.toLowerCase() === trigger.toLowerCase())) continue;
      this.data.snippets.push({ id: crypto.randomUUID(), trigger, text, at: count(e.at) || this.now() });
      added.snippets++;
    }
    if (this.settings.retention !== 'never') {
      const known = new Set(this.history.map((e) => e.id));
      for (const e of list(file.history)) {
        const entry = { id: id(e.id), at: count(e.at), ms: count(e.ms), app: isObject(e.app) ? { id: clean(e.app.id, 200), name: clean(e.app.name, 200) } : null,
          category: clean(e.category, 20) || 'other', status: 'ok', text: clean(e.text, 100000), raw: clean(e.raw, 100000), words: count(e.words),
          language: clean(e.language, 20), backend: clean(e.backend, 40), latencyMs: count(e.latencyMs) };
        if (!entry.at || !entry.text || known.has(entry.id)) continue;
        this.history.push(entry);
        added.history++;
      }
      this.history.sort((a, b) => b.at - a.at);
      this.history.splice(MAX_HISTORY);
      this._write('history', this.history);
    }
    if (!this.stats.words && isObject(file.stats)) this._restoreStats(file.stats);
    this._saveNotes();
    this.updateSettings(Object.fromEntries(PORTABLE.filter((k) => isObject(file.settings) && k in file.settings).map((k) => [k, file.settings[k]])));
    this.prune();
    return added;
  }

  _restoreStats(from) {
    const counts = (v) => Object.fromEntries(Object.entries(isObject(v) ? v : {}).slice(0, 500).filter(([, n]) => count(n)).map(([k, n]) => [clean(k, 200), n]));
    const s = this.stats;
    for (const key of ['words', 'ms', 'fixes', 'requests', 'audioMs', 'latencyMs']) s[key] = count(from[key]);
    s.backends = counts(from.backends);
    s.days = {};
    for (const [day, d] of Object.entries(isObject(from.days) ? from.days : {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isObject(d)) continue;
      s.days[day] = { words: count(d.words), ms: count(d.ms), count: count(d.count), fixes: count(d.fixes), apps: counts(d.apps), categories: counts(d.categories) };
    }
    this._write('stats', s);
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

  /** Applies the retention setting and empties the trash. */
  prune() {
    const old = this.now() - TRASH_DAYS * DAY;
    if (this.notes.some((n) => n.deleted < old)) {
      this.notes = this.notes.filter((n) => !(n.deleted < old));
      this._saveNotes();
    }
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

  /** What is left of the account's minutes, as the service last said. */
  setAllowance({ limitSeconds, usedSeconds, remainingSeconds }) {
    this.stats.allowance = Number.isFinite(limitSeconds) ? { limitSeconds, usedSeconds, remainingSeconds, at: this.now() } : null;
    this._write('stats', this.stats);
  }

  countRequest({ backend, audioMs, latencyMs, allowance }) {
    const s = this.stats;
    if (allowance) s.allowance = Number.isFinite(allowance.limitSeconds) ? { ...allowance, at: this.now() } : null;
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
