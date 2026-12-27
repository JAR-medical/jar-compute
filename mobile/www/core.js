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

  // shared/supabase-auth.mjs
  var DEFAULT_SUPABASE_URL = "https://kocfxyrqajrleihfbevq.supabase.co";
  var DEFAULT_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_cJxJTjEmeBrrjnh9lu7ABA_Ps0wzLYz";
  var JAR_MEDICAL_PORTAL_URL = "https://jar-medical.tech/corporate/";
  var DASHBOARD_URL = "https://dashboard.jar-medical.tech/";
  var WEBSITES = { "": JAR_MEDICAL_PORTAL_URL, dashboard: DASHBOARD_URL, research: "https://research.jar-medical.tech/", terms: "https://jar-medical.tech/nutzungsbedingungen", privacy: "https://jar-medical.tech/datenschutz" };
  function portalUrl(section = "") {
    const clean2 = String(section || "").replace(/^#/, "");
    if (Object.hasOwn(WEBSITES, clean2)) return WEBSITES[clean2];
    if (["signin", "register", "forgot"].includes(clean2)) return `${JAR_MEDICAL_PORTAL_URL}#${clean2}`;
    if (["docs", "playground", "billing", "support"].includes(clean2)) return `${DASHBOARD_URL}#${clean2}`;
    throw new Error("Unsupported portal section.");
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
      refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : null,
      expiresIn: Number(payload.expires_in) || 3600,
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
        throw Object.assign(new Error("Your plan has no free API key left. Remove one on jar-medical.tech, then sign in again."), { code: "limit-reached" });
      }
      throw new Error("jar-medical.tech could not create an API key for this app.");
    }
    return payload;
  }
  async function createAccountApiKey({
    email,
    password,
    name,
    replaceKeyIds = [],
    keepSession = false,
    onAuthenticated,
    authenticate,
    supabaseUrl = DEFAULT_SUPABASE_URL,
    publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    fetchImpl = globalThis.fetch
  }) {
    const opts = { supabaseUrl, publishableKey, fetchImpl };
    const session = authenticate ? await authenticate() : await signInWithSupabasePassword({ email, password, ...opts });
    const auth = { ...opts, accessToken: session.accessToken };
    let keep = false;
    try {
      for (const id of replaceKeyIds) await callAccountRpc("revoke_api_key", { p_key_id: id }, auth).catch(() => {
      });
      const created = await callAccountRpc("create_api_key", { p_name: String(name || "").slice(0, 60) }, auth);
      if (!/^jar_sk_[0-9a-f]{40,128}$/.test(created?.key || "")) throw new Error("jar-medical.tech returned an invalid API key.");
      await onAuthenticated?.(session);
      keep = keepSession;
      return { email: session.email, key: created.key, keyId: created.id || null, prefix: created.key.slice(0, 14), session };
    } catch (err) {
      if (keepSession && err.code === "limit-reached") {
        keep = true;
        err.session = session;
      }
      throw err;
    } finally {
      if (!keep) await signOutSupabaseSession(auth);
    }
  }

  // app/voice/speech.mjs
  var DEFAULT_MODEL = "jar-hypo";
  var MODELS = [
    { id: "jar-hypo", name: "JAR hypo", text: "Default model for German. Uses your included minutes first, then your credits." },
    { id: "general", name: "General model", text: "Your included minutes first, then your credits. Understands many languages." },
    { id: "jar-hyper", name: "JAR hyper", centsPerHour: 39, text: "Our largest model, for German. Paid with your credits." }
  ];
  var MODEL_LANGUAGES = ["de"];
  var modelOf = (id) => MODELS.find((m) => m.id === id) || MODELS[0];
  var isChosen = (id) => Boolean(modelOf(id).centsPerHour);
  var isGermanOnly = (id) => ["jar-hypo", "jar-hyper"].includes(modelOf(id).id);
  var modelLanguage = ({ modelLanguage: chosen, languages }) => MODEL_LANGUAGES.find((l) => l === chosen) || languages.find((l) => MODEL_LANGUAGES.includes(l)) || MODEL_LANGUAGES[0];
  var PLAN_CENTS_PER_HOUR = 19;
  var centsOf = (seconds) => (seconds || 0) * PLAN_CENTS_PER_HOUR / 3600;

  // app/voice/account.mjs
  var DAY = 24 * 60 * 60 * 1e3;
  var PERIODS = [7, 30, 90, 180];
  var MESSAGES = {
    "signed-out": "Sign in again to see your account.",
    offline: "Can’t reach jar-medical.tech right now.",
    server: "jar-medical.tech has a problem. Try again in a moment.",
    busy: "That was a lot at once. Wait a moment and try again.",
    missing: "This isn’t available for your account yet.",
    forbidden: "Your account isn’t allowed to do this.",
    "invalid-input": "Check what you entered.",
    "limit-reached": "Your plan has no free API key left. Revoke one first.",
    "profile-incomplete": "Add your name and your organisation under Account first.",
    duplicate: "You have already asked for this.",
    "subscription-active": "You already have a paid plan. You can change it on the website.",
    "code-invalid": "This code doesn’t exist. Check it for typing mistakes.",
    "code-expired": "This code has expired.",
    "code-used-up": "This code has been used up.",
    "code-already-redeemed": "You have already redeemed a code of this kind.",
    "code-not-needed": "Your plan has no limit, so you don’t need extra credits."
  };
  var NOT_THERE = ["PGRST202", "PGRST205", "42P01", "42883"];
  var AccountError = class extends Error {
    constructor(code) {
      super(MESSAGES[code] || MESSAGES.server);
      this.code = code;
    }
  };
  function failure(status, data) {
    const text = String(data?.message || ""), code = String(data?.code || "");
    if (Object.hasOwn(MESSAGES, text)) return new AccountError(text);
    if (NOT_THERE.includes(code)) return new AccountError("missing");
    if (code === "23505") return new AccountError("duplicate");
    if (status === 401) return new AccountError("signed-out");
    if (status === 403 || code === "42501") return new AccountError("forbidden");
    if (status === 429) return new AccountError("busy");
    return new AccountError(status === 400 ? "invalid-input" : "server");
  }
  var AccountSession = class {
    constructor({ secret, fetchImpl = globalThis.fetch, url = DEFAULT_SUPABASE_URL, publishableKey = DEFAULT_SUPABASE_PUBLISHABLE_KEY, now = Date.now }) {
      Object.assign(this, { secret, fetchImpl, publishableKey, now });
      this.url = parseSupabaseUrl(url);
      this.access = null;
      this.renewing = null;
    }
    /** { refresh, userId, email } or null */
    get saved() {
      try {
        const s = JSON.parse(this.secret.get() || "null");
        return typeof s?.refresh === "string" && /^[0-9a-f-]{36}$/i.test(s.userId) ? s : null;
      } catch {
        return null;
      }
    }
    async adopt({ accessToken, refreshToken, expiresIn, userId, email }) {
      if (!refreshToken || !userId) return;
      this.access = { token: accessToken, until: this.now() + (Number(expiresIn) || 3600) * 1e3 - 6e4 };
      await this.secret.set(JSON.stringify({ refresh: refreshToken, userId, email }));
    }
    /** Signs out here and on the server. Other devices stay signed in. */
    async end() {
      if (!this.saved) return;
      const accessToken = await this.token().catch(() => null);
      this.access = null;
      await this.secret.set("");
      if (accessToken) await signOutSupabaseSession({ accessToken, supabaseUrl: this.url, publishableKey: this.publishableKey, fetchImpl: this.fetchImpl });
    }
    /** The active keys of an account that has just signed in, for the user to choose one to revoke. */
    async keysOf({ accessToken, userId }) {
      const res = await this._send(`/rest/v1/api_keys?user_id=eq.${userId}&revoked_at=is.null&select=id,name,prefix,created_at,last_used_at&order=created_at.desc&limit=100`, { token: accessToken });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data)) throw failure(res.status, data);
      return data;
    }
    async token() {
      const { saved } = this;
      if (!saved) throw new AccountError("signed-out");
      if (this.access?.until > this.now()) return this.access.token;
      this.renewing ??= this._renew(saved).finally(() => {
        this.renewing = null;
      });
      return this.renewing;
    }
    async _renew(saved) {
      const res = await this._send("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: saved.refresh } });
      const data = await res.json().catch(() => null);
      if ([400, 401, 403].includes(res.status)) {
        this.access = null;
        await this.secret.set("");
        throw new AccountError("signed-out");
      }
      if (!res.ok || !data?.access_token || !data.refresh_token) throw new AccountError(res.status === 429 ? "busy" : "server");
      if (this.saved?.refresh !== saved.refresh) throw new AccountError("signed-out");
      await this.adopt({ accessToken: data.access_token, refreshToken: data.refresh_token, expiresIn: data.expires_in, userId: saved.userId, email: saved.email });
      return data.access_token;
    }
    async _send(path, { method = "GET", body, token }) {
      try {
        return await this.fetchImpl(this.url + path, {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(15e3),
          headers: {
            apikey: this.publishableKey,
            Accept: "application/json",
            "User-Agent": "JAR-Auris",
            ...token ? { Authorization: `Bearer ${token}` } : {},
            ...body ? { "Content-Type": "application/json" } : {},
            ...method === "PATCH" ? { Prefer: "return=representation" } : {}
          },
          ...body ? { body: JSON.stringify(body) } : {}
        });
      } catch {
        throw new AccountError("offline");
      }
    }
    async request(path, options = {}) {
      for (let again = false; ; again = true) {
        const res = await this._send(path, { ...options, token: await this.token() });
        const data = await res.json().catch(() => null);
        if (res.ok) return data;
        if (res.status !== 401 || again) throw failure(res.status, data);
        this.access = null;
      }
    }
    rpc(name, body = {}) {
      return this.request(`/rest/v1/rpc/${name}`, { method: "POST", body });
    }
    /** Only the user's own rows. Administrators could read more. */
    mine(table, query) {
      return this.request(`/rest/v1/${table}?${table === "profiles" ? "id" : "user_id"}=eq.${this.saved?.userId}&${query}`);
    }
  };
  function parseCode(text) {
    let s = String(text ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/[IL]/g, "1").replaceAll("O", "0");
    if (s.length === 15 && s.startsWith("JAR")) s = s.slice(3);
    return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(s) ? s : null;
  }
  function createDashboard({ session, api, now = Date.now }) {
    const dayBefore = (days) => new Date(now() - days * DAY).toISOString().slice(0, 10);
    async function apiUsage(days) {
      const rows = [];
      for (; ; ) {
        const part = await session.mine("api_usage_daily", `select=day,api_key_id,model,request_count,audio_seconds,error_count&day=gte.${dayBefore(days - 1)}&order=day,id&limit=1000&offset=${rows.length}`);
        rows.push(...part || []);
        if (!part || part.length < 1e3 || rows.length > 2e4) return rows;
      }
    }
    const PARTS = {
      profile: async () => (await session.mine("profiles", "select=email,full_name,organization,role&limit=1"))?.[0] || null,
      billing: () => session.rpc("get_my_billing"),
      keys: () => session.mine("api_keys", "select=id,name,prefix,created_at,last_used_at,revoked_at&order=created_at.desc&limit=200"),
      planRequests: () => session.mine("plan_requests", "select=id,plan_id,status,created_at&order=created_at.desc&limit=20"),
      courses: async () => (await session.mine("enrollments", "select=course_id&limit=200"))?.length ?? 0,
      usage: (days) => apiUsage(2 * days)
    };
    return {
      /** One part that fails doesn't hide the others. Twice the period is loaded, to compare it with the one before. */
      async load({ days }) {
        const period = PERIODS.includes(days) ? days : 30;
        const parts = { dictation: () => api.usage(2 * period), ...session.saved ? PARTS : {} };
        const result = { days: period, errors: {} };
        await Promise.all(Object.entries(parts).map(async ([name, get]) => {
          try {
            result[name] = await get(period);
          } catch (err) {
            result.errors[name] = err.message;
          }
        }));
        return { ...result, signedIn: Boolean(session.saved), email: session.saved?.email || null };
      },
      async createKey({ name }) {
        const label = String(name || "").trim().slice(0, 60);
        if (!label) throw new AccountError("invalid-input");
        const { key } = await session.rpc("create_api_key", { p_name: label });
        return { key };
      },
      revokeKey: ({ id }) => session.rpc("revoke_api_key", { p_key_id: String(id) }),
      async redeem({ code }) {
        const clean2 = parseCode(code);
        if (!clean2) throw new Error("A code has twelve characters after “JAR”, for example JAR-K7QM-4XPA-9TRW.");
        const { minutes, euro_cents: cents, services } = await session.rpc("redeem_code", { p_code: clean2 });
        return { cents: Number.isFinite(cents) ? cents : centsOf((Number(minutes) || 0) * 60), services: Array.isArray(services) ? services : [] };
      },
      requestPlan: ({ plan, message }) => session.rpc("request_plan", { p_plan_id: String(plan), p_interval: "month", p_message: String(message || "").trim().slice(0, 1e3) }),
      async saveProfile({ name, organization }) {
        const full_name = String(name || "").trim(), org = String(organization || "").trim();
        if (!full_name || !org || full_name.length > 120 || org.length > 120) throw new Error("Enter your name and your organisation.");
        await session.request(`/rest/v1/profiles?id=eq.${session.saved?.userId}`, { method: "PATCH", body: { full_name, organization: org } });
      }
    };
  }

  // shared/coordinator-url.mjs
  var PRODUCTION_COORDINATOR = "https://jar-compute.34.185.152.115.sslip.io";
  var PUBLIC_API = "https://api.jar-medical.tech";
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
  var LIST = new RegExp(`([ \\t,;]*)${NOT_AFTER}${L}(?:(bullet ?point|aufzählungspunkt|stichpunkt|spiegelstrich)|check ?box|kontrollkästchen)${R}[ \\t]*[,.;:!?]?[ \\t]*`, "giu");
  var LIST_LINE = /(?:^|\n)[•☐] [^\n]*$/u;
  function applyListCommands(text) {
    const isList = new RegExp(`^(?:${LIST.source})`, "iu").test(text);
    let found = false;
    const out = text.replace(LIST, (hit, gap, bullet, offset) => {
      if (!isList && !/[,;]/.test(gap) && !/(?:^|[.:!?\n])\s*$/u.test(text.slice(0, offset))) return hit;
      found = true;
      return `
${bullet ? "•" : "☐"} `;
    });
    if (!found) return text;
    return out.replace(/^\n/, "").replace(/^([•☐] )([^\n]*)$/gmu, (_, mark, words) => mark + upperFirst(/[.!?…].*\S/u.test(words) ? words : words.replace(/\.$/u, "")));
  }
  function applyLayoutCommands(text) {
    return applyListCommands(text.replace(PARAGRAPH, "\n\n").replace(LINE, "\n").replace(/[ \t]*\n[ \t]*/g, "\n").replace(new RegExp("\\n+(\\p{Ll})", "gu"), (m, c) => m.slice(0, -1) + c.toUpperCase()));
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
    if (countWords(out) > 3 && /[\p{L}\p{N}]$/u.test(out) && !LIST_LINE.test(out)) out += style === "excited" ? "!" : ".";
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
  function fillIn(text, language, now) {
    if (!/\{(?:date|time)\}/.test(text)) return text;
    const own = new Intl.DateTimeFormat().resolvedOptions().locale;
    const locale = !language || own.toLowerCase().startsWith(language) ? own : language;
    return text.replaceAll("{date}", now.toLocaleDateString(locale, { dateStyle: "long" })).replaceAll("{time}", now.toLocaleTimeString(locale, { timeStyle: "short" }));
  }
  function applySnippets(text, snippets, fill) {
    const list = snippets.filter((s) => String(s.trigger || "").trim() && s.text).sort((a, b) => b.trigger.length - a.trigger.length);
    if (!list.length) return { text, used: [] };
    const used = [];
    const whole = text.replace(/^[\s"„“]+|[\s.,!?"“”…]+$/gu, "").toLowerCase();
    const exact = list.find((s) => s.trigger.trim().toLowerCase().replace(/\s+/g, " ") === whole.replace(/\s+/g, " "));
    if (exact) return { text: fill(exact.text), used: [exact.id] };
    const re = new RegExp(`${L}(?:${list.map((s) => `(${wordsPattern(s.trigger)})`).join("|")})${R}`, "giu");
    const out = text.replace(re, (hit, ...groups) => {
      const s = list[groups.findIndex((g, i) => i < list.length && g !== void 0)];
      if (!s) return hit;
      used.push(s.id);
      return fill(s.text);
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
    pressEnterCommand = false,
    now = /* @__PURE__ */ new Date()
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
    const s = applySnippets(d.text, snippets, (inserted) => fillIn(inserted, languageCode(language), now));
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
  var MAX_WAITS = 3;
  var ApiError = class extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  };
  var VoiceApi = class {
    constructor({ baseUrl, getKey, fetchImpl = globalThis.fetch, userAgent = "JAR-Auris", timeoutMs = 24e4, retryDelayMs = 400, now = Date.now }) {
      this.baseUrl = parseCoordinatorUrl(baseUrl);
      this.publicUrl = this.baseUrl === PRODUCTION_COORDINATOR ? PUBLIC_API : this.baseUrl;
      this.getKey = getKey;
      this.fetch = fetchImpl;
      this.userAgent = userAgent;
      this.timeoutMs = timeoutMs;
      this.retryDelayMs = retryDelayMs;
      this.now = now;
      this._lastWarmAt = -Infinity;
    }
    async _post(body, { key, headers = {}, signal, timeoutMs = this.timeoutMs, url = `${this.baseUrl}/v1/audio/transcriptions` }) {
      const timeout = AbortSignal.timeout(timeoutMs);
      try {
        return await this.fetch(url, {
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
      const body = await res.json().catch(() => null);
      const { error } = body || {};
      const detail = typeof error === "string" ? error.slice(0, 200) : "";
      if (res.status === 401 || res.status === 403) return new ApiError("bad-key", "Your API key was rejected. Sign in again in Settings.");
      if (res.status === 402) {
        const { quota_seconds: limit, used_seconds: used } = body || {};
        return Object.assign(
          new ApiError("quota", "Your included minutes and your credits are used up. Your recording is kept."),
          Number.isFinite(limit) ? { allowance: { limitSeconds: limit, usedSeconds: Number(used) || limit, remainingSeconds: 0 } } : {}
        );
      }
      if (res.status === 413) return new ApiError("too-large", "This recording is too long to send.");
      if (res.status === 503) return new ApiError("unavailable", detail || "Transcription is switched off right now.");
      if (res.status >= 500) return new ApiError("server", "The transcription service had a problem.");
      return new ApiError("server", detail || `The transcription service returned an error (${res.status}).`);
    }
    /** Errors of the public API: { error: { code, message } } */
    async _failChosen(res, name) {
      const body = await res.json().catch(() => null);
      const code = body?.error?.code;
      if (res.status === 401) return new ApiError("bad-key", "Your API key was rejected. Sign in again in Settings.");
      if (res.status === 402) return new ApiError("quota", `Your credits for ${name} are used up. Your recording is kept. You can switch to the general model in Settings.`);
      if (res.status === 404 && code === "model_unavailable") return new ApiError("no-model", `${name} isn’t available right now. Your recording is kept. Choose another model in Settings, then try again.`);
      if (res.status === 413) return new ApiError("too-large", "This recording is too long to send.");
      if (res.status === 429) return new ApiError("busy", "Too many requests in this minute. Wait a moment and try again.");
      if (res.status === 503) return new ApiError("unavailable", `${name} is busy right now. Try again in a moment.`);
      return new ApiError("server", "The transcription service had a problem.");
    }
    /** Sends a request again if the connection was dropped. */
    async _send(form, options) {
      try {
        return await this._post(form(), options);
      } catch (err) {
        if (err.code !== "offline") throw err;
        await new Promise((r) => setTimeout(r, this.retryDelayMs));
        return this._post(form(), options);
      }
    }
    /** JAR hypo or JAR hyper. Never falls back to another model, because each has its own price. */
    async _transcribeChosen({ wav, model, language, signal, key }) {
      const { name } = modelOf(model);
      const form = () => {
        const fd = new FormData();
        fd.append("audio", new Blob([wav], { type: "audio/wav" }), "dictation.wav");
        fd.append("model", model);
        fd.append("language", language);
        return fd;
      };
      const t0 = Date.now();
      let res;
      for (let waits = 0; ; waits++) {
        res = await this._send(form, { key, signal, url: `${this.publicUrl}/v1/transcribe` });
        const seconds = res.status === 429 && waits < MAX_WAITS ? Number(res.headers.get("retry-after")) : 0;
        if (!(seconds > 0 && seconds <= 60)) break;
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, seconds * 1e3);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          });
        });
        if (signal?.aborted) throw new Error("Stopped.");
      }
      if (!res.ok) throw await this._failChosen(res, name);
      const data = await res.json().catch(() => null);
      if (!Array.isArray(data?.segments) || data.model !== model) throw new ApiError("server", "The transcription service sent an unreadable reply.");
      return {
        text: data.segments.map((s) => String(s?.text ?? "").trim()).filter(Boolean).join(" "),
        language: languageCode(data.language) || language,
        durationMs: Math.round(Number(data.duration || 0) * 1e3),
        backend: "private-eu",
        latencyMs: Date.now() - t0
      };
    }
    /** The ids of the models that can be used right now. Throws if the service can't be asked. */
    async models() {
      let data = null;
      try {
        const res = await this.fetch(`${this.publicUrl}/v1/models`, { headers: { "User-Agent": this.userAgent }, redirect: "error", signal: AbortSignal.timeout(8e3) });
        if (res.ok) data = await res.json();
      } catch {
        throw new ApiError("offline", "Can’t reach the J.A.R. transcription service.");
      }
      if (!Array.isArray(data?.models)) throw new ApiError("server", "The transcription service had a problem.");
      const ready = data.models.filter((m) => m?.available === true).map((m) => m.id);
      return MODELS.filter((m) => !isChosen(m.id) || ready.includes(m.id)).map((m) => m.id);
    }
    /**
     * keep: the user allows the service to store this recording and its text. Without that the service keeps neither.
     * The models that can be chosen never store anything, so they are not told.
     * @returns {{text, language, durationMs, backend, latencyMs}}
     */
    async transcribe({ wav, language = "", prompt = "", model = "", keep = false, signal = null }) {
      const key = await this.getKey();
      if (!key) throw new ApiError("no-key", "Sign in to start dictating.");
      if (isChosen(model)) return this._transcribeChosen({ wav, model, language, signal, key });
      const useModel = model && model !== "general" ? model : "";
      const form = () => {
        const fd = new FormData();
        fd.append("file", new Blob([wav], { type: "audio/wav" }), "dictation.wav");
        fd.append("response_format", "verbose_json");
        fd.append("temperature", "0");
        fd.append("store", String(keep === true));
        if (useModel) {
          fd.append("model", useModel);
          fd.append("language", language || "de");
        } else {
          if (language) fd.append("language", language);
          if (prompt) fd.append("prompt", prompt);
        }
        return fd;
      };
      const t0 = Date.now();
      const res = await this._send(form, { key, signal });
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
        /** What is left of the account's minutes. No limit is null. */
        allowance: { limitSeconds: numHeader("x-jar-quota-limit-seconds"), usedSeconds: numHeader("x-jar-quota-used-seconds"), remainingSeconds: numHeader("x-jar-quota-remaining-seconds") }
      };
    }
    /** What this account used per day, with every key and on all devices. Null if the server doesn't count it yet. */
    async usage(days) {
      const key = await this.getKey();
      if (!key) throw new ApiError("no-key", "Sign in to see your usage.");
      let res;
      try {
        res = await this.fetch(`${this.baseUrl}/v1/usage?days=${Math.round(days)}`, {
          headers: { Authorization: `Bearer ${key}`, "User-Agent": this.userAgent },
          redirect: "error",
          signal: AbortSignal.timeout(12e3)
        });
      } catch {
        throw new ApiError("offline", "Can’t reach the J.A.R. transcription service.");
      }
      if (res.status === 404) return null;
      if (!res.ok) throw await this._fail(res);
      const data = await res.json().catch(() => null);
      if (!Array.isArray(data?.days)) throw new ApiError("server", "The transcription service sent an unreadable reply.");
      const num = (v) => Number.isFinite(v) && v > 0 ? v : 0;
      const rows = (list) => (Array.isArray(list) ? list : []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d?.day)).map((d) => ({ day: d.day, requests: num(d.requests), seconds: num(d.seconds), errors: num(d.errors), ..."api_key_id" in d ? { source: String(d.api_key_id || "playground"), name: String(d.key_name || "") } : {} }));
      const { limit_seconds: limit, used_seconds: used } = data.allowance || {};
      return {
        since: typeof data.since === "string" ? data.since : null,
        allowance: { limitSeconds: Number.isFinite(limit) ? limit : null, usedSeconds: num(used), remainingSeconds: Number.isFinite(limit) ? Math.max(0, limit - num(used)) : null },
        days: rows(data.days),
        usage: Array.isArray(data.usage) ? rows(data.usage) : null
        // null = this server counts dictations apart, in `days`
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

  // app/voice/notes.mjs
  var TODO = "☐";
  var BULLET = "•";
  var FENCE = /^([ \t]*)(?:☐|☑|•|\d{1,3}\.|#{1,3})[ \t]+/u;
  var bare = (line) => line.replace(FENCE, "").trim();
  var oneLine = (text, max) => text.replace(/\s+/g, " ").trim().slice(0, max);
  function firstLine(text) {
    for (let at = 0; at < text.length; ) {
      const end = text.indexOf("\n", at);
      const line = bare(text.slice(at, end < 0 ? text.length : Math.min(end, at + 2e3)));
      if (line) return { line, rest: end < 0 ? text.length : end + 1 };
      if (end < 0) break;
      at = end + 1;
    }
    return { line: "", rest: text.length };
  }
  var noteTitle = ({ title = "", text = "" }) => oneLine(title || firstLine(text).line, 120) || "Empty note";
  function withTitle(note) {
    if (note.title?.trim()) return note;
    const { line, rest } = firstLine(note.text);
    return { ...note, title: noteTitle(note), text: line.length <= 120 ? note.text.slice(rest).replace(/^\n+/, "") : note.text };
  }
  var TAG = new RegExp("(?:^|[\\s(])#(\\p{L}[\\p{L}\\p{N}_-]{1,39})", "gu");
  function sortNotes(notes, by = "edited") {
    const order = by === "title" ? (a, b) => noteTitle(a).localeCompare(noteTitle(b), void 0, { numeric: true, sensitivity: "base" }) : by === "created" ? (a, b) => (b.created ?? b.at) - (a.created ?? a.at) : (a, b) => b.at - a.at;
    return [...notes].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || order(a, b));
  }
  function toMarkdown({ title = "", text = "" }) {
    const body = text.replace(/^([ \t]*)☐[ \t]+/gmu, "$1- [ ] ").replace(/^([ \t]*)☑[ \t]+/gmu, "$1- [x] ").replace(/^([ \t]*)•[ \t]+/gmu, "$1- ");
    return `${[title.trim() && `# ${title.trim()}`, body.trimEnd()].filter(Boolean).join("\n\n")}
`;
  }
  var fileName = (note, extension) => `${noteTitle(note).replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 80) || "Note"}.${extension}`;
  var items = (...lines) => lines.map((l) => `${TODO} ${l}`).join("\n");
  var TEMPLATES = [
    { id: "todo", name: "To-do list", title: "To do", text: `${TODO} ` },
    { id: "meeting", name: "Meeting notes", title: "Meeting, {date}", text: `Who was there
${BULLET} 

What we talked about
${BULLET} 

Decisions
${BULLET} 

Next steps
${TODO} ` },
    { id: "debrief", name: "Exercise debrief", title: "Exercise debrief, {date}", text: `What was planned


What happened


Went well
${BULLET} 

To improve
${BULLET} 

Next steps
${TODO} ` },
    { id: "log", name: "Daily log", title: "{date}", text: `${items("", "", "")}

Notes
` }
  ];

  // app/voice/usage.mjs
  var DAY2 = 24 * 60 * 60 * 1e3;
  var isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
  function usageRows({ dictation, usage }) {
    return [
      ...(dictation?.days || []).map((d) => ({ ...d, source: "dictation", name: "" })),
      ...usage?.map((r) => ({ day: r.day, source: r.api_key_id || "playground", name: "", requests: r.request_count, seconds: r.audio_seconds, errors: r.error_count })) || dictation?.usage || []
    ];
  }
  var sourceName = ({ source, name }, keys) => ({ dictation: "JAR Auris", playground: "Playground" })[source] || keys?.find((k) => k.id === source)?.name || name || "Deleted key";
  function periods(rows, days, now = Date.now()) {
    const start = isoDay(now - (days - 1) * DAY2), before = isoDay(now - (2 * days - 1) * DAY2);
    return { current: rows.filter((r) => r.day >= start), previous: rows.filter((r) => r.day >= before && r.day < start) };
  }

  // app/voice/calls.mjs
  var cell = (v) => `"${String(v ?? "").replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"`;
  var csv = (rows) => `\uFEFF${rows.map((r) => `${r.map(cell).join(",")}\r
`).join("")}`;
  var SAVE = { dictionary: "saveWord", snippets: "saveSnippet", notes: "saveNote" };
  function createCalls({ store, api, controller, secret, session, access, browserSignIn, deviceName, copyText, saveFile, notePdf, changed, historyChanged, fetchImpl }) {
    const dashboard = createDashboard({ session, api });
    const server = { supabaseUrl: session.url, publishableKey: session.publishableKey, fetchImpl };
    const today = () => (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    let turn = 0;
    let waiting2 = null;
    const stopWaiting = () => {
      if (waiting2) void signOutSupabaseSession({ ...server, accessToken: waiting2.session.accessToken });
      waiting2 = null;
    };
    return {
      history: (query) => store.queryHistory(query),
      status: () => api.status(),
      /** The ids of the speech models that can be used right now. */
      models: () => api.models(),
      stopWaiting,
      /**
       * Returns { keys } if the plan has no free API key. The user then picks one, and `replace` is the key to revoke.
       */
      async signIn({ email, password, provider, replace }) {
        access?.clear();
        turn++;
        const generation = access?.generation;
        const current = () => access?.generation === generation;
        const before = replace ? waiting2 : null;
        if (replace && !before) throw new Error("That took too long. Sign in again.");
        if (before) waiting2 = null;
        else stopWaiting();
        const browser = before ? before.provider : browserSignIn && provider;
        let r;
        try {
          r = await createAccountApiKey({
            authenticate: before ? async () => before.session : browser ? () => browserSignIn(browser) : void 0,
            email,
            password,
            name: deviceName,
            replaceKeyIds: [store.data.account?.keyId, replace].filter(Boolean),
            keepSession: true,
            ...server,
            onAuthenticated: (from) => access && current() ? access.exchange(from.accessToken, from.email) : void 0
          });
        } catch (err) {
          if (err.code !== "limit-reached" || !err.session?.userId || !current()) throw err;
          waiting2 = { session: err.session, provider: browser };
          return { keys: await session.keysOf(err.session) };
        }
        if (current()) await secret.set(r.key);
        if (!current()) return void signOutSupabaseSession({ ...server, accessToken: r.session.accessToken });
        await session.adopt(r.session);
        store.setAccount({ email: r.email, keyId: r.keyId, prefix: r.prefix, source: "sign-in", ...browser ? { provider: browser } : {} });
        changed();
      },
      async useKey({ key }) {
        const clean2 = String(key || "").trim();
        if (!/^\S{16,200}$/.test(clean2)) throw new Error("That doesn’t look like an API key.");
        await api.checkKey(clean2).catch((err) => {
          throw err.code === "bad-key" ? new Error("This API key isn’t valid. Check that you copied all of it, and that it wasn’t revoked.") : err;
        });
        access?.clear();
        await session.end();
        await secret.set(clean2);
        store.setAccount({ email: null, keyId: null, prefix: clean2.slice(0, 10), source: "key" });
        changed();
      },
      async signOut() {
        access?.clear();
        stopWaiting();
        const mine = ++turn, keyId = store.data.account?.keyId;
        await secret.set("");
        store.setAccount(keyId ? { keyId } : null);
        changed();
        if (keyId && session.saved) await session.rpc("revoke_api_key", { p_key_id: keyId }).then(() => {
          if (mine === turn) store.setAccount(null);
        }, () => {
        });
        if (mine === turn) await session.end();
      },
      /** Which account is in use, without the key itself. */
      account() {
        const { account } = store.data;
        return secret.get() ? { email: account?.email || null, prefix: account?.prefix || "", source: account?.source || "key", ...account?.provider ? { provider: account.provider } : {} } : null;
      },
      /** action: 'load', 'export', or one of the things that can be done there */
      async dashboard({ action, ...arg }) {
        if (action === "export") {
          const r = await dashboard.load(arg);
          const rows = periods(usageRows(r), r.days).current.sort((a, b) => a.day.localeCompare(b.day)).map((u) => [u.day, sourceName(u, r.keys), u.requests, Math.round(u.seconds), u.errors]);
          if (!rows.length) throw new Error(Object.values(r.errors)[0] || "There is no usage in this period.");
          return saveFile(`JAR usage ${today()}.csv`, csv([["day", "source", "requests", "seconds", "failed"], ...rows]));
        }
        if (!Object.hasOwn(dashboard, action)) throw new Error("Unknown action");
        const result = await dashboard[action](arg);
        if (action === "load" && result.dictation) store.setAllowance(result.dictation.allowance);
        if (action === "revokeKey" && arg.id === store.data.account?.keyId) {
          store.setAccount({ ...store.data.account, keyId: null });
          await this.signOut();
        }
        return result;
      },
      save({ kind, entry }) {
        if (!Object.hasOwn(SAVE, kind)) throw new Error("Unknown list");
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
        const words = String(text || "").slice(0, 5e4).split(/[\n,;]+/).map((w) => w.trim()).filter(Boolean).slice(0, 1e3);
        const added = store.addWords(words);
        changed();
        return { added, known: new Set(words.map((w) => w.toLowerCase())).size - added };
      },
      copy: ({ text }) => copyText(String(text || "")),
      async exportNote({ id, as }) {
        const note = store.notes.find((n) => n.id === id);
        if (!note) throw new Error("That note no longer exists.");
        if (as === "pdf") return saveFile(fileName(note, "pdf"), await notePdf(note));
        if (as === "md") return saveFile(fileName(note, "md"), toMarkdown(note));
        return saveFile(fileName(note, "txt"), `${note.title ? `${note.title}

` : ""}${note.text.trimEnd()}
`);
      },
      exportNotes() {
        const notes = sortNotes(store.notes.filter((n) => !n.deleted), "created");
        if (!notes.length) throw new Error("There are no notes yet.");
        return saveFile(`JAR Auris notes ${today()}.md`, notes.map((n) => toMarkdown(withTitle(n))).join("\n---\n\n"));
      },
      backup: () => saveFile(`JAR Auris backup ${today()}.json`, `${JSON.stringify(store.backup(), null, 1)}
`),
      restore({ text }) {
        let file;
        try {
          file = JSON.parse(String(text).replace(/^\uFEFF/, ""));
        } catch {
          throw new Error("This file isn’t a JAR Auris backup.");
        }
        const added = store.restore(file);
        historyChanged();
        changed();
        return added;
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
      export() {
        if (!store.history.length) throw new Error("There are no dictations yet.");
        return saveFile(`JAR Auris history ${today()}.csv`, csv([
          ["time", "app", "language", "words", "text"],
          ...store.history.filter((e) => e.status === "ok").map((e) => [new Date(e.at).toISOString(), e.app?.name, e.language, e.words, e.text])
        ]));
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

  // app/voice/conditions.mjs
  var CONDITIONS = 1;
  var accepted = (settings) => settings.conditions?.version === CONDITIONS;

  // app/voice/controller.mjs
  var TAP_MS = 280;
  var DOUBLE_TAP_MS = 420;
  var MAX_RECORDING_MS = 10 * 60 * 1e3;
  var WARN_BEFORE_MS = 60 * 1e3;
  var UNDO_MS = 6e3;
  var WARM_DELAY_MS = 180;
  var CONDITIONS_FIRST = "Open JAR Auris and accept the conditions first.";
  var SILENCE = 25e-4;
  var DictationController = class extends EventEmitter {
    constructor({ store, api, recorder, insert, getApp, signedIn = () => true, now = Date.now, maxRecordingMs = MAX_RECORDING_MS }) {
      super();
      Object.assign(this, { store, api, recorder, insert, getApp, signedIn, now, maxRecordingMs });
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
        clearTimeout(this.tapTimer);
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
      if (!doubleTap && !this._ready()) {
        this.tapTimer = setTimeout(() => this._notReady(), TAP_MS);
        return void 0;
      }
      return this.begin(doubleTap ? "hands" : "hold");
    }
    _pttUp() {
      this.endedByPtt = false;
      clearTimeout(this.tapTimer);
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
      if (!this._ready()) return this._notReady();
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
      if (this.api?.warm && !isGermanOnly(this.store.settings.model)) {
        if (mode === "hands") Promise.resolve().then(() => this.api.warm()).catch(() => {
        });
        else rec.timers.push(setTimeout(() => {
          if (this.rec === rec) Promise.resolve(this.api.warm()).catch(() => {
          });
        }, WARM_DELAY_MS));
      }
      this._changed();
    }
    _ready() {
      return this.signedIn() && accepted(this.store.settings);
    }
    _notReady() {
      const [text, action] = this.signedIn() ? [CONDITIONS_FIRST, "conditions"] : ["Sign in to start dictating.", "account"];
      this._notice({ kind: "error", text, action, sound: "error", ttl: 8e3 });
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
    /** Asks the service what was said. The user decides whether it may store the recording. */
    async _request(wav, prompt, signal) {
      const { settings } = this.store;
      if (!accepted(settings)) throw new Error(CONDITIONS_FIRST);
      if (isChosen(settings.model)) return this.api.transcribe({ wav, model: settings.model, language: modelLanguage(settings), signal });
      if (isGermanOnly(settings.model)) return this.api.transcribe({ wav, model: settings.model, language: modelLanguage(settings), keep: settings.shareRecordings, signal });
      const allowed = settings.languages;
      const r = await this.api.transcribe({ wav, prompt, language: allowed.length === 1 ? allowed[0] : "", keep: settings.shareRecordings, signal });
      if (allowed.length > 1 && r.language && !allowed.includes(r.language)) return this.api.transcribe({ wav, prompt, language: allowed[0], keep: settings.shareRecordings, signal });
      return r;
    }
    _text(r, style, prompt, snippets) {
      const { settings, data } = this.store;
      const { removeFillers: removeFillers2, layoutCommands, pressEnterCommand } = settings;
      return processTranscript(r.text, { language: r.language || settings.languages[0] || "", dictionary: data.dictionary, snippets, style, prompt, removeFillers: removeFillers2, layoutCommands, pressEnterCommand });
    }
    /** The text of one piece of a recording that the user opened. It is counted, but not kept in the history. */
    async transcribePiece(wav, ms, signal) {
      const prompt = buildPrompt(this.store.data.dictionary);
      const r = await this._request(wav, prompt, signal);
      this.store.countRequest({ backend: r.backend, audioMs: r.durationMs || ms, latencyMs: r.latencyMs, allowance: r.allowance });
      return this._text(r, "formal", prompt, []).text;
    }
    async _transcribe(entry, wav) {
      const { settings, data } = this.store;
      const prompt = buildPrompt(data.dictionary);
      const request = new AbortController();
      const { signal } = request;
      this.requests.add(request);
      let r;
      try {
        r = await this._request(wav, prompt, signal);
      } catch (failure2) {
        const err = signal.aborted ? new Error("Stopped before the text was ready.") : failure2;
        if (err.allowance) this.store.setAllowance(err.allowance);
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
      this.store.countRequest({ backend: r.backend, audioMs: r.durationMs || entry.ms, latencyMs: r.latencyMs, allowance: r.allowance });
      const styleKey = entry.category === "documents" ? "other" : entry.category;
      const out = this._text(r, this.store.styleFor(styleKey), prompt, data.snippets);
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
      if (!accepted(this.store.settings)) {
        this._notReady();
        return this.queue;
      }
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
  var DAY3 = 24 * 60 * 60 * 1e3;
  var MAX_HISTORY = 5e3;
  var TRASH_DAYS = 30;
  var CHOICES = { retention: ["forever", "24h", "never"], theme: ["system", "light", "dark"], notesSort: ["edited", "created", "title"], model: MODELS.map((m) => m.id), modelLanguage: ["", ...MODEL_LANGUAGES] };
  var PORTABLE = ["languages", "styles", "removeFillers", "layoutCommands", "pressEnterCommand", "trailingSpace", "autoLearn", "theme", "notesSort"];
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
    model: DEFAULT_MODEL,
    modelLanguage: MODEL_LANGUAGES[0],
    // for the models that can't detect it, empty = decided by the languages
    defaultModelVersion: 2,
    // bumped when the standard default model changed to jar-hypo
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
    conditions: null,
    // { version, at } once accepted, never part of a backup
    shareRecordings: false,
    // whether the service may store recordings and texts, decided together with the conditions, never part of a backup
    theme: "system",
    // computers, phones follow the system
    notesSort: "edited",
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
  var isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  var count = (v) => Number.isFinite(v) && v > 0 ? v : 0;
  var clean = (v, max) => typeof v === "string" ? v.replace(/\r\n?/g, "\n").slice(0, max) : "";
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
      const settings = { ...DEFAULT_SETTINGS, ...saved.settings, styles: { ...DEFAULT_SETTINGS.styles, ...saved.settings?.styles } };
      let migrated = false;
      if (saved.settings && Number(saved.settings.defaultModelVersion || 0) < DEFAULT_SETTINGS.defaultModelVersion) {
        if (!saved.settings.model || saved.settings.model === "general") {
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
        account: saved.account || null,
        // { email, keyId, prefix, source } without the key itself
        pasteToken: typeof saved.pasteToken === "string" ? saved.pasteToken : null
        // Wayland: null = not allowed yet
      };
      this._loadNotes(saved.notes);
      this._loadHistory();
      this.prune();
      if (migrated) this._save();
    }
    /** Notes have a file of their own since version 1. Before, they were in voice.json. */
    _loadNotes(older) {
      const notes = readJson(this._file("notes"), null);
      this.notes = Array.isArray(notes) ? notes : Array.isArray(older) ? older : [];
      if (!Array.isArray(older)) return;
      if (!Array.isArray(notes)) this._write("notes", this.notes);
      this._save();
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
    _saveNotes() {
      this._write("notes", this.notes);
    }
    get settings() {
      return this.data.settings;
    }
    updateSettings(patch) {
      const s = this.data.settings;
      for (const [key, value] of Object.entries(patch || {})) {
        if (!(key in DEFAULT_SETTINGS) || key === "defaultModelVersion") continue;
        if (CHOICES[key]) {
          if (CHOICES[key].includes(value)) s[key] = value;
        } else if (key === "languages") {
          if (Array.isArray(value)) s.languages = [...new Set(value.filter((v) => /^[a-z]{2,3}$/.test(v)))].slice(0, 12);
        } else if (key === "microphone") {
          s.microphone = value?.id ? { id: String(value.id).slice(0, 200), label: String(value.label || "").slice(0, 200) } : null;
        } else if (key === "conditions") {
          if (value === CONDITIONS) s.conditions = { version: value, at: this.now() };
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
      const before = this.data.account;
      if (before?.source && before.email !== account?.email) Object.assign(this.settings, { conditions: null, shareRecordings: false });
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
      const clean2 = String(word || "").trim().replace(/\s+/g, " ").slice(0, 80);
      if (!clean2) throw new Error("Enter a word.");
      const misspellings = [...new Set((Array.isArray(from) ? from : String(from).split(",")).map((f) => String(f).trim()).filter(Boolean))].filter((f) => f !== clean2).slice(0, 10);
      const list = this.data.dictionary;
      const same = list.find((e) => e.id !== id && e.word.toLowerCase() === clean2.toLowerCase());
      if (same && source === "manual") throw new Error(`“${same.word}” is already in your dictionary.`);
      if (same) {
        same.from = [.../* @__PURE__ */ new Set([...same.from, ...misspellings])].slice(0, 10);
        this._save();
        return same;
      }
      const existing = list.find((e) => e.id === id);
      if (existing) Object.assign(existing, { word: clean2, from: misspellings });
      else list.unshift({ id: crypto_default.randomUUID(), word: clean2, from: misspellings, source, at: this.now() });
      this._save();
      return existing || list[0];
    }
    /** Several words at once. Returns how many were new. */
    addWords(words) {
      const known = new Set(this.data.dictionary.map((e) => e.word.toLowerCase()));
      let added = 0;
      for (const raw of words) {
        const word = String(raw).trim().replace(/\s+/g, " ").slice(0, 80);
        if (!word || known.has(word.toLowerCase())) continue;
        known.add(word.toLowerCase());
        this.data.dictionary.unshift({ id: crypto_default.randomUUID(), word, from: [], source: "manual", at: this.now() });
        added++;
      }
      if (added) this._save();
      return added;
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
    /** Changes only what is given. `deleted` moves a note to the trash and back. */
    saveNote({ id, title, text, pinned, deleted }) {
      let note = this.notes.find((n) => n.id === id);
      if (!note) {
        note = { id: crypto_default.randomUUID(), text: "", created: this.now(), at: this.now() };
        this.notes.unshift(note);
      }
      const next = { title: title === void 0 ? note.title || "" : clean(String(title), 200).replace(/\n/g, " "), text: text === void 0 ? note.text : clean(String(text), 2e5) };
      if (next.title !== (note.title || "") || next.text !== note.text) Object.assign(note, next, { at: this.now() });
      if (!note.title) delete note.title;
      if (pinned === true) note.pinned = true;
      else if (pinned === false) delete note.pinned;
      if (deleted === true) note.deleted = this.now();
      else if (deleted === false) delete note.deleted;
      this._saveNotes();
      return note;
    }
    /** For good. Notes usually go to the trash first, see saveNote. */
    remove(kind, id) {
      if (kind === "notes") {
        this.notes = this.notes.filter((n) => n.id !== id);
        this._saveNotes();
      } else if (kind === "trash") {
        this.notes = this.notes.filter((n) => !n.deleted);
        this._saveNotes();
      } else if (["dictionary", "snippets"].includes(kind)) {
        this.data[kind] = this.data[kind].filter((e) => e.id !== id);
        this._save();
      }
    }
    // ---- Backup ----------------------------------------------------------------
    backup() {
      return {
        app: "JAR Auris",
        format: 1,
        saved: new Date(this.now()).toISOString(),
        settings: Object.fromEntries(PORTABLE.map((k) => [k, this.settings[k]])),
        dictionary: this.data.dictionary,
        snippets: this.data.snippets,
        notes: this.notes,
        history: this.history.filter((e) => e.status === "ok"),
        stats: this.stats
      };
    }
    /** Adds what is missing here. Of two versions of a note, the newer one stays. Nothing is deleted. */
    restore(file) {
      if (!isObject(file) || file.app !== "JAR Auris" || !Array.isArray(file.notes)) throw new Error("This file isn’t a JAR Auris backup.");
      if (file.format !== 1) throw new Error("This backup is from a newer version. Update JAR Auris first.");
      const list = (v) => Array.isArray(v) ? v.filter(isObject) : [];
      const id = (v) => /^[\w-]{1,64}$/.test(v) ? v : crypto_default.randomUUID();
      const added = { notes: 0, dictionary: 0, snippets: 0, history: 0 };
      for (const n of list(file.notes)) {
        const note = { id: id(n.id), text: clean(n.text, 2e5), created: count(n.created) || count(n.at) || this.now(), at: count(n.at) || this.now() };
        if (clean(n.title, 200)) note.title = clean(n.title, 200);
        if (n.pinned === true) note.pinned = true;
        if (count(n.deleted)) note.deleted = n.deleted;
        const at = this.notes.findIndex((e) => e.id === note.id);
        if (at < 0) this.notes.push(note);
        else if (this.notes[at].at < note.at) this.notes[at] = note;
        else continue;
        added.notes++;
      }
      for (const e of list(file.dictionary)) {
        const word = clean(e.word, 80).trim();
        if (!word || this.data.dictionary.some((d) => d.word.toLowerCase() === word.toLowerCase())) continue;
        this.data.dictionary.push({ id: crypto_default.randomUUID(), word, from: (Array.isArray(e.from) ? e.from : []).map((f) => clean(f, 80)).filter(Boolean).slice(0, 10), source: e.source === "learned" ? "learned" : "manual", at: count(e.at) || this.now() });
        added.dictionary++;
      }
      for (const e of list(file.snippets)) {
        const trigger = clean(e.trigger, 80).trim(), text = clean(e.text, 1e4);
        if (!trigger || !text.trim() || this.data.snippets.some((d) => d.trigger.toLowerCase() === trigger.toLowerCase())) continue;
        this.data.snippets.push({ id: crypto_default.randomUUID(), trigger, text, at: count(e.at) || this.now() });
        added.snippets++;
      }
      if (this.settings.retention !== "never") {
        const known = new Set(this.history.map((e) => e.id));
        for (const e of list(file.history)) {
          const entry = {
            id: id(e.id),
            at: count(e.at),
            ms: count(e.ms),
            app: isObject(e.app) ? { id: clean(e.app.id, 200), name: clean(e.app.name, 200) } : null,
            category: clean(e.category, 20) || "other",
            status: "ok",
            text: clean(e.text, 1e5),
            raw: clean(e.raw, 1e5),
            words: count(e.words),
            language: clean(e.language, 20),
            backend: clean(e.backend, 40),
            latencyMs: count(e.latencyMs)
          };
          if (!entry.at || !entry.text || known.has(entry.id)) continue;
          this.history.push(entry);
          added.history++;
        }
        this.history.sort((a, b) => b.at - a.at);
        this.history.splice(MAX_HISTORY);
        this._write("history", this.history);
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
      for (const key of ["words", "ms", "fixes", "requests", "audioMs", "latencyMs"]) s[key] = count(from[key]);
      s.backends = counts(from.backends);
      s.days = {};
      for (const [day, d] of Object.entries(isObject(from.days) ? from.days : {})) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isObject(d)) continue;
        s.days[day] = { words: count(d.words), ms: count(d.ms), count: count(d.count), fixes: count(d.fixes), apps: counts(d.apps), categories: counts(d.categories) };
      }
      this._write("stats", s);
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
    /** Applies the retention setting and empties the trash. */
    prune() {
      const old = this.now() - TRASH_DAYS * DAY3;
      if (this.notes.some((n) => n.deleted < old)) {
        this.notes = this.notes.filter((n) => !(n.deleted < old));
        this._saveNotes();
      }
      const { retention } = this.settings;
      const cutoff = retention === "never" ? Infinity : retention === "24h" ? this.now() - DAY3 : -Infinity;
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
    /** What is left of the account's minutes, as the service last said. */
    setAllowance({ limitSeconds, usedSeconds, remainingSeconds }) {
      this.stats.allowance = Number.isFinite(limitSeconds) ? { limitSeconds, usedSeconds, remainingSeconds, at: this.now() } : null;
      this._write("stats", this.stats);
    }
    countRequest({ backend, audioMs, latencyMs, allowance }) {
      const s = this.stats;
      if (allowance) s.allowance = Number.isFinite(allowance.limitSeconds) ? { ...allowance, at: this.now() } : null;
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
        run = prev !== null && Math.round((noon - prev) / DAY3) === 1 ? run + 1 : 1;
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
  var DAY4 = 24 * 60 * 60 * 1e3;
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
    /** The keyboard has no notes, and leaves older ones in voice.json for the app to move. */
    _loadNotes() {
      this.notes = [];
    }
    _write(name, value) {
      if (name === "voice") super._write(name, value);
    }
    /** The app may have saved something since. The keyboard only ever changes the style. */
    _save() {
      const now = readJson(this._file("voice"), {});
      this._write("voice", { ...now, settings: { ...now.settings, styles: this.settings.styles } });
    }
    /** The app removes recordings and old texts. The keyboard only shortens notes it can still reach. */
    prune() {
      if (this.settings.retention === "forever") return;
      const cutoff = this.settings.retention === "24h" ? this.now() - DAY4 : Infinity;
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
  function createCore({ role, platform, device, version, baseUrl = PRODUCTION_COORDINATOR, accountUrl }) {
    const store = new (role === "keyboard" ? KeyboardStore : AppStore)("voice");
    const secrets = () => {
      const kept = host_default.getKey();
      return kept.startsWith("{") ? JSON.parse(kept) : { key: kept, session: "" };
    };
    const keep = (part) => {
      const all = { ...secrets(), ...part };
      host_default.setKey(all.session ? JSON.stringify(all) : all.key);
    };
    const secret = { get: () => secrets().key, set: async (key) => keep({ key }) };
    const session = new AccountSession({ secret: { get: () => secrets().session, set: async (value) => keep({ session: value }) }, fetchImpl: fetch, ...accountUrl ? { url: accountUrl } : {} });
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
      signedIn: () => Boolean(secret.get()),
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
      notes: store.notes,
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
      session,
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
      models: attempt(calls.models),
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
      dashboard: attempt((arg) => calls.dashboard(arg)),
      addWords: attempt(calls.addWords),
      copy: attempt(calls.copy),
      exportNote: attempt(calls.exportNote),
      exportNotes: attempt(calls.exportNotes),
      backup: attempt(calls.backup),
      restore: attempt(calls.restore),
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
