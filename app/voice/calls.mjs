import { createAccountApiKey, signOutSupabaseSession } from '../../shared/supabase-auth.mjs';
import { createDashboard } from './account.mjs';
import { fileName, sortNotes, toMarkdown, withTitle } from './notes.mjs';
import { learnCorrections } from './text.mjs';
import { periods, usageRows } from './usage.mjs';

// A leading =, +, - or @ would run as a formula in a spreadsheet.
const cell = (v) => `"${String(v ?? '').replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"`;
const csv = (rows) => `\uFEFF${rows.map((r) => `${r.map(cell).join(',')}\r\n`).join('')}`;

const SAVE = { dictionary: 'saveWord', snippets: 'saveSnippet', notes: 'saveNote' };

/**
 * What the pages can ask for on computers and phones alike. Errors carry a message for the user.
 *
 * secret:   { get(), set(key) }, the API key
 * copyText: async (text)
 * session:  AccountSession, for the dashboard
 * access:   what the account may use besides dictation, only on computers
 * saveFile: async (name, content) => the saved name, or null if the user changed their mind
 * notePdf:  async (note) => content of a PDF file, only on computers
 */
export function createCalls({ store, api, controller, secret, session, access, browserSignIn, deviceName, copyText, saveFile, notePdf, changed, historyChanged, fetchImpl }) {
  const dashboard = createDashboard({ session, api });
  const server = { supabaseUrl: session.url, publishableKey: session.publishableKey, fetchImpl };
  const today = () => new Date().toISOString().slice(0, 10);
  let turn = 0; // counts sign-ins and sign-outs, because each takes a moment
  let waiting = null; // signed in, but the plan has no free API key: { session, provider }
  const stopWaiting = () => { if (waiting) void signOutSupabaseSession({ ...server, accessToken: waiting.session.accessToken }); waiting = null; };

  return {
    history: (query) => store.queryHistory(query),
    status: () => api.status(),
    stopWaiting,

    /**
     * Returns { keys } if the plan has no free API key. The user then picks one, and `replace` is the key to revoke.
     */
    async signIn({ email, password, provider, replace }) {
      access?.clear();
      turn++;
      const generation = access?.generation;
      const current = () => access?.generation === generation; // not signed out in the meantime
      const before = replace ? waiting : null;
      if (replace && !before) throw new Error('That took too long. Sign in again.');
      if (before) waiting = null; else stopWaiting();
      const browser = before ? before.provider : browserSignIn && provider;
      let r;
      try {
        r = await createAccountApiKey({
          authenticate: before ? async () => before.session : browser ? () => browserSignIn(browser) : undefined,
          email, password, name: deviceName, replaceKeyIds: [store.data.account?.keyId, replace].filter(Boolean), keepSession: true, ...server,
          onAuthenticated: (from) => (access && current() ? access.exchange(from.accessToken, from.email) : undefined),
        });
      } catch (err) {
        if (err.code !== 'limit-reached' || !err.session?.userId || !current()) throw err;
        waiting = { session: err.session, provider: browser };
        return { keys: await session.keysOf(err.session) };
      }
      if (current()) await secret.set(r.key);
      if (!current()) return void signOutSupabaseSession({ ...server, accessToken: r.session.accessToken });
      await session.adopt(r.session);
      store.setAccount({ email: r.email, keyId: r.keyId, prefix: r.prefix, source: 'sign-in', ...(browser ? { provider: browser } : {}) });
      changed();
    },
    async useKey({ key }) {
      const clean = String(key || '').trim();
      if (!/^\S{16,200}$/.test(clean)) throw new Error('That doesn’t look like an API key.');
      await api.checkKey(clean).catch((err) => {
        throw err.code === 'bad-key' ? new Error('This API key isn’t valid. Check that you copied all of it, and that it wasn’t revoked.') : err;
      });
      access?.clear();
      await session.end(); // the key may belong to another account
      await secret.set(clean);
      store.setAccount({ email: null, keyId: null, prefix: clean.slice(0, 10), source: 'key' });
      changed();
    },
    async signOut() {
      access?.clear();
      stopWaiting();
      const mine = ++turn, keyId = store.data.account?.keyId;
      await secret.set('');
      store.setAccount(keyId ? { keyId } : null);
      changed();
      // The key would stay valid and take up a place in the plan. If this fails, it is revoked with the next sign-in here.
      if (keyId && session.saved) await session.rpc('revoke_api_key', { p_key_id: keyId }).then(() => { if (mine === turn) store.setAccount(null); }, () => {});
      if (mine === turn) await session.end();
    },
    /** Which account is in use, without the key itself. */
    account() {
      const { account } = store.data;
      return secret.get() ? { email: account?.email || null, prefix: account?.prefix || '', source: account?.source || 'key', ...(account?.provider ? { provider: account.provider } : {}) } : null;
    },

    /** action: 'load', 'export', or one of the things that can be done there */
    async dashboard({ action, ...arg }) {
      if (action === 'export') {
        const r = await dashboard.load(arg);
        const names = { dictation: 'Dictation with JAR Auris', playground: 'Playground' };
        const rows = periods(usageRows(r), r.days).current.sort((a, b) => a.day.localeCompare(b.day))
          .map((u) => [u.day, names[u.source] || r.keys?.find((k) => k.id === u.source)?.name || u.source, u.requests, Math.round(u.seconds), u.errors]);
        if (!rows.length) throw new Error(Object.values(r.errors)[0] || 'There is no usage in this period.');
        return saveFile(`JAR usage ${today()}.csv`, csv([['day', 'source', 'requests', 'seconds', 'failed'], ...rows]));
      }
      if (!Object.hasOwn(dashboard, action)) throw new Error('Unknown action');
      const result = await dashboard[action](arg);
      if (action === 'load' && result.dictation) store.setAllowance(result.dictation.allowance);
      // Without its own key this device can't dictate any more.
      if (action === 'revokeKey' && arg.id === store.data.account?.keyId) {
        store.setAccount({ ...store.data.account, keyId: null });
        await this.signOut();
      }
      return result;
    },

    save({ kind, entry }) {
      if (!Object.hasOwn(SAVE, kind)) throw new Error('Unknown list');
      const { id, word, from, trigger, text, title, pinned, deleted } = entry || {};
      const saved = store[SAVE[kind]]({ id, word, from, trigger, text, title, pinned, deleted });
      changed();
      return saved;
    },
    remove({ kind, id }) {
      store.remove(kind, id);
      changed();
    },
    /** Words separated by lines or commas. */
    addWords({ text }) {
      const words = String(text || '').slice(0, 50000).split(/[\n,;]+/).map((w) => w.trim()).filter(Boolean).slice(0, 1000);
      const added = store.addWords(words);
      changed();
      return { added, known: new Set(words.map((w) => w.toLowerCase())).size - added };
    },
    copy: ({ text }) => copyText(String(text || '')),

    async exportNote({ id, as }) {
      const note = store.notes.find((n) => n.id === id);
      if (!note) throw new Error('That note no longer exists.');
      if (as === 'pdf') return saveFile(fileName(note, 'pdf'), await notePdf(note));
      if (as === 'md') return saveFile(fileName(note, 'md'), toMarkdown(note));
      return saveFile(fileName(note, 'txt'), `${note.title ? `${note.title}\n\n` : ''}${note.text.trimEnd()}\n`);
    },
    exportNotes() {
      const notes = sortNotes(store.notes.filter((n) => !n.deleted), 'created');
      if (!notes.length) throw new Error('There are no notes yet.');
      return saveFile(`JAR Auris notes ${today()}.md`, notes.map((n) => toMarkdown(withTitle(n))).join('\n---\n\n'));
    },
    backup: () => saveFile(`JAR Auris backup ${today()}.json`, `${JSON.stringify(store.backup(), null, 1)}\n`),
    restore({ text }) {
      let file;
      try { file = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { throw new Error('This file isn’t a JAR Auris backup.'); }
      const added = store.restore(file);
      historyChanged();
      changed();
      return added;
    },

    async entry({ id, action, text }) {
      const entry = store.find(id);
      if (!entry) throw new Error('That entry no longer exists.');
      let learned = [];
      if (action === 'copy') await copyText(entry.text);
      else if (action === 'copy-raw') await copyText(entry.raw || entry.text);
      else if (action === 'delete') store.deleteEntry(id);
      else if (action === 'retry') controller.retry(id);
      else if (action === 'edit') {
        const next = String(text || '').slice(0, 100000);
        if (store.settings.autoLearn) {
          learned = learnCorrections(entry.text, next).map((c) => store.saveWord({ ...c, source: 'learned' }).word);
          if (learned.length) store.countFixes(learned.length);
        }
        store.record({ ...entry, text: next });
      }
      historyChanged();
      changed();
      return { learned };
    },
    clearHistory() {
      store.clearHistory();
      historyChanged();
      changed();
    },
    export() {
      if (!store.history.length) throw new Error('There are no dictations yet.');
      return saveFile(`JAR Auris history ${today()}.csv`, csv([['time', 'app', 'language', 'words', 'text'],
      ...store.history.filter((e) => e.status === 'ok').map((e) => [new Date(e.at).toISOString(), e.app?.name, e.language, e.words, e.text])]));
    },
  };
}
