import fs from 'node:fs';

/**
 * JAR hypo and JAR hyper on this very computer. Each runs in its own model server (package "jar-models"), and this class
 * passes signed clips on to it. A clip stays in memory and never leaves the computer: only loopback addresses are allowed.
 */

const PORTS = { 'jar-hypo': 8080, 'jar-hyper': 8081 }; // as the start program for PCs sets them
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const RETRY_MS = 30_000;
const CHECK_TIMEOUT_MS = 60_000;
const WORDS_RETRY_MS = 10 * 60_000;

/** What a model server answers with a 400 if it was started without its word list. Exactly this text. */
export const NO_WORD_LIST = 'This server has no word list; leave out the field words.';

/** One second of silence. */
function silence() {
  const wav = Buffer.alloc(44 + 32_000);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(32_000, 40);
  return wav;
}

/** The model servers of `settings.json` from the start program for PCs, or of JAR_LOCAL_HYPO_URL and _KEY (same for HYPER). */
export function readLocalModels({ env = process.env, settingsFile = env.JAR_LOCAL_MODELS_FILE || '' } = {}) {
  const found = new Map();
  if (settingsFile) {
    let settings;
    try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { throw new Error(`${settingsFile} can’t be read. Run the start program for the models first.`); }
    for (const id of Array.isArray(settings.models) ? settings.models : []) {
      if (PORTS[id]) found.set(id, { id, url: `http://127.0.0.1:${PORTS[id]}`, key: String(settings.keys?.[id] || '') });
    }
  }
  for (const id of Object.keys(PORTS)) {
    const name = `JAR_LOCAL_${id.slice(4).toUpperCase()}`;
    if (env[`${name}_URL`]) found.set(id, { id, url: env[`${name}_URL`], key: env[`${name}_KEY`] || '' });
  }
  return [...found.values()];
}

export class LocalModels {
  constructor({ servers, fetchImpl = globalThis.fetch, onChange = () => {} }) {
    this.servers = servers.map(({ id, url, key }) => {
      const address = new URL(url);
      if (address.protocol !== 'http:' || !LOOPBACK.includes(address.hostname)) throw new Error(`${id} has to run on this computer, at http://127.0.0.1`);
      if (!/^[\x21-\x7e]+$/.test(key)) throw new Error(`The key for ${id} is missing or contains characters that can’t be sent.`);
      return { id, url: address.origin, key, ready: false, words: false, checking: false, problem: '', checkedAt: -Infinity };
    });
    this.fetch = fetchImpl;
    this.onChange = onChange; // (id, ready, problem, words)
  }

  /** The models that answer correctly right now. */
  ready() {
    return this.servers.filter((server) => server.ready).map((server) => server.id);
  }

  /** Those of them that also use a word list. Only they get recordings that come with one. */
  readyForWords() {
    return this.servers.filter((server) => server.ready && server.words).map((server) => server.id);
  }

  /**
   * Tries the servers that aren't ready with a second of silence, each at most every 30 seconds, and then once more with a
   * word list. A server that only lacks the list is tried again every 10 minutes. Never throws.
   */
  async refresh(signal) {
    const isDue = ({ ready, words, checking, checkedAt }) => !(ready && words) && !checking && Date.now() - checkedAt >= (ready ? WORDS_RETRY_MS : RETRY_MS);
    await Promise.all(this.servers.filter(isDue).map(async (server) => {
      server.checking = true;
      const limit = AbortSignal.timeout(CHECK_TIMEOUT_MS);
      try {
        const test = { audioBytes: silence(), signal: signal ? AbortSignal.any([signal, limit]) : limit };
        await this._ask(server, test);
        const words = await this._ask(server, { ...test, words: ['Midazolam'] }).then(() => true, () => false);
        signal?.throwIfAborted();
        this._note(server, true, '', words);
      } catch (err) {
        if (!signal?.aborted) this._note(server, false, err.message);
      } finally {
        server.checking = false;
      }
    }));
  }

  _note(server, ready, problem, words = false) {
    const changed = server.ready !== ready || server.problem !== problem || server.words !== words;
    Object.assign(server, { ready, problem, words, checkedAt: Date.now() });
    if (changed) this.onChange(server.id, ready, problem, words);
  }

  /** The answer for the J.A.R. server. Errors carry `status` 400 or 413 if the recording itself was refused. They never quote anything. */
  async transcribe({ model, audioBytes, filename, contentType, words = [], signal }) {
    const server = this.servers.find((s) => s.id === model);
    if (!server) throw new Error(`${model} doesn’t run on this computer`);
    try {
      return await this._ask(server, { audioBytes, filename, contentType, words, signal });
    } catch (err) {
      if (err.noWords) this._note(server, true, ''); // it still takes recordings without a list
      else if (!err.status && !signal?.aborted) this._note(server, false, err.message); // no more clips until it answers again
      throw err;
    }
  }

  async _ask({ id, url, key }, { audioBytes, filename = 'audio.wav', contentType = 'audio/wav', words = [], signal }) {
    const form = new FormData();
    form.append('file', new Blob([audioBytes], { type: contentType }), filename);
    form.append('language', 'de');
    form.append('response_format', 'verbose_json');
    if (words.length) form.append('words', JSON.stringify(words));
    let res, data;
    try {
      res = await this.fetch(`${url}/v1/audio/transcriptions`, { method: 'POST', headers: { 'X-JAR-Key': key }, body: form, redirect: 'error', signal });
      if (res.ok) data = await res.json();
      else if (words.length && res.status === 400) data = await res.json().catch(() => null); // the reason can be the missing word list
      else await res.body?.cancel();
    } catch {
      signal?.throwIfAborted();
      throw new Error(`${id} doesn’t answer at ${url}`);
    }
    const ran = res.headers.get('x-jar-model');
    if (ran !== id) throw new Error(`Another program answers at ${url}, not ${id}`);
    const noWords = () => Object.assign(new Error(`${id} doesn’t use word lists`), { noWords: true });
    if (res.status === 400 && data?.error === NO_WORD_LIST) throw noWords();
    if ([400, 413].includes(res.status)) throw Object.assign(new Error(`${id} refused the recording (HTTP ${res.status})`), { status: res.status });
    if (res.status === 401) throw new Error(`${id} refused the key`);
    if (!res.ok) throw new Error(`${id} had a problem (HTTP ${res.status})`);
    if (res.headers.get('x-jar-zero-retention') !== 'true') throw new Error(`${id} doesn’t promise to keep nothing (JAR_PRIVATE_EU), so this computer gets no recordings`);
    if (typeof data?.text !== 'string' || !Array.isArray(data.segments)) throw new Error(`${id} sent an unreadable answer`);
    if (words.length && !Array.isArray(data.corrections)) throw noWords();
    return { model: id, zeroRetention: true, text: data.text, segments: data.segments, ...(words.length ? { corrections: data.corrections } : {}), duration: Number(data.duration) || 0 };
  }
}
