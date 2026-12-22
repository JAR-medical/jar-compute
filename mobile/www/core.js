(() => {
  // mobile/core/host.mjs
  var host = globalThis.JarHost;
  var host_default = host;
  var emit = (name, value = null) => host.emit(name, JSON.stringify(value));
  var lastId = 0;
  var waiting = /* @__PURE__ */ new Map();
  function ask(name, arg = {}) {
    const id = ++lastId;
    const reply = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
    host.ask(id, name, JSON.stringify(arg));
    return Object.assign(reply, { id });
  }
  function answer(id, error, json) {
    const { resolve, reject } = waiting.get(id) || {};
    if (!waiting.delete(id)) return;
    if (error) reject(new Error(error));
    else resolve(json ? JSON.parse(json) : null);
  }

  // mobile/core/web.mjs
  var lastTimer = 0;
  var timers = /* @__PURE__ */ new Map();
  function setTimeout(fn, ms = 0) {
    timers.set(++lastTimer, fn);
    host_default.timer(lastTimer, Math.max(0, Math.round(ms)));
    return lastTimer;
  }
  var clearTimeout = (id) => {
    timers.delete(id);
  };
  function runTimer(id) {
    const fn = timers.get(id);
    if (timers.delete(id)) fn();
  }
  var AbortSignal = class _AbortSignal {
    constructor() {
      this.aborted = false;
      this.listeners = [];
    }
    addEventListener(_type, fn) {
      this.listeners.push(fn);
    }
    abort() {
      if (this.aborted) return;
      this.aborted = true;
      for (const fn of this.listeners) fn();
    }
    static timeout(ms) {
      const signal = new _AbortSignal();
      setTimeout(() => signal.abort(), ms);
      return signal;
    }
    static any(signals) {
      const either = new _AbortSignal();
      for (const s of signals) if (s.aborted) either.abort();
      else s.addEventListener("abort", () => either.abort());
      return either;
    }
  };
  var AbortController = class {
    signal = new AbortSignal();
    abort() {
      this.signal.abort();
    }
  };
  var Blob = class {
    constructor([content], { type = "" } = {}) {
      this.path = content.path;
      this.type = type;
    }
  };
  var FormData = class {
    parts = [];
    append(name, value, filename) {
      this.parts.push(value instanceof Blob ? { name, filename, type: value.type, path: value.path } : { name, value: String(value) });
    }
  };
  async function fetch(url, { method = "GET", headers = {}, body, signal } = {}) {
    if (signal?.aborted) throw new Error("Aborted");
    const request = ask("http", { url, method, headers, ...body instanceof FormData ? { parts: body.parts } : { body } });
    signal?.addEventListener("abort", () => ask("http-abort", { id: request.id }).catch(() => {
    }));
    const r = await request;
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: (name) => r.headers[name.toLowerCase()] ?? null },
      text: async () => r.body,
      json: async () => JSON.parse(r.body)
    };
  }
  var URL = class {
    constructor(value) {
      const m = /^(https?:)\/\/(?:([^/?#@]*)@)?(\[[^\]/]+\]|[^/?#:@]+)(:\d+)?(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i.exec(String(value).trim());
      if (!m) throw new TypeError("Invalid URL");
      const [, protocol, user = "", hostname, port = "", pathname = "/", search = "", hash = ""] = m;
      Object.assign(this, { protocol: protocol.toLowerCase(), hostname: hostname.toLowerCase(), port: port.slice(1), pathname, search, hash });
      [this.username, this.password = ""] = user.split(":");
      this.href = `${this.protocol}//${user && `${user}@`}${this.hostname}${port}${pathname}${search}${hash}`;
    }
  };

  // mobile/core/node/fs.mjs
  var missing = (path) => Object.assign(new Error(`No such file: ${path}`), { code: "ENOENT" });
  var done = (ok, path) => {
    if (!ok) throw new Error(`Can’t write ${path}. Is the storage full?`);
  };
  var fs_default = {
    mkdirSync: (path) => host_default.makeFolder(path),
    readdirSync: (path) => JSON.parse(host_default.list(path)),
    readFileSync(path, encoding) {
      if (!host_default.exists(path)) throw missing(path);
      return encoding ? host_default.read(path) : { path };
    },
    writeFileSync(path, data) {
      if (typeof data === "string") done(host_default.write(path, data), path);
      else if (data.path !== path) done(host_default.move(data.path, path), path);
    },
    renameSync: (from, to) => done(host_default.move(from, to), to),
    rmSync: (path) => host_default.remove(path)
  };

  // shared/coordinator-url.mjs
  var PRODUCTION_COORDINATOR = "https://jar-compute.34.185.152.115.sslip.io";
  function parseCoordinatorUrl(value) {
    const url = new URL(value);
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || url.protocol !== "https:" && !(local && url.protocol === "http:")) {
      throw new Error("Use an HTTPS coordinator URL or a local development address.");
    }
    return url.href.replace(/\/+$/, "");
  }

  // app/voice/text.mjs
  var L = "(?<![\\p{L}\\p{N}])";
  var R = "(?![\\p{L}\\p{N}])";
  var escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  var upperFirst = (s) => s.replace(new RegExp("^(\\P{L}*)(\\p{Ll})", "u"), (_, a, b) => a + b.toUpperCase());
  var isUnspaced = (s) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}。、！？]$/u.test(s);
  var countWords = (s) => (String(s || "").match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []).length;
  var LANGUAGE_CODES = Object.fromEntries("en english,zh chinese,de german,es spanish,ru russian,ko korean,fr french,ja japanese,pt portuguese,tr turkish,pl polish,ca catalan,nl dutch,ar arabic,sv swedish,it italian,id indonesian,hi hindi,fi finnish,vi vietnamese,he hebrew,uk ukrainian,el greek,ms malay,cs czech,ro romanian,da danish,hu hungarian,ta tamil,no norwegian,th thai,ur urdu,hr croatian,bg bulgarian,lt lithuanian,la latin,mi maori,ml malayalam,cy welsh,sk slovak,te telugu,fa persian,lv latvian,bn bengali,sr serbian,az azerbaijani,sl slovenian,kn kannada,et estonian,mk macedonian,br breton,eu basque,is icelandic,hy armenian,ne nepali,mn mongolian,bs bosnian,kk kazakh,sq albanian,sw swahili,gl galician,mr marathi,pa punjabi,si sinhala,km khmer,sn shona,yo yoruba,so somali,af afrikaans,oc occitan,ka georgian,be belarusian,tg tajik,sd sindhi,gu gujarati,am amharic,yi yiddish,lo lao,uz uzbek,fo faroese,ht haitian creole,ps pashto,tk turkmen,nn nynorsk,mt maltese,sa sanskrit,lb luxembourgish,my myanmar,bo tibetan,tl tagalog,mg malagasy,as assamese,tt tatar,haw hawaiian,ln lingala,ha hausa,ba bashkir,jw javanese,su sundanese,yue cantonese".split(",").map((l) => [l.slice(l.indexOf(" ") + 1), l.slice(0, l.indexOf(" "))]));
  function languageCode(value) {
    const v = String(value || "").trim().toLowerCase();
    return LANGUAGE_CODES[v] || /^[a-z]{2,3}(?=$|[-_])/.exec(v)?.[0] || "";
  }
  var SOUND_TAG = new RegExp(
    "[\\[(*♪]+\\s*(?:blank[ _]?audio|silence|stille|no speech|inaudible|unverständlich|music|musik|applause|applaus|laughter|lachen|gelächter|noise|rauschen|räuspern|coughing|husten|sighs?|seufzt?|clears throat|beep|piep(?:en|ton)?)[^\\])*♪]{0,30}[\\])*♪]+",
    "giu"
  );
  var PHANTOMS = [
    // Subtitle credits of the videos the models learned from
    /^(untertitel|subtitle|sous-titr|subt[ií]tulo|sottotitol|legenda|napisy|ondertitel|субтитр|字幕).{0,60}amara\.org.{0,30}$/iu,
    /^untertitel(ung)? .{0,30}\b(ard|zdf|wdr|swr|br|ndr|mdr|rbb|orf|srf|funk)\b.{0,20}$/iu,
    /^untertitel von stephanie geiges[.!]*$/iu,
    /^sous-titrage (société radio-canada|st' ?501)[.!]*$/iu,
    /^субтитры .{0,20}dimatorzok[.!]*$/iu,
    /^(vielen dank|danke) (für'?s?|fürs) zuschauen[.!]*$/iu,
    /^thanks? (you )?(so much )?for watching[.!]*$/iu,
    /^(please )?subscribe( to (my|the) channel)?[.!]*$/iu,
    /^¡?(gracias por ver (el|este) v[ií]deo|merci d['’]avoir regardé (cette|la) vidéo|grazie per la visione|bedankt voor het kijken|продолжение следует|ご視聴ありがとうございました|谢谢观看)[\s.!…。！]*$/iu,
    /^[^\p{L}\p{N}]*$/u
  ];
  var lettersOf = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  function dropNonSpeech(text, prompt) {
    const out = text.replace(SOUND_TAG, " ").replace(/[ \t]+/g, " ").trim();
    if (PHANTOMS.some((re) => re.test(out))) return "";
    if (prompt.includes(",") && lettersOf(out) === lettersOf(prompt)) return "";
    return out;
  }
  var FILLERS = {
    // "um" and "er" are ordinary German words, so they only count as fillers in English.
    en: ["um+", "uh+", "uhm+", "erm+", "umm+", "hmm+", "mhm+"],
    de: ["äh+", "ähm+", "öhm+", "öh+", "ehm+", "hm+", "mhm+"],
    any: ["uh+", "uhm+", "äh+", "ähm+", "öhm+", "hmm+"]
  };
  function removeFillers(text, lang) {
    const words = (FILLERS[lang] || FILLERS.any).join("|");
    const re = new RegExp(`(,?)([ \\t]*)${L}(?:${words})${R}(\\.{3}|…|,)?([ \\t]*)`, "giu");
    let removed = 0;
    const out = text.replace(re, (_m, pre, _s1, post, _s2, offset) => {
      removed++;
      const before = text.slice(0, offset).trimEnd();
      const after = text.slice(offset + _m.length);
      const startsSentence = !before || /[.!?…:\n]$/u.test(before);
      if (startsSentence) return before ? " " : "";
      if (/^[.!?,;:]/u.test(after) || !after) return "";
      return pre ? ", " : " ";
    });
    return {
      text: out.replace(new RegExp("\\u0001[\\s,.;]*(\\p{L})?", "gu"), (_, c) => (c || "").toUpperCase()).replace(/[ \t]{2,}/g, " ").trim(),
      removed
    };
  }
  var NOT_AFTER = "(?<!(?:^|[^\\p{L}])(?:a|an|the|this|that|each|every|per|another|one|eine|einer|die|der|diese|dieser|jede|jeder|den|das|ein|einen)[ \\t]+)";
  var LINE = new RegExp(`[ \\t,;]*${NOT_AFTER}${L}(?:new line|newline|neue zeile|nächste zeile)${R}(?!\\s+(?:of|von|für|for)\\b)[ \\t]*[,.;:!?]?[ \\t]*`, "giu");
  var PARAGRAPH = new RegExp(`[ \\t,;]*${NOT_AFTER}${L}(?:new paragraph|neuer absatz|neuen absatz|nächster absatz)${R}(?!\\s+(?:of|von|für|for)\\b)[ \\t]*[,.;:!?]?[ \\t]*`, "giu");
  var PRESS_ENTER = new RegExp(`[ \\t,;.]*${L}(?:press enter|enter drücken|drücke enter)${R}[ \\t]*[.!]?\\s*$`, "iu");
  function applyLayoutCommands(text) {
    return text.replace(PARAGRAPH, "\n\n").replace(LINE, "\n").replace(/[ \t]*\n[ \t]*/g, "\n").replace(new RegExp("\\n+(\\p{Ll})", "gu"), (m, c) => m.slice(0, -1) + c.toUpperCase());
  }
  var STYLE_IDS = ["formal", "casual", "very_casual", "excited"];
  var GREETING = new RegExp("(^|[.!?\\n]\\s*)(hey|hi|hello|yeah|yep|ok|okay|so|well|hallo|servus|moin|ja|nein|also|na)( \\p{L}+)?,\\s+", "giu");
  function applyStyle(text, style) {
    if (!text) return text;
    let out = text;
    if (style === "casual" || style === "very_casual") {
      out = out.replace(GREETING, (_m, a, b, c) => `${a}${b}${c || ""} `).replace(/(?<![.…])\.(?=\s*$)/u, "");
      if (style === "very_casual") {
        out = out.replace(new RegExp("\\p{L}[\\p{L}\\p{N}'’-]*", "gu"), (w) => new RegExp("\\p{Lu}.*\\p{Lu}", "u").test(w) ? w : w.toLowerCase());
      }
      return out;
    }
    if (style === "excited") out = out.replace(/(?<![.…])\.(?=\s*$)/u, "!");
    out = upperFirst(out);
    if (countWords(out) > 3 && /[\p{L}\p{N}]$/u.test(out)) out += style === "excited" ? "!" : ".";
    return out;
  }
  function wordsPattern(phrase) {
    return phrase.trim().split(/\s+/).map(escapeRe).join("[\\s-]+");
  }
  var sameForm = (s) => String(s).toLowerCase().replace(/[\s-]+/g, " ").trim();
  var TERM = new RegExp(".\\p{Lu}|\\d", "u");
  function applyDictionary(text, dictionary) {
    const words = /* @__PURE__ */ new Map();
    for (const { word: raw, from = [], source } of dictionary) {
      const word = String(raw || "").trim();
      if (!word) continue;
      const forms = source === "learned" && !TERM.test(word) ? from : [word, ...from];
      for (const form of forms.map(sameForm)) if (form && !words.has(form)) words.set(form, word);
    }
    if (!words.size) return { text, fixes: 0 };
    let fixes = 0;
    const longestFirst = [...words.keys()].sort((a, b) => b.length - a.length).map(wordsPattern).join("|");
    const out = text.replace(new RegExp(`${L}(?:${longestFirst})${R}`, "giu"), (hit) => {
      const word = words.get(sameForm(hit)) ?? hit;
      if (hit !== word) fixes++;
      return word;
    });
    return { text: out, fixes };
  }
  function applySnippets(text, snippets) {
    const list = snippets.filter((s) => String(s.trigger || "").trim() && s.text).sort((a, b) => b.trigger.length - a.trigger.length);
    if (!list.length) return { text, used: [] };
    const used = [];
    const whole = text.replace(/^[\s"„“]+|[\s.,!?"“”…]+$/gu, "").toLowerCase();
    const exact = list.find((s) => s.trigger.trim().toLowerCase().replace(/\s+/g, " ") === whole.replace(/\s+/g, " "));
    if (exact) return { text: exact.text, used: [exact.id] };
    const re = new RegExp(`${L}(?:${list.map((s) => `(${wordsPattern(s.trigger)})`).join("|")})${R}`, "giu");
    const out = text.replace(re, (hit, ...groups) => {
      const s = list[groups.findIndex((g, i) => i < list.length && g !== void 0)];
      if (!s) return hit;
      used.push(s.id);
      return s.text;
    });
    return { text: out, used };
  }
  function buildPrompt(dictionary, maxChars = 600) {
    const words = [];
    let size = 0;
    for (const { word } of dictionary) {
      const w = String(word || "").trim();
      if (!w || size + w.length + 2 > maxChars) continue;
      words.push(w);
      size += w.length + 2;
    }
    return words.join(", ");
  }
  function processTranscript(raw, {
    language = "",
    dictionary = [],
    snippets = [],
    style = "formal",
    prompt = "",
    removeFillers: dropFillers = true,
    layoutCommands = true,
    pressEnterCommand = false
  } = {}) {
    let text = dropNonSpeech(String(raw || "").replace(/\r\n?/g, "\n"), prompt);
    let fixes = 0;
    let pressEnter = false;
    if (text && dropFillers) {
      const r = removeFillers(text, languageCode(language));
      text = r.text;
      fixes += r.removed;
    }
    if (text && pressEnterCommand && PRESS_ENTER.test(text)) {
      text = text.replace(PRESS_ENTER, "");
      pressEnter = true;
    }
    if (text && layoutCommands) text = applyLayoutCommands(text);
    text = applyStyle(text.replace(/^[ \t]+|[ \t]+$/g, ""), style);
    const d = applyDictionary(text, dictionary);
    fixes += d.fixes;
    const s = applySnippets(d.text, snippets);
    const out = /\S/.test(s.text) ? s.text : "";
    return { text: out, words: countWords(out), fixes, snippets: s.used, pressEnter };
  }
  function similarity(a, b) {
    const x = a.toLowerCase(), y = b.toLowerCase();
    if (x === y) return 1;
    let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
    for (let i = 1; i <= x.length; i++) {
      const row = [i];
      for (let j = 1; j <= y.length; j++) {
        row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
      }
      prev = row;
    }
    return 1 - prev[y.length] / Math.max(x.length, y.length);
  }
  var CALENDAR = new RegExp("^(?:\\p{L}+(?:day|tag)|mittwoch|januar|january|februar|february|märz|march|april|mai|may|juni|june|juli|july|august|september|oktober|october|november|dezember|december)$", "iu");
  function learnCorrections(before, after) {
    const tok = (s) => String(s).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [];
    const a = tok(before), b = tok(after);
    if (!a.length || !b.length || a.length * b.length > 1e6) return [];
    const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i2 = a.length - 1; i2 >= 0; i2--) {
      for (let j2 = b.length - 1; j2 >= 0; j2--) {
        lcs[i2][j2] = a[i2] === b[j2] ? lcs[i2 + 1][j2 + 1] + 1 : Math.max(lcs[i2 + 1][j2], lcs[i2][j2 + 1]);
      }
    }
    const found = [];
    let i = 0, j = 0, from = [], to = [];
    const flush = () => {
      const f = from.join(" "), t = to.join(" ");
      from = [];
      to = [];
      if (!f || t.length < 3 || f.split(" ").length > 3 || t.split(" ").length > 3) return;
      if (!/[\p{Lu}\p{N}]/u.test(t) || CALENDAR.test(t)) return;
      const x = lettersOf(f), y = lettersOf(t);
      if (x === y) {
        if (f.slice(1) !== t.slice(1)) found.push({ word: t, from: sameForm(f) === sameForm(t) ? [] : [f] });
        return;
      }
      if (x.replace(/\d/g, "") === y.replace(/\d/g, "")) return;
      if (x.startsWith(y) || y.startsWith(x)) return;
      if (similarity(x, y) >= (TERM.test(t) ? 0.5 : 0.6)) found.push({ word: t, from: [] });
    };
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        flush();
        i++;
        j++;
      } else if (j >= b.length || i < a.length && lcs[i + 1][j] >= lcs[i][j + 1]) from.push(a[i++]);
      else to.push(b[j++]);
    }
    flush();
    return found;
  }

  // app/voice/api.mjs
  var ApiError = class extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  };
  var VoiceApi = class {
    constructor({ baseUrl, getKey, fetchImpl = globalThis.fetch, userAgent = "JAR-Auris", timeoutMs = 24e4, retryDelayMs = 400, now = Date.now }) {
      this.baseUrl = parseCoordinatorUrl(baseUrl);
      this.getKey = getKey;
      this.fetch = fetchImpl;
      this.userAgent = userAgent;
      this.timeoutMs = timeoutMs;
      this.retryDelayMs = retryDelayMs;
      this.now = now;
      this._lastWarmAt = -Infinity;
    }
    async _post(body, { key, headers = {}, signal, timeoutMs = this.timeoutMs }) {
      const timeout = AbortSignal.timeout(timeoutMs);
      try {
        return await this.fetch(`${this.baseUrl}/v1/audio/transcriptions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "User-Agent": this.userAgent, ...headers },
          body,
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        if (timeout.aborted) throw new ApiError("timeout", "Transcription took too long.");
        throw new ApiError("offline", "Can’t reach the J.A.R. transcription service.");
      }
    }
    async _fail(res) {
      const { error } = await res.json().catch(() => ({}));
      const detail = typeof error === "string" ? error.slice(0, 200) : "";
      if (res.status === 401 || res.status === 403) return new ApiError("bad-key", "Your API key was rejected. Sign in again in Settings.");
      if (res.status === 402) return new ApiError("quota", detail || "Your 30-minute JAR Auris transcription limit has been reached.");
      if (res.status === 413) return new ApiError("too-large", "This recording is too long to send.");
      if (res.status === 503) return new ApiError("unavailable", detail || "Transcription is switched off right now.");
      if (res.status >= 500) return new ApiError("server", "The transcription service had a problem.");
      return new ApiError("server", detail || `The transcription service returned an error (${res.status}).`);
    }
    /** @returns {{text, language, durationMs, backend, latencyMs}} */
    async transcribe({ wav, language = "", prompt = "", signal = null }) {
      const key = await this.getKey();
      if (!key) throw new ApiError("no-key", "Sign in to start dictating.");
      const form = () => {
        const fd = new FormData();
        fd.append("file", new Blob([wav], { type: "audio/wav" }), "dictation.wav");
        fd.append("response_format", "verbose_json");
        fd.append("temperature", "0");
        if (language) fd.append("language", language);
        if (prompt) fd.append("prompt", prompt);
        return fd;
      };
      const t0 = Date.now();
      let res;
      try {
        res = await this._post(form(), { key, signal });
      } catch (err) {
        if (err.code !== "offline") throw err;
        await new Promise((r) => setTimeout(r, this.retryDelayMs));
        res = await this._post(form(), { key, signal });
      }
      if (!res.ok) throw await this._fail(res);
      const data = await res.json().catch(() => null);
      if (typeof data?.text !== "string") throw new ApiError("server", "The transcription service sent an unreadable reply.");
      this._lastWarmAt = this.now();
      const numHeader = (name) => {
        const v = res.headers.get(name);
        if (v == null || v === "") return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };
      return {
        text: data.text,
        language: languageCode(data.language),
        durationMs: Math.round(Number(data.duration || 0) * 1e3),
        backend: res.headers.get("x-jar-backend") || data.backend || "",
        latencyMs: Date.now() - t0,
        quotaLimitSeconds: numHeader("x-jar-quota-limit-seconds"),
        quotaUsedSeconds: numHeader("x-jar-quota-used-seconds"),
        quotaRemainingSeconds: numHeader("x-jar-quota-remaining-seconds")
      };
    }
    /** Best-effort hint when dictation begins so the server/GPU wakes before speech ends. */
    async warm({ minIntervalMs = 15e3 } = {}) {
      const t = this.now();
      if (t - this._lastWarmAt < minIntervalMs) return false;
      let key;
      try {
        key = await this.getKey();
      } catch {
        return false;
      }
      if (!key) return false;
      this._lastWarmAt = t;
      try {
        const res = await this.fetch(`${this.baseUrl}/v1/audio/warmup`, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "User-Agent": this.userAgent },
          redirect: "error",
          signal: AbortSignal.timeout(5e3)
        });
        return res.ok;
      } catch {
        return false;
      }
    }
    /** Checks a key without sending audio: the server authenticates before it looks at the upload. */
    async checkKey(key) {
      const res = await this._post("{}", { key, headers: { "Content-Type": "application/json" }, timeoutMs: 15e3 });
      if (res.status === 400) return true;
      throw await this._fail(res);
    }
    /** Reachability only. The server doesn't tell without a key whether transcription is switched on. */
    async status() {
      const t0 = Date.now();
      try {
        const res = await this.fetch(`${this.baseUrl}/health`, { redirect: "error", signal: AbortSignal.timeout(8e3) });
        return { online: res.ok, pingMs: Date.now() - t0 };
      } catch {
        return { online: false, pingMs: null };
      }
    }
  };

  // shared/supabase-auth.mjs
  var DEFAULT_SUPABASE_URL = "https://kocfxyrqajrleihfbevq.supabase.co";
  var DEFAULT_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_cJxJTjEmeBrrjnh9lu7ABA_Ps0wzLYz";
  var JAR_MEDICAL_PORTAL_URL = "https://jar-medical.tech/corporate/";
  function portalUrl(section = "") {
    const clean = String(section || "").replace(/^#/, "");
    if (!["", "signin", "register", "forgot"].includes(clean)) throw new Error("Unsupported portal section.");
    return clean ? `${JAR_MEDICAL_PORTAL_URL}#${clean}` : JAR_MEDICAL_PORTAL_URL;
  }
  function parseSupabaseUrl(value) {
    const url = new URL(value);
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || url.protocol !== "https:" && !(local && url.protocol === "http:")) {
      throw new Error("Supabase Auth requires an HTTPS URL (or loopback HTTP for local development).");
    }
    return url.href.replace(/\/+$/, "");
  }
  function mapSupabaseAuthError(status, payload) {
    const code = String(payload?.error_code || payload?.code || "").toLowerCase();
    const msg = String(payload?.msg || payload?.error_description || payload?.message || "");
    if (code === "invalid_credentials" || /invalid login credentials/i.test(msg)) {
      return "Invalid jar-medical.tech email or password.";
    }
    if (code === "email_not_confirmed" || /email not confirmed/i.test(msg)) {
      return "Please confirm your jar-medical.tech email address first.";
    }
    if (code === "user_banned" || /banned/i.test(msg)) {
      return "This jar-medical.tech account is disabled.";
    }
    if (code.startsWith("over_") || status === 429) {
      return "Too many sign-in attempts. Try again shortly.";
    }
    if (status >= 500) {
      return "jar-medical.tech account service is temporarily unavailable.";
    }
    return "jar-medical.tech sign-in failed. Check your email and password.";
  }
  async function signInWithSupabasePassword({
    email,
    password,
    supabaseUrl = DEFAULT_SUPABASE_URL,
    publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    fetchImpl = globalThis.fetch,
    signal = null
  }) {
    const cleanEmail = String(email || "").trim();
    const rawPassword = String(password || "");
    if (!cleanEmail || !cleanEmail.includes("@") || !rawPassword) {
      throw new Error("Enter your jar-medical.tech email and password.");
    }
    const baseUrl = parseSupabaseUrl(supabaseUrl);
    const key = String(publishableKey || "").trim();
    if (!key) {
      throw new Error("Supabase publishable key is not configured.");
    }
    const timeout = AbortSignal.timeout(12e3);
    const reqSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res;
    try {
      res = await fetchImpl(`${baseUrl}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: {
          apikey: key,
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "JAR-Auris"
        },
        body: JSON.stringify({ email: cleanEmail, password: rawPassword }),
        redirect: "error",
        signal: reqSignal
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new Error("Could not reach jar-medical.tech account service.");
    }
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(mapSupabaseAuthError(res.status, payload));
    }
    if (typeof payload?.access_token !== "string" || !payload.access_token) {
      throw new Error("Invalid sign-in response from jar-medical.tech.");
    }
    return {
      accessToken: payload.access_token,
      email: String(payload.user?.email || cleanEmail).trim().toLowerCase(),
      userId: typeof payload.user?.id === "string" ? payload.user.id : null
    };
  }
  async function signOutSupabaseSession({
    accessToken,
    supabaseUrl = DEFAULT_SUPABASE_URL,
    publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    fetchImpl = globalThis.fetch
  }) {
    if (!accessToken) return;
    try {
      const baseUrl = parseSupabaseUrl(supabaseUrl);
      const key = String(publishableKey || "").trim();
      if (!key) return;
      await fetchImpl(`${baseUrl}/auth/v1/logout?scope=local`, {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
          "User-Agent": "JAR-Auris"
        },
        redirect: "error",
        signal: AbortSignal.timeout(4e3)
      });
    } catch {
    }
  }
  async function callAccountRpc(name, body, { accessToken, supabaseUrl, publishableKey, fetchImpl }) {
    let res;
    try {
      res = await fetchImpl(`${parseSupabaseUrl(supabaseUrl)}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers: {
          apikey: publishableKey,
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "JAR-Auris"
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(12e3)
      });
    } catch {
      throw new Error("Could not reach jar-medical.tech account service.");
    }
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      if (/limit-reached/.test(String(payload?.message || ""))) {
        throw new Error("Your account already has five active API keys. Remove one on jar-medical.tech, then sign in again.");
      }
      throw new Error("jar-medical.tech could not create an API key for this app.");
    }
    return payload;
  }
  async function createAccountApiKey({
    email,
    password,
    name,
    replaceKeyId = null,
    onAuthenticated,
    authenticate,
    supabaseUrl = DEFAULT_SUPABASE_URL,
    publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    fetchImpl = globalThis.fetch
  }) {
    const opts = { supabaseUrl, publishableKey, fetchImpl };
    const session = authenticate ? await authenticate() : await signInWithSupabasePassword({ email, password, ...opts });
    const auth = { ...opts, accessToken: session.accessToken };
    try {
      if (replaceKeyId) await callAccountRpc("revoke_api_key", { p_key_id: replaceKeyId }, auth).catch(() => {
      });
      const created = await callAccountRpc("create_api_key", { p_name: String(name || "").slice(0, 60) }, auth);
      if (!/^jar_sk_[0-9a-f]{40,128}$/.test(created?.key || "")) throw new Error("jar-medical.tech returned an invalid API key.");
      await onAuthenticated?.(session);
      return { email: session.email, key: created.key, keyId: created.id || null, prefix: created.key.slice(0, 14) };
    } finally {
      await signOutSupabaseSession(auth);
    }
  }

  // app/voice/calls.mjs
  var SAVE = { dictionary: "saveWord", snippets: "saveSnippet", notes: "saveNote" };
  function createCalls({ store, api, controller, secret, access, browserSignIn, deviceName, copyText, saveFile, changed, historyChanged, fetchImpl }) {
    return {
      history: (query) => store.queryHistory(query),
      status: () => api.status(),
      async signIn({ email, password, provider }) {
        access?.clear();
        const generation = access?.generation;
        const current = () => access?.generation === generation;
        const r = await createAccountApiKey({
          authenticate: provider && browserSignIn ? () => browserSignIn(provider) : void 0,
          email,
          password,
          name: deviceName,
          replaceKeyId: store.data.account?.keyId || null,
          fetchImpl,
          onAuthenticated: (session) => access && current() ? access.exchange(session.accessToken, session.email) : void 0
        });
        if (!current()) return;
        await secret.set(r.key);
        if (!current()) return;
        store.setAccount({ email: r.email, keyId: r.keyId, prefix: r.prefix, source: "sign-in", ...provider && browserSignIn ? { provider } : {} });
        changed();
      },
      async useKey({ key }) {
        const clean = String(key || "").trim();
        if (!/^\S{16,200}$/.test(clean)) throw new Error("That doesn’t look like an API key.");
        await api.checkKey(clean);
        access?.clear();
        await secret.set(clean);
        store.setAccount({ email: null, keyId: null, prefix: clean.slice(0, 10), source: "key" });
        changed();
      },
      async signOut() {
        access?.clear();
        await secret.set("");
        store.setAccount(store.data.account?.keyId ? { keyId: store.data.account.keyId } : null);
        changed();
      },
      /** Which account is in use, without the key itself. */
      account() {
        const { account } = store.data;
        return secret.get() ? { email: account?.email || null, prefix: account?.prefix || "", source: account?.source || "key", ...account?.provider ? { provider: account.provider } : {} } : null;
      },
      save({ kind, entry }) {
        if (!Object.hasOwn(SAVE, kind)) throw new Error("Unknown list");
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
        if (!entry) throw new Error("That entry no longer exists.");
        let learned = [];
        if (action === "copy") await copyText(entry.text);
        else if (action === "copy-raw") await copyText(entry.raw || entry.text);
        else if (action === "delete") store.deleteEntry(id);
        else if (action === "retry") controller.retry(id);
        else if (action === "edit") {
          const next = String(text || "").slice(0, 1e5);
          if (store.settings.autoLearn) {
            learned = learnCorrections(entry.text, next).map((c) => store.saveWord({ ...c, source: "learned" }).word);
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
        const cell = (v) => `"${String(v ?? "").replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"`;
        const rows = store.history.filter((e) => e.status === "ok").map((e) => [new Date(e.at).toISOString(), e.app?.name, e.language, e.words, e.text].map(cell).join(","));
        return saveFile("dictation-history.csv", `\uFEFFtime,app,language,words,text\r
${rows.join("\r\n")}\r
`);
      }
    };
  }

  // mobile/core/node/crypto.mjs
  var crypto_default = { randomUUID: () => host_default.uuid() };

  // mobile/core/node/events.mjs
  var EventEmitter = class {
    handlers = {};
    on(name, fn) {
      (this.handlers[name] ??= []).push(fn);
    }
    emit(name, value) {
      for (const fn of this.handlers[name] || []) fn(value);
    }
  };

  // app/voice/apps.mjs
  var RULES = [
    ["personal", /whatsapp|telegram|signal|discord|messenger|mobilesms|com\.apple\.messages|\bmessaging\b|facebook\.orca|instagram|snapchat|viber|threema|wire\b/i],
    ["work", /slack|teams|zoom|webex|mattermost|\belement\b|rocket\.?chat|nextcloud.?talk|apps\.dynamite|linkedin/i],
    ["email", /com\.apple\.mail|gmail|android\.gm\b|outlook|thunderbird|spark|superhuman|mailspring|airmail|evolution|geary|\be?-?mail\b/i],
    ["documents", /winword|microsoft\.word|word\b|docs\.editors|pages|notion|obsidian|onenote|android\.keep|libreoffice|soffice|notes\b|textedit|notepad|gedit|bear\b|craft\b|typora|scratchpad/i]
  ];
  function categorizeApp(app) {
    const probe = `${app?.id || ""} ${app?.name || ""}`;
    for (const [category, re] of RULES) if (re.test(probe)) return category;
    return "other";
  }

  // app/voice/controller.mjs
  var TAP_MS = 280;
  var DOUBLE_TAP_MS = 420;
  var MAX_RECORDING_MS = 10 * 60 * 1e3;
  var WARN_BEFORE_MS = 60 * 1e3;
  var UNDO_MS = 6e3;
  var WARM_DELAY_MS = 180;
  var SILENCE = 25e-4;
  var DictationController = class extends EventEmitter {
    constructor({ store, api, recorder, insert, getApp, now = Date.now, maxRecordingMs = MAX_RECORDING_MS }) {
      super();
      Object.assign(this, { store, api, recorder, insert, getApp, now, maxRecordingMs });
      this.rec = null;
      this.processing = 0;
      this.queue = Promise.resolve();
      this.lastTapAt = -Infinity;
      this.endedByPtt = false;
      this.cancelled = null;
      this.last = null;
      this.unsaved = null;
      this.requests = /* @__PURE__ */ new Set();
    }
    getState() {
      return {
        phase: this.rec ? "recording" : this.processing ? "processing" : "idle",
        mode: this.rec?.mode || null,
        startedAt: this.rec?.startedAt || null,
        processing: this.processing
      };
    }
    _changed() {
      this.emit("state", this.getState());
    }
    _notice(notice) {
      this.emit("notice", { ttl: 4e3, ...notice });
    }
    // ---- Shortcut events ---------------------------------------------------------
    handle({ ev, id }) {
      if (ev === "other") {
        if (this.rec?.mode === "hold" && this.now() - this.rec.startedAt < 700) this._discard();
        return;
      }
      if (ev === "down" && id === "ptt") return this._pttDown();
      if (ev === "up" && id === "ptt") return this._pttUp();
      if (ev === "down" && id === "hands") return this.endedByPtt ? void 0 : this.toggleHands();
      if (ev === "down" && id === "cancel") return this.cancel();
    }
    _pttDown() {
      this.endedByPtt = this.rec?.mode === "hands";
      if (this.rec) return this.endedByPtt ? this.finish() : void 0;
      const doubleTap = this.now() - this.lastTapAt < DOUBLE_TAP_MS;
      this.lastTapAt = -Infinity;
      clearTimeout(this.tapTimer);
      return this.begin(doubleTap ? "hands" : "hold");
    }
    _pttUp() {
      this.endedByPtt = false;
      if (this.rec?.mode !== "hold") return;
      if (this.now() - this.rec.startedAt >= TAP_MS) return this.finish();
      this._discard();
      this.lastTapAt = this.now();
      this.tapTimer = setTimeout(() => this._notice({ kind: "hint", text: "hold-hint" }), DOUBLE_TAP_MS);
    }
    /** Hands-free shortcut and dictation bar click: start, lock a held recording, or finish. */
    toggleHands() {
      if (!this.rec) return this.begin("hands");
      if (this.rec.mode === "hold") {
        this.rec.mode = "hands";
        return this._changed();
      }
      return this.finish();
    }
    // ---- Recording -----------------------------------------------------------------
    begin(mode) {
      if (this.rec) return;
      clearTimeout(this.tapTimer);
      this._dropCancelled();
      const rec = { id: crypto_default.randomUUID(), mode, startedAt: this.now(), timers: [] };
      this.rec = rec;
      rec.app = Promise.resolve().then(() => this.getApp()).catch(() => ({ id: "", name: "" }));
      rec.ready = Promise.resolve().then(() => this.recorder.start(rec.id));
      rec.ready.catch((err) => {
        if (this.rec !== rec) return;
        this._end();
        this._microphoneFailed(err);
      });
      rec.timers.push(
        setTimeout(() => this._notice({ kind: "hint", text: "One minute left in this recording." }), Math.max(0, this.maxRecordingMs - WARN_BEFORE_MS)),
        setTimeout(() => {
          if (this.rec === rec) this.finish();
        }, this.maxRecordingMs)
      );
      if (this.api?.warm) {
        if (mode === "hands") Promise.resolve().then(() => this.api.warm()).catch(() => {
        });
        else rec.timers.push(setTimeout(() => {
          if (this.rec === rec) Promise.resolve(this.api.warm()).catch(() => {
          });
        }, WARM_DELAY_MS));
      }
      this._changed();
    }
    _microphoneFailed(err) {
      this._notice({ kind: "error", text: err.message || "The microphone could not be started.", action: "microphone", sound: "error", ttl: 8e3 });
    }
    _end() {
      const rec = this.rec;
      this.rec = null;
      for (const t of rec?.timers || []) clearTimeout(t);
      this._changed();
      return rec;
    }
    _stop(rec) {
      return rec.ready.then(() => this.recorder.stop(rec.id));
    }
    _discard() {
      const rec = this._end();
      if (rec) rec.ready.then(() => this.recorder.discard(rec.id)).catch(() => {
      });
    }
    finish() {
      if (!this.rec) return this.queue;
      const rec = this._end();
      rec.stopped = this._stop(rec);
      return this._submit(rec);
    }
    cancel() {
      if (!this.rec) return;
      const rec = this._end();
      rec.stopped = this._stop(rec);
      rec.stopped.catch(() => {
      });
      this.cancelled = { rec, timer: setTimeout(() => this._dropCancelled(), UNDO_MS) };
      this._notice({ kind: "cancelled", text: "Dictation cancelled", action: "undo", ttl: UNDO_MS, sound: "cancel" });
    }
    _dropCancelled() {
      if (!this.cancelled) return;
      const { rec, timer } = this.cancelled;
      clearTimeout(timer);
      this.cancelled = null;
      rec.stopped.then(() => this.recorder.forget?.(rec.id)).catch(() => {
      });
    }
    undoCancel() {
      if (!this.cancelled) return this.queue;
      const { rec, timer } = this.cancelled;
      clearTimeout(timer);
      this.cancelled = null;
      return this._submit(rec);
    }
    // ---- Transcription ----------------------------------------------------------------
    _submit(rec) {
      this.processing++;
      this._changed();
      const work = this._process(rec);
      this.queue = this.queue.then(async () => {
        try {
          const result = await work;
          if (result?.text || result?.pressEnter) await this._deliver(result);
        } catch (err) {
          this._notice({ kind: "error", text: err.message || "Dictation failed.", sound: "error" });
        } finally {
          this.processing--;
          this._changed();
        }
      });
      return this.queue;
    }
    async _process(rec) {
      let audio;
      try {
        audio = await rec.stopped;
      } catch (err) {
        this._microphoneFailed(err);
        return null;
      }
      if (audio.durationMs < 250 || audio.peak < SILENCE) {
        this.recorder.forget?.(rec.id);
        this._notice({ kind: "error", text: "No speech detected. Check your microphone.", action: "microphone", sound: "error" });
        return null;
      }
      const app = await rec.app;
      const entry = { id: rec.id, at: rec.startedAt, ms: audio.durationMs, app, category: categorizeApp(app) };
      return this._transcribe(entry, audio.wav);
    }
    /** Stops waiting for transcriptions. The recordings stay in History, so they can be sent again. */
    giveUp() {
      for (const request of this.requests) request.abort();
    }
    async _transcribe(entry, wav) {
      const { settings, data } = this.store;
      const prompt = buildPrompt(data.dictionary);
      const allowed = settings.languages;
      const request = new AbortController();
      const { signal } = request;
      this.requests.add(request);
      let r;
      try {
        r = await this.api.transcribe({ wav, prompt, language: allowed.length === 1 ? allowed[0] : "", signal });
        if (allowed.length > 1 && r.language && !allowed.includes(r.language)) {
          r = await this.api.transcribe({ wav, prompt, language: allowed[0], signal });
        }
      } catch (failure) {
        const err = signal.aborted ? new Error("Stopped before the text was ready.") : failure;
        if (settings.retention === "never") {
          if (this.unsaved && this.unsaved.entry.id !== entry.id) this.recorder.forget?.(this.unsaved.entry.id);
          this.unsaved = { entry, wav };
        } else this.store.keepAudio(entry.id, wav);
        this.store.record({ ...entry, status: "failed", text: "", error: err.message });
        this.emit("history");
        const account = err.code === "no-key" || err.code === "bad-key";
        const action = account ? "account" : err.code === "quota" ? null : "retry";
        this._notice({ kind: "error", text: err.message, action, id: entry.id, sound: "error", ttl: 1e4 });
        return null;
      } finally {
        this.requests.delete(request);
      }
      this.store.dropAudio(entry.id);
      this.recorder.forget?.(entry.id);
      if (this.unsaved?.entry.id === entry.id) this.unsaved = null;
      this.store.countRequest({ backend: r.backend, audioMs: r.durationMs || entry.ms, latencyMs: r.latencyMs });
      const styleKey = entry.category === "documents" ? "other" : entry.category;
      const out = processTranscript(r.text, {
        language: r.language || allowed[0] || "",
        dictionary: data.dictionary,
        snippets: data.snippets,
        style: this.store.styleFor(styleKey),
        prompt,
        removeFillers: settings.removeFillers,
        layoutCommands: settings.layoutCommands,
        pressEnterCommand: settings.pressEnterCommand
      });
      if (!out.text) {
        if (this.store.find(entry.id)) this.store.deleteEntry(entry.id);
        this.emit("history");
        if (!out.pressEnter) this._notice({ kind: "error", text: "No speech detected.", sound: "error" });
        return out.pressEnter ? { text: "", pressEnter: true, app: entry.app } : null;
      }
      this.store.record({
        ...entry,
        status: "ok",
        text: out.text,
        raw: r.text.trim(),
        words: out.words,
        language: r.language,
        backend: r.backend,
        latencyMs: r.latencyMs
      });
      this.store.countDictation({ at: entry.at, words: out.words, ms: entry.ms, fixes: out.fixes, app: entry.app, category: entry.category });
      this.last = { id: entry.id, text: settings.retention === "never" ? out.text : "" };
      this.emit("history");
      return { text: out.text, pressEnter: out.pressEnter, app: entry.app };
    }
    async _deliver({ text, pressEnter, app }) {
      const space = text && this.store.settings.trailingSpace && !pressEnter && !/\s$/.test(text) && !isUnspaced(text);
      const spaced = space ? `${text} ` : text;
      const { pasted, reason } = await this.insert({ text: spaced, pressEnter, app });
      if (!pasted) this._notice({ kind: "copied", text: reason || "Copied to your clipboard.", ttl: 6e3 });
    }
    pasteLast() {
      const done2 = this.store.history.filter((e) => e.status === "ok");
      const text = this.last?.text || (done2.find((e) => e.id === this.last?.id) || done2[0])?.text;
      if (!text) return this._notice({ kind: "hint", text: "Nothing dictated yet." });
      this.queue = this.queue.then(async () => this._deliver({ text, app: await this.getApp().catch(() => null) })).catch((err) => this._notice({ kind: "error", text: err.message }));
      return this.queue;
    }
    /** Sends a failed recording again. `insert` pastes the result at the cursor, otherwise it only updates History. */
    retry(id, { insert = false } = {}) {
      const memory = this.unsaved?.entry.id === id ? this.unsaved : null;
      const entry = memory?.entry || this.store.find(id);
      const wav = memory?.wav || entry && this.store.readAudio(id);
      if (!entry || !wav) {
        this._notice({ kind: "error", text: "That recording is no longer available." });
        return this.queue;
      }
      this.processing++;
      this._changed();
      const { status, error, text, ...base } = entry;
      const work = this._transcribe(base, wav);
      this.queue = this.queue.then(async () => {
        try {
          const result = await work;
          if (result?.text && insert) await this._deliver({ ...result, app: await this.getApp().catch(() => null) });
        } catch (err) {
          this._notice({ kind: "error", text: err.message });
        } finally {
          this.processing--;
          this._changed();
        }
      });
      return this.queue;
    }
  };

  // mobile/core/node/path.mjs
  var path_default = { resolve: (path) => path, join: (...parts) => parts.join("/") };

  // app/voice/store.mjs
  var DAY = 24 * 60 * 60 * 1e3;
  var MAX_HISTORY = 5e3;
  var RETENTION = ["forever", "24h", "never"];
  var DEFAULT_SETTINGS = Object.freeze({
    onboarded: false,
    shortcuts: {},
    // overrides only, defaults depend on the platform
    showBubble: true,
    // Android
    bubbleSize: 0.85,
    // Android, 1 = 56 dp
    haptics: true,
    // phones
    microphone: null,
    // { id, label } or null for the system default
    languages: [],
    // empty = detect automatically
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
    retention: "forever",
    styles: { personal: "formal", work: "formal", email: "formal", other: "formal" }
  });
  var localDay = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  function readJson(file, fallback) {
    try {
      return JSON.parse(fs_default.readFileSync(file, "utf8"));
    } catch (err) {
      if (err.code !== "ENOENT") try {
        fs_default.renameSync(file, `${file}.unreadable-${Date.now()}`);
      } catch {
      }
      return fallback;
    }
  }
  var VoiceStore = class {
    constructor(dir, { now = Date.now } = {}) {
      this.dir = path_default.resolve(dir);
      this.audioDir = path_default.join(this.dir, "retry");
      this.now = now;
      fs_default.mkdirSync(this.audioDir, { recursive: true, mode: 448 });
      this.load();
    }
    load() {
      const saved = readJson(this._file("voice"), {});
      this.data = {
        settings: { ...DEFAULT_SETTINGS, ...saved.settings, styles: { ...DEFAULT_SETTINGS.styles, ...saved.settings?.styles } },
        dictionary: Array.isArray(saved.dictionary) ? saved.dictionary : [],
        snippets: Array.isArray(saved.snippets) ? saved.snippets : [],
        notes: Array.isArray(saved.notes) ? saved.notes : [],
        account: saved.account || null,
        // { email, keyId, prefix, source } without the key itself
        pasteToken: typeof saved.pasteToken === "string" ? saved.pasteToken : null
        // Wayland: null = not allowed yet
      };
      this._loadHistory();
      this.prune();
    }
    _loadHistory() {
      this.history = readJson(this._file("history"), []);
      if (!Array.isArray(this.history)) this.history = [];
      this.stats = { words: 0, ms: 0, fixes: 0, requests: 0, audioMs: 0, latencyMs: 0, backends: {}, days: {}, ...readJson(this._file("stats"), {}) };
    }
    _file(name) {
      return path_default.join(this.dir, `${name}.json`);
    }
    _write(name, value) {
      const file = this._file(name);
      fs_default.writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 384 });
      fs_default.renameSync(`${file}.tmp`, file);
    }
    _save() {
      this._write("voice", this.data);
    }
    get settings() {
      return this.data.settings;
    }
    updateSettings(patch) {
      const s = this.data.settings;
      for (const [key, value] of Object.entries(patch || {})) {
        if (!(key in DEFAULT_SETTINGS)) continue;
        if (key === "retention") {
          if (RETENTION.includes(value)) s.retention = value;
        } else if (key === "languages") {
          if (Array.isArray(value)) s.languages = [...new Set(value.filter((v) => /^[a-z]{2,3}$/.test(v)))].slice(0, 12);
        } else if (key === "microphone") {
          s.microphone = value?.id ? { id: String(value.id).slice(0, 200), label: String(value.label || "").slice(0, 200) } : null;
        } else if (key === "styles") {
          for (const [cat, style] of Object.entries(value || {})) {
            if (cat in DEFAULT_SETTINGS.styles && STYLE_IDS.includes(style)) s.styles[cat] = style;
          }
        } else if (key === "shortcuts") {
          if (value && typeof value === "object") s.shortcuts = { ...value };
        } else if (typeof value === typeof DEFAULT_SETTINGS[key]) s[key] = value;
      }
      this._save();
      if ("retention" in (patch || {})) this.prune();
      return s;
    }
    setAccount(account) {
      this.data.account = account;
      this._save();
    }
    setPasteToken(token) {
      this.data.pasteToken = /^\S{0,500}$/.test(token ?? " ") ? token : null;
      this._save();
    }
    styleFor(category) {
      return this.settings.styles[category] || this.settings.styles.other;
    }
    // ---- Dictionary, snippets, notes -----------------------------------------
    saveWord({ id, word, from = [], source = "manual" }) {
      const clean = String(word || "").trim().replace(/\s+/g, " ").slice(0, 80);
      if (!clean) throw new Error("Enter a word.");
      const misspellings = [...new Set((Array.isArray(from) ? from : String(from).split(",")).map((f) => String(f).trim()).filter(Boolean))].filter((f) => f !== clean).slice(0, 10);
      const list = this.data.dictionary;
      const same = list.find((e) => e.id !== id && e.word.toLowerCase() === clean.toLowerCase());
      if (same && source === "manual") throw new Error(`“${same.word}” is already in your dictionary.`);
      if (same) {
        same.from = [.../* @__PURE__ */ new Set([...same.from, ...misspellings])].slice(0, 10);
        this._save();
        return same;
      }
      const existing = list.find((e) => e.id === id);
      if (existing) Object.assign(existing, { word: clean, from: misspellings });
      else list.unshift({ id: crypto_default.randomUUID(), word: clean, from: misspellings, source, at: this.now() });
      this._save();
      return existing || list[0];
    }
    saveSnippet({ id, trigger, text }) {
      const t = String(trigger || "").trim().replace(/\s+/g, " ").slice(0, 80);
      const body = String(text || "").replace(/\r\n?/g, "\n").slice(0, 1e4);
      if (!t) throw new Error("Enter the phrase you want to say.");
      if (!body.trim()) throw new Error("Enter the text to insert.");
      const list = this.data.snippets;
      if (list.some((s) => s.id !== id && s.trigger.toLowerCase() === t.toLowerCase())) {
        throw new Error(`You already have a snippet for “${t}”.`);
      }
      const existing = list.find((s) => s.id === id);
      if (existing) Object.assign(existing, { trigger: t, text: body });
      else list.unshift({ id: crypto_default.randomUUID(), trigger: t, text: body, at: this.now() });
      this._save();
      return existing || list[0];
    }
    saveNote({ id, text }) {
      const body = String(text ?? "").slice(0, 2e5);
      const list = this.data.notes;
      let note = list.find((n) => n.id === id);
      if (note) Object.assign(note, { text: body, at: this.now() });
      else {
        note = { id: crypto_default.randomUUID(), text: body, at: this.now() };
        list.unshift(note);
      }
      this._save();
      return note;
    }
    remove(kind, id) {
      if (!["dictionary", "snippets", "notes"].includes(kind)) return;
      this.data[kind] = this.data[kind].filter((e) => e.id !== id);
      this._save();
    }
    // ---- History ---------------------------------------------------------------
    /** Adds or updates one dictation. */
    record(entry) {
      if (this.settings.retention === "never") return entry;
      const at = this.history.findIndex((e) => e.id === entry.id);
      if (at >= 0) this.history[at] = entry;
      else this.history.unshift(entry);
      if (this.history.length > MAX_HISTORY) for (const old of this.history.splice(MAX_HISTORY)) this.dropAudio(old.id);
      this._write("history", this.history);
      return entry;
    }
    find(id) {
      return this.history.find((e) => e.id === id) || null;
    }
    queryHistory({ q = "", offset = 0, limit = 100 } = {}) {
      const needle = String(q).trim().toLowerCase();
      const hits = needle ? this.history.filter((e) => `${e.text || ""} ${e.app?.name || ""}`.toLowerCase().includes(needle)) : this.history;
      return { total: hits.length, items: hits.slice(offset, offset + Math.min(500, limit)) };
    }
    deleteEntry(id) {
      this.history = this.history.filter((e) => e.id !== id);
      this.dropAudio(id);
      this._write("history", this.history);
    }
    clearHistory() {
      for (const e of this.history) this.dropAudio(e.id);
      this.history = [];
      this._write("history", this.history);
    }
    /** Applies the retention setting. */
    prune() {
      const { retention } = this.settings;
      const cutoff = retention === "never" ? Infinity : retention === "24h" ? this.now() - DAY : -Infinity;
      const keep = this.history.filter((e) => e.at >= cutoff);
      if (keep.length !== this.history.length) {
        this.history = keep;
        this._write("history", keep);
      }
      const wanted = new Set(keep.filter((e) => e.status === "failed").map((e) => `${e.id}.wav`));
      for (const f of fs_default.readdirSync(this.audioDir)) if (!wanted.has(f)) fs_default.rmSync(path_default.join(this.audioDir, f), { force: true });
    }
    _audioFile(id) {
      if (!/^[\w-]{1,64}$/.test(id)) throw new Error("Invalid recording id");
      return path_default.join(this.audioDir, `${id}.wav`);
    }
    keepAudio(id, wav) {
      fs_default.writeFileSync(this._audioFile(id), wav, { mode: 384 });
    }
    readAudio(id) {
      try {
        return fs_default.readFileSync(this._audioFile(id));
      } catch {
        return null;
      }
    }
    dropAudio(id) {
      try {
        fs_default.rmSync(this._audioFile(id), { force: true });
      } catch {
      }
    }
    // ---- Statistics --------------------------------------------------------------
    countDictation({ at, words, ms, fixes, app, category }) {
      const s = this.stats;
      const day = s.days[localDay(at)] ??= { words: 0, ms: 0, count: 0, fixes: 0, apps: {}, categories: {} };
      for (const target of [s, day]) {
        target.words += words;
        target.ms += ms;
        target.fixes += fixes;
      }
      day.count++;
      const name = app?.name || "Unknown app";
      day.apps[name] = (day.apps[name] || 0) + words;
      day.categories[category] = (day.categories[category] || 0) + words;
      this._write("stats", s);
    }
    countRequest({ backend, audioMs, latencyMs }) {
      const s = this.stats;
      s.requests++;
      s.audioMs += audioMs;
      s.latencyMs += latencyMs;
      s.backends[backend || "unknown"] = (s.backends[backend || "unknown"] || 0) + 1;
      this._write("stats", s);
    }
    countFixes(n) {
      this.stats.fixes += n;
      this._write("stats", this.stats);
    }
    insights() {
      const { days, ...totals } = this.stats;
      const has = (ms) => Boolean(days[localDay(ms)]?.count);
      const back = (n) => {
        const d = new Date(this.now());
        d.setHours(12, 0, 0, 0);
        d.setDate(d.getDate() - n);
        return d.getTime();
      };
      let streak = 0;
      for (let n = has(back(0)) ? 0 : 1; has(back(n)); n++) streak++;
      let longest = 0, run = 0, prev = null;
      for (const key of Object.keys(days).filter((k) => days[k].count).sort()) {
        const noon = (/* @__PURE__ */ new Date(`${key}T12:00:00`)).getTime();
        run = prev !== null && Math.round((noon - prev) / DAY) === 1 ? run + 1 : 1;
        longest = Math.max(longest, run);
        prev = noon;
      }
      const categories = {}, apps = {};
      for (const d of Object.values(days)) {
        for (const [k, v] of Object.entries(d.categories || {})) categories[k] = (categories[k] || 0) + v;
        for (const [k, v] of Object.entries(d.apps || {})) apps[k] = (apps[k] || 0) + v;
      }
      const wpm = totals.ms > 5e3 ? Math.round(totals.words / (totals.ms / 6e4)) : 0;
      return { ...totals, wpm, streak, longestStreak: Math.max(longest, streak), days, categories, apps };
    }
  };

  // mobile/core/stores.mjs
  var DAY2 = 24 * 60 * 60 * 1e3;
  var NOTES = ["record", "deleteEntry", "countDictation", "countRequest", "countFixes"];
  var inbox = (store) => path_default.join(store.dir, "inbox");
  var KeyboardStore = class extends VoiceStore {
    noted = 0;
    load() {
      fs_default.mkdirSync(inbox(this));
      super.load();
    }
    _loadHistory() {
      this.history ??= [];
      this.stats = { words: 0, ms: 0, fixes: 0, requests: 0, audioMs: 0, latencyMs: 0, backends: {}, days: {} };
    }
    _write(name, value) {
      if (name === "voice") super._write(name, value);
    }
    /** The app removes recordings and old texts. The keyboard only shortens notes it can still reach. */
    prune() {
      if (this.settings.retention === "forever") return;
      const cutoff = this.settings.retention === "24h" ? this.now() - DAY2 : Infinity;
      for (const name of fs_default.readdirSync(inbox(this))) {
        const [kind, arg] = readJson(path_default.join(inbox(this), name), []);
        if (kind === "record" && arg.at < cutoff) fs_default.rmSync(path_default.join(inbox(this), name));
      }
    }
  };
  for (const name of NOTES) {
    KeyboardStore.prototype[name] = function note(arg) {
      const result = VoiceStore.prototype[name].call(this, arg);
      if (name === "record" && this.settings.retention === "never") return result;
      this.noted++;
      fs_default.writeFileSync(path_default.join(inbox(this), `${this.now()}-${String(this.noted).padStart(5, "0")}.json`), JSON.stringify([name, arg]));
      return result;
    };
  }
  var AppStore = class extends VoiceStore {
    load() {
      fs_default.mkdirSync(inbox(this));
      super.load();
    }
    _loadHistory() {
      super._loadHistory();
      this.changed = /* @__PURE__ */ new Map();
      const names = fs_default.readdirSync(inbox(this)).filter((n) => n.endsWith(".json")).sort();
      for (const name of names) {
        const [kind, arg] = readJson(path_default.join(inbox(this), name), []);
        if (NOTES.includes(kind)) super[kind](arg);
      }
      const { changed } = this;
      this.changed = null;
      for (const [name, value] of changed) super._write(name, value());
      for (const name of names) fs_default.rmSync(path_default.join(inbox(this), name));
    }
    _write(name, value) {
      if (this.changed) this.changed.set(name, () => name === "history" ? this.history : this.stats);
      else super._write(name, value);
    }
  };

  // mobile/core/core.mjs
  var MAX_RECORDING_MS2 = 5 * 60 * 1e3;
  var OWN_PAGES = { id: "scratchpad", name: "JAR Auris" };
  function fitText(text, before = "", after = "") {
    const joined = /[^\s([{<«„“‘"'/@#-]$/u.test(before) && /^[\p{L}\p{N}([{«„“"']/u.test(text) && !isUnspaced(before);
    return (joined ? " " : "") + (/^\s/.test(after) ? text.replace(/ $/, "") : text);
  }
  function createCore({ role, platform, device, version, baseUrl = PRODUCTION_COORDINATOR }) {
    const store = new (role === "keyboard" ? KeyboardStore : AppStore)("voice");
    const secret = { get: () => host_default.getKey(), set: async (key) => host_default.setKey(key) };
    const api = new VoiceApi({ baseUrl, userAgent: `JAR-Auris/${version}`, getKey: async () => secret.get(), fetchImpl: fetch });
    const folder = `recordings-${role}`;
    fs_default.mkdirSync(folder);
    for (const left of fs_default.readdirSync(folder)) fs_default.rmSync(`${folder}/${left}`);
    const file = (id) => `${folder}/${id}.wav`;
    let free = Promise.resolve();
    const ended = /* @__PURE__ */ new Map();
    const end = (id) => {
      ended.get(id)?.();
      ended.delete(id);
    };
    const stop = (id) => ask("record-stop").finally(() => end(id));
    const recorder = {
      async start(id) {
        const before = free;
        free = new Promise((resolve) => ended.set(id, resolve));
        await before;
        try {
          await ask("record", { file: file(id) });
        } catch (err) {
          end(id);
          throw err;
        }
      },
      stop: async (id) => ({ ...await stop(id), wav: { path: file(id) } }),
      discard: async (id) => {
        await stop(id);
        recorder.forget(id);
      },
      forget: (id) => fs_default.rmSync(file(id))
    };
    let fromPage = false;
    async function insert({ text, pressEnter, app }) {
      const to = app?.id === OWN_PAGES.id ? askPage : ask;
      const { before, after } = await to("cursor") || {};
      const { pasted, reason } = await to("insert", { text: fitText(text, before, after), pressEnter: Boolean(pressEnter) }) || {};
      if (!pasted && !reason && text) await ask("copy", { text: text.trimEnd() });
      return { pasted, reason: reason || "Copied. You can paste it anywhere." };
    }
    const controller = new DictationController({
      store,
      api,
      recorder,
      insert,
      maxRecordingMs: MAX_RECORDING_MS2,
      getApp: async () => fromPage ? OWN_PAGES : await ask("app") || { id: "", name: "" }
    });
    controller.on("state", (state) => {
      emit("dictation", state);
      tellPages("dictation", state);
      changed();
    });
    controller.on("notice", (notice) => {
      emit("notice", notice);
      tellPages("notice", notice);
    });
    controller.on("history", () => historyChanged());
    const dictation = {
      toggle: () => controller.toggleHands(),
      hold: () => controller.begin("hold"),
      release: () => {
        if (controller.rec?.mode === "hold") controller.finish();
      },
      finish: () => controller.finish(),
      cancel: () => controller.rec ? controller.cancel() : controller.giveUp(),
      undo: () => controller.undoCancel(),
      retry: ({ id }) => controller.retry(id, { insert: true }),
      "paste-last": () => controller.pasteLast()
    };
    function dictate({ action, id }, page = false) {
      if (!controller.rec) fromPage = page;
      if (Object.hasOwn(dictation, action)) dictation[action]({ id });
    }
    let permissions = {};
    let pagesOpen = false;
    const snapshot = () => ({
      version,
      platform,
      device,
      permissions,
      settings: store.settings,
      account: calls.account(),
      keySaved: true,
      dictionary: store.data.dictionary,
      snippets: store.data.snippets,
      notes: store.data.notes,
      insights: store.insights(),
      dictation: controller.getState()
    });
    const tellPages = (event, value) => {
      if (pagesOpen) emit("page", { event, value });
    };
    const asked = /* @__PURE__ */ new Map();
    let lastAsk = 0;
    const askPage = (name, arg) => new Promise((resolve) => {
      if (!pagesOpen) return resolve(null);
      asked.set(++lastAsk, resolve);
      tellPages("ask", { id: lastAsk, name, arg });
    });
    const historyChanged = () => tellPages("history-changed");
    let wanted = null;
    let pushTimer = 0;
    function changed() {
      clearTimeout(pushTimer);
      pushTimer = setTimeout(() => {
        tellPages("state", snapshot());
        emit("settings", settings());
      }, 30);
    }
    const settings = () => ({
      signedIn: Boolean(secret.get()),
      style: store.settings.styles.other,
      haptics: store.settings.haptics,
      onboarded: store.settings.onboarded,
      showBubble: store.settings.showBubble,
      bubbleSize: store.settings.bubbleSize
    });
    const calls = createCalls({
      store,
      api,
      controller,
      secret,
      changed,
      historyChanged,
      fetchImpl: fetch,
      deviceName: `JAR Auris (${device})`,
      copyText: (text) => ask("copy", { text }),
      saveFile: (name, text) => ask("save-file", { name, text })
    });
    const attempt = (fn) => async (arg) => {
      try {
        return { ok: true, value: await fn(arg) };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    };
    const pageCalls = {
      state() {
        pagesOpen = true;
        if (wanted) setTimeout(() => {
          tellPages("open", wanted);
          wanted = null;
        });
        return snapshot();
      },
      answer: ({ id, value }) => {
        asked.get(id)?.(value);
        asked.delete(id);
      },
      history: calls.history,
      status: calls.status,
      settings: attempt((patch) => {
        store.updateSettings(patch);
        if ("retention" in patch) historyChanged();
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
      permission: attempt((arg) => ask("permission", arg)),
      refresh: () => ask("refresh"),
      dictate: (arg) => dictate(arg, true),
      openPortal: ({ section }) => ask("open-url", { url: portalUrl(section) })
    };
    const commands = {
      dictate,
      permissions(now) {
        permissions = now;
        changed();
      },
      style({ style }) {
        store.updateSettings({ styles: { other: style } });
        changed();
      },
      /** The other process on iPhone, app or keyboard, may have changed something. */
      reload() {
        store.load();
        historyChanged();
        changed();
      },
      prune() {
        store.prune();
        historyChanged();
      },
      open(page) {
        if (pagesOpen) tellPages("open", page);
        else wanted = page;
      },
      "pages-closed"() {
        pagesOpen = false;
        for (const resolve of asked.values()) resolve(null);
        asked.clear();
      },
      settings: changed
    };
    return { store, controller, pageCalls, commands };
  }
  var core = null;
  globalThis.JarCore = {
    start(json) {
      core = createCore(JSON.parse(json));
      core.commands.settings();
    },
    run(name, json) {
      core.commands[name](json ? JSON.parse(json) : {});
    },
    async page(id, name, json) {
      let value = null;
      try {
        value = await core.pageCalls[name](json ? JSON.parse(json) : {});
      } catch (err) {
        value = { ok: false, error: err.message };
      }
      emit("page-reply", { id, value: value ?? null });
    },
    answer,
    timer: runTimer
  };
})();
