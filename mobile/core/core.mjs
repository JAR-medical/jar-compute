/** Dictation on phones: the same rules, lists and history as on computers, without the compute part. */
import fs from 'node:fs';
import { AccountSession } from '../../app/voice/account.mjs';
import { VoiceApi } from '../../app/voice/api.mjs';
import { createCalls } from '../../app/voice/calls.mjs';
import { DictationController } from '../../app/voice/controller.mjs';
import { PRODUCTION_COORDINATOR } from '../../shared/coordinator-url.mjs';
import { isUnspaced } from '../../app/voice/text.mjs';
import { portalUrl } from '../../shared/supabase-auth.mjs';
import host, { answer, ask, emit } from './host.mjs';
import { AppStore, KeyboardStore } from './stores.mjs';
import { runTimer } from './web.mjs';

const MAX_RECORDING_MS = 5 * 60 * 1000;
const OWN_PAGES = { id: 'scratchpad', name: 'JAR Auris' };

/** Keeps dictated text apart from the words around the cursor. */
export function fitText(text, before = '', after = '') {
  const joined = /[^\s([{<«„“‘"'/@#-]$/u.test(before) && /^[\p{L}\p{N}([{«„“"']/u.test(text) && !isUnspaced(before);
  return (joined ? ' ' : '') + (/^\s/.test(after) ? text.replace(/ $/, '') : text);
}

/**
 * role:     'app', or 'keyboard' for the iPhone keyboard, which runs in a process of its own
 * platform: 'ios' or 'android'
 */
export function createCore({ role, platform, device, version, baseUrl = PRODUCTION_COORDINATOR, accountUrl }) {
  const store = new (role === 'keyboard' ? KeyboardStore : AppStore)('voice');
  // The phone keeps one secret: the API key, or since version 1 the key and the session of the account as JSON.
  const secrets = () => { const kept = host.getKey(); return kept.startsWith('{') ? JSON.parse(kept) : { key: kept, session: '' }; };
  const keep = (part) => { const all = { ...secrets(), ...part }; host.setKey(all.session ? JSON.stringify(all) : all.key); };
  const secret = { get: () => secrets().key, set: async (key) => keep({ key }) };
  const session = new AccountSession({ secret: { get: () => secrets().session, set: async (value) => keep({ session: value }) }, fetchImpl: fetch, ...(accountUrl ? { url: accountUrl } : {}) });
  const api = new VoiceApi({ baseUrl, userAgent: `JAR-Auris/${version}`, getKey: async () => secret.get(), fetchImpl: fetch });

  // ---- Recording and inserting, done by the phone -----------------------------------------------

  const folder = `recordings-${role}`;
  fs.mkdirSync(folder);
  for (const left of fs.readdirSync(folder)) fs.rmSync(`${folder}/${left}`); // the app was closed while recording
  const file = (id) => `${folder}/${id}.wav`;
  // Phones stop a moment after they were asked to. The next recording waits, or that stop would end it.
  let free = Promise.resolve();
  const ended = new Map();
  const end = (id) => { ended.get(id)?.(); ended.delete(id); };
  const stop = (id) => ask('record-stop').finally(() => end(id));
  const recorder = {
    async start(id) {
      const before = free;
      free = new Promise((resolve) => ended.set(id, resolve));
      await before;
      try { await ask('record', { file: file(id) }); } catch (err) { end(id); throw err; }
    },
    stop: async (id) => ({ ...await stop(id), wav: { path: file(id) } }),
    discard: async (id) => { await stop(id); recorder.forget(id); },
    forget: (id) => fs.rmSync(file(id)),
  };

  let fromPage = false; // dictated with the button in the app, not with the keyboard or bubble
  async function insert({ text, pressEnter, app }) {
    const to = app?.id === OWN_PAGES.id ? askPage : ask;
    const { before, after } = await to('cursor') || {};
    const { pasted, reason } = await to('insert', { text: fitText(text, before, after), pressEnter: Boolean(pressEnter) }) || {};
    if (!pasted && !reason && text) await ask('copy', { text: text.trimEnd() });
    return { pasted, reason: reason || 'Copied. You can paste it anywhere.' };
  }

  const controller = new DictationController({
    store, api, recorder, insert, maxRecordingMs: MAX_RECORDING_MS, signedIn: () => Boolean(secret.get()),
    getApp: async () => (fromPage ? OWN_PAGES : await ask('app') || { id: '', name: '' }),
  });
  controller.on('state', (state) => { emit('dictation', state); tellPages('dictation', state); changed(); });
  controller.on('notice', (notice) => { emit('notice', notice); tellPages('notice', notice); });
  controller.on('history', () => historyChanged());

  const dictation = {
    toggle: () => controller.toggleHands(),
    hold: () => controller.begin('hold'),
    release: () => { if (controller.rec?.mode === 'hold') controller.finish(); },
    finish: () => controller.finish(),
    cancel: () => (controller.rec ? controller.cancel() : controller.giveUp()),
    undo: () => controller.undoCancel(),
    retry: ({ id }) => controller.retry(id, { insert: true }),
    'paste-last': () => controller.pasteLast(),
  };
  function dictate({ action, id }, page = false) {
    if (!controller.rec) fromPage = page;
    if (Object.hasOwn(dictation, action)) dictation[action]({ id });
  }

  // ---- Pages --------------------------------------------------------------------------------------

  let permissions = {};
  let pagesOpen = false;
  const snapshot = () => ({
    version, platform, device, permissions, settings: store.settings, account: calls.account(), keySaved: true,
    dictionary: store.data.dictionary, snippets: store.data.snippets, notes: store.notes,
    insights: store.insights(), dictation: controller.getState(),
  });
  const tellPages = (event, value) => { if (pagesOpen) emit('page', { event, value }); };
  /** Asks the pages, which reply with `answer`. Null if none are open. */
  const asked = new Map();
  let lastAsk = 0;
  const askPage = (name, arg) => new Promise((resolve) => {
    if (!pagesOpen) return resolve(null);
    asked.set(++lastAsk, resolve);
    tellPages('ask', { id: lastAsk, name, arg });
  });
  const historyChanged = () => tellPages('history-changed');
  let wanted = null; // the page to show, from before the pages were ready
  let pushTimer = 0;
  function changed() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      tellPages('state', snapshot());
      emit('settings', settings());
    }, 30);
  }
  /** What the keyboard and the bubble need to know. */
  const settings = () => ({
    signedIn: Boolean(secret.get()), style: store.settings.styles.other, haptics: store.settings.haptics,
    onboarded: store.settings.onboarded, showBubble: store.settings.showBubble, bubbleSize: store.settings.bubbleSize,
  });

  const calls = createCalls({
    store, api, controller, secret, session, changed, historyChanged, fetchImpl: fetch,
    deviceName: `JAR Auris (${device})`,
    copyText: (text) => ask('copy', { text }),
    saveFile: (name, text) => ask('save-file', { name, text }),
  });
  // Errors cross the bridge as data, so the page can show the plain message.
  const attempt = (fn) => async (arg) => {
    try { return { ok: true, value: await fn(arg) }; } catch (err) { return { ok: false, error: err.message }; }
  };
  const pageCalls = {
    state() {
      pagesOpen = true;
      if (wanted) setTimeout(() => { tellPages('open', wanted); wanted = null; }); // after the reply
      return snapshot();
    },
    answer: ({ id, value }) => { asked.get(id)?.(value); asked.delete(id); },
    history: calls.history,
    status: calls.status,
    models: attempt(calls.models),
    settings: attempt((patch) => {
      store.updateSettings(patch);
      if ('retention' in patch) historyChanged();
      changed();
    }),
    signIn: attempt(calls.signIn),
    useKey: attempt(calls.useKey),
    signOut: calls.signOut,
    save: attempt(calls.save),
    remove: calls.remove,
    entry: attempt(calls.entry),
    clearHistory: calls.clearHistory,
    export: attempt(calls.export),
    dashboard: attempt((arg) => calls.dashboard(arg)),
    addWords: attempt(calls.addWords),
    copy: attempt(calls.copy),
    exportNote: attempt(calls.exportNote),
    exportNotes: attempt(calls.exportNotes),
    backup: attempt(calls.backup),
    restore: attempt(calls.restore),
    permission: attempt((arg) => ask('permission', arg)),
    refresh: () => ask('refresh'),
    dictate: (arg) => dictate(arg, true),
    openPortal: ({ section }) => ask('open-url', { url: portalUrl(section) }),
  };

  /** Commands of the phone itself. */
  const commands = {
    dictate,
    permissions(now) { permissions = now; changed(); },
    style({ style }) { store.updateSettings({ styles: { other: style } }); changed(); },
    /** The other process on iPhone, app or keyboard, may have changed something. */
    reload() { store.load(); historyChanged(); changed(); },
    prune() { store.prune(); historyChanged(); },
    open(page) { if (pagesOpen) tellPages('open', page); else wanted = page; },
    'pages-closed'() {
      pagesOpen = false;
      for (const resolve of asked.values()) resolve(null);
      asked.clear();
    },
    settings: changed,
  };
  return { store, controller, pageCalls, commands };
}

let core = null;

/** The functions the phone calls. */
globalThis.JarCore = {
  start(json) { core = createCore(JSON.parse(json)); core.commands.settings(); },
  run(name, json) { core.commands[name](json ? JSON.parse(json) : {}); },
  async page(id, name, json) {
    let value = null;
    try { value = await core.pageCalls[name](json ? JSON.parse(json) : {}); } catch (err) { value = { ok: false, error: err.message }; }
    emit('page-reply', { id, value: value ?? null });
  },
  answer,
  timer: runTimer,
};
