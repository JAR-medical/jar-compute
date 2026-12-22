import { createAccountApiKey } from '../../shared/supabase-auth.mjs';
import { learnCorrections } from './text.mjs';

const SAVE = { dictionary: 'saveWord', snippets: 'saveSnippet', notes: 'saveNote' };

/**
 * What the pages can ask for on computers and phones alike. Errors carry a message for the user.
 *
 * secret:   { get(), set(key) }, the API key
 * copyText: async (text)
 * access:   what the account may use besides dictation, only on computers
 * saveFile: async (name, text) => the saved name, or null if the user changed their mind
 */
export function createCalls({ store, api, controller, secret, access, browserSignIn, deviceName, copyText, saveFile, changed, historyChanged, fetchImpl }) {
  return {
    history: (query) => store.queryHistory(query),
    status: () => api.status(),

    async signIn({ email, password, provider }) {
      access?.clear();
      const generation = access?.generation;
      const current = () => access?.generation === generation; // not signed out in the meantime
      const r = await createAccountApiKey({
        authenticate: provider && browserSignIn ? () => browserSignIn(provider) : undefined,
        email, password, name: deviceName, replaceKeyId: store.data.account?.keyId || null, fetchImpl,
        onAuthenticated: (session) => (access && current() ? access.exchange(session.accessToken, session.email) : undefined),
      });
      if (!current()) return;
      await secret.set(r.key);
      if (!current()) return;
      store.setAccount({ email: r.email, keyId: r.keyId, prefix: r.prefix, source: 'sign-in', ...(provider && browserSignIn ? { provider } : {}) });
      changed();
    },
    async useKey({ key }) {
      const clean = String(key || '').trim();
      if (!/^\S{16,200}$/.test(clean)) throw new Error('That doesn’t look like an API key.');
      await api.checkKey(clean);
      access?.clear();
      await secret.set(clean);
      store.setAccount({ email: null, keyId: null, prefix: clean.slice(0, 10), source: 'key' });
      changed();
    },
    async signOut() {
      access?.clear();
      await secret.set('');
      // Remember which key to revoke when this device signs in again.
      store.setAccount(store.data.account?.keyId ? { keyId: store.data.account.keyId } : null);
      changed();
    },
    /** Which account is in use, without the key itself. */
    account() {
      const { account } = store.data;
      return secret.get() ? { email: account?.email || null, prefix: account?.prefix || '', source: account?.source || 'key', ...(account?.provider ? { provider: account.provider } : {}) } : null;
    },

    save({ kind, entry }) {
      if (!Object.hasOwn(SAVE, kind)) throw new Error('Unknown list');
      const { id, word, from, trigger, text } = entry || {};
      const saved = store[SAVE[kind]]({ id, word, from, trigger, text });
      changed();
      return saved;
    },
    remove({ kind, id }) {
      store.remove(kind, id);
      changed();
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
    async export() {
      // A leading =, +, - or @ would run as a formula in a spreadsheet.
      const cell = (v) => `"${String(v ?? '').replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"`;
      const rows = store.history.filter((e) => e.status === 'ok')
        .map((e) => [new Date(e.at).toISOString(), e.app?.name, e.language, e.words, e.text].map(cell).join(','));
      return saveFile('dictation-history.csv', `\uFEFFtime,app,language,words,text\r\n${rows.join('\r\n')}\r\n`);
    },
  };
}
