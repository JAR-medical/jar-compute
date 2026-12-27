(() => {
  // mobile/ui/bridge.js
  var CALLS = ["state", "history", "status", "models", "settings", "signIn", "useKey", "signOut", "save", "remove", "entry", "clearHistory", "export", "dashboard", "addWords", "copy", "exportNote", "exportNotes", "backup", "restore", "permission", "refresh", "dictate", "openPortal", "answer"];
  var listeners = {};
  var waiting = /* @__PURE__ */ new Map();
  var lastId = 0;
  function call(name, arg = {}) {
    return new Promise((resolve) => {
      waiting.set(++lastId, resolve);
      const json = JSON.stringify(arg);
      const ios2 = window.webkit?.messageHandlers?.jar;
      if (ios2) ios2.postMessage({ id: lastId, name, json });
      else window.JarPhone.call(lastId, name, json);
    });
  }
  window.jarVoice = {
    ...Object.fromEntries(CALLS.map((name) => [name, (arg) => call(name, arg)])),
    on(event, fn) {
      (listeners[event] ??= /* @__PURE__ */ new Set()).add(fn);
      return () => listeners[event].delete(fn);
    }
  };
  window.jarCompute = { openPortal: (section) => call("openPortal", { section }) };
  window.JarPage = {
    reply({ id, value }) {
      waiting.get(id)?.(value);
      waiting.delete(id);
    },
    event({ event, value }) {
      for (const fn of listeners[event] || []) fn(value);
    }
  };

  // app/voice/conditions.mjs
  var CONDITIONS = 1;
  var accepted = (settings2) => settings2.conditions?.version === CONDITIONS;

  // app/voice/speech.mjs
  var MODELS = [
    { id: "jar-hypo", name: "JAR hypo", text: "Default model for German. Uses your included minutes first, then your credits." },
    { id: "general", name: "General model", text: "Your included minutes first, then your credits. Understands many languages." },
    { id: "jar-hyper", name: "JAR hyper", centsPerHour: 39, text: "Our largest model, for German. Paid with your credits." }
  ];
  var MODEL_LANGUAGES = ["de"];
  var modelOf = (id) => MODELS.find((m) => m.id === id) || MODELS[0];
  var isChosen = (id) => Boolean(modelOf(id).centsPerHour);
  var isGermanOnly = (id) => ["jar-hypo", "jar-hyper"].includes(modelOf(id).id);
  var modelLanguage = ({ modelLanguage: chosen, languages: languages2 }) => MODEL_LANGUAGES.find((l) => l === chosen) || languages2.find((l) => MODEL_LANGUAGES.includes(l)) || MODEL_LANGUAGES[0];
  var PLAN_CENTS_PER_HOUR = 19;
  var centsOf = (seconds) => (seconds || 0) * PLAN_CENTS_PER_HOUR / 3600;
  var credits = (cents) => (cents / 10).toLocaleString("en-US", { maximumFractionDigits: cents < 100 ? 2 : 1 });
  var money = (cents) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "EUR" });
  function creditUse(services) {
    if (!Array.isArray(services) || !services.length) return "";
    const general = services.includes("compute") || services.includes("l4"), api = services.includes("eu");
    if (general && api) return "";
    return general ? "dictation with JAR hypo and the general model" : api ? "the paid speech models and your own applications" : "";
  }

  // app/voice/text.mjs
  var L = "(?<![\\p{L}\\p{N}])";
  var R = "(?![\\p{L}\\p{N}])";
  var escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  var upperFirst = (s) => s.replace(new RegExp("^(\\P{L}*)(\\p{Ll})", "u"), (_, a, b) => a + b.toUpperCase());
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
    const words2 = (FILLERS[lang] || FILLERS.any).join("|");
    const re = new RegExp(`(,?)([ \\t]*)${L}(?:${words2})${R}(\\.{3}|…|,)?([ \\t]*)`, "giu");
    let removed = 0;
    const out = text.replace(re, (_m, pre, _s1, post, _s2, offset) => {
      removed++;
      const before2 = text.slice(0, offset).trimEnd();
      const after = text.slice(offset + _m.length);
      const startsSentence = !before2 || /[.!?…:\n]$/u.test(before2);
      if (startsSentence) return before2 ? " " : "";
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
    return out.replace(/^\n/, "").replace(/^([•☐] )([^\n]*)$/gmu, (_, mark, words2) => mark + upperFirst(/[.!?…].*\S/u.test(words2) ? words2 : words2.replace(/\.$/u, "")));
  }
  function applyLayoutCommands(text) {
    return applyListCommands(text.replace(PARAGRAPH, "\n\n").replace(LINE, "\n").replace(/[ \t]*\n[ \t]*/g, "\n").replace(new RegExp("\\n+(\\p{Ll})", "gu"), (m, c) => m.slice(0, -1) + c.toUpperCase()));
  }
  var GREETING = new RegExp("(^|[.!?\\n]\\s*)(hey|hi|hello|yeah|yep|ok|okay|so|well|hallo|servus|moin|ja|nein|also|na)( \\p{L}+)?,\\s+", "giu");
  function applyStyle(text, style2) {
    if (!text) return text;
    let out = text;
    if (style2 === "casual" || style2 === "very_casual") {
      out = out.replace(GREETING, (_m, a, b, c) => `${a}${b}${c || ""} `).replace(/(?<![.…])\.(?=\s*$)/u, "");
      if (style2 === "very_casual") {
        out = out.replace(new RegExp("\\p{L}[\\p{L}\\p{N}'’-]*", "gu"), (w) => new RegExp("\\p{Lu}.*\\p{Lu}", "u").test(w) ? w : w.toLowerCase());
      }
      return out;
    }
    if (style2 === "excited") out = out.replace(/(?<![.…])\.(?=\s*$)/u, "!");
    out = upperFirst(out);
    if (countWords(out) > 3 && /[\p{L}\p{N}]$/u.test(out) && !LIST_LINE.test(out)) out += style2 === "excited" ? "!" : ".";
    return out;
  }
  function wordsPattern(phrase) {
    return phrase.trim().split(/\s+/).map(escapeRe).join("[\\s-]+");
  }
  var sameForm = (s) => String(s).toLowerCase().replace(/[\s-]+/g, " ").trim();
  var TERM = new RegExp(".\\p{Lu}|\\d", "u");
  function applyDictionary(text, dictionary2) {
    const words2 = /* @__PURE__ */ new Map();
    for (const { word: raw, from = [], source } of dictionary2) {
      const word = String(raw || "").trim();
      if (!word) continue;
      const forms = source === "learned" && !TERM.test(word) ? from : [word, ...from];
      for (const form of forms.map(sameForm)) if (form && !words2.has(form)) words2.set(form, word);
    }
    if (!words2.size) return { text, fixes: 0 };
    let fixes = 0;
    const longestFirst = [...words2.keys()].sort((a, b) => b.length - a.length).map(wordsPattern).join("|");
    const out = text.replace(new RegExp(`${L}(?:${longestFirst})${R}`, "giu"), (hit) => {
      const word = words2.get(sameForm(hit)) ?? hit;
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
  function applySnippets(text, snippets2, fill) {
    const list = snippets2.filter((s) => String(s.trigger || "").trim() && s.text).sort((a, b) => b.trigger.length - a.trigger.length);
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
  function processTranscript(raw, {
    language = "",
    dictionary: dictionary2 = [],
    snippets: snippets2 = [],
    style: style2 = "formal",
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
    text = applyStyle(text.replace(/^[ \t]+|[ \t]+$/g, ""), style2);
    const d = applyDictionary(text, dictionary2);
    fixes += d.fixes;
    const s = applySnippets(d.text, snippets2, (inserted) => fillIn(inserted, languageCode(language), now));
    const out = /\S/.test(s.text) ? s.text : "";
    return { text: out, words: countWords(out), fixes, snippets: s.used, pressEnter };
  }
  var CALENDAR = new RegExp("^(?:\\p{L}+(?:day|tag)|mittwoch|januar|january|februar|february|märz|march|april|mai|may|juni|june|juli|july|august|september|oktober|october|november|dezember|december)$", "iu");

  // app/voice/usage.mjs
  var DAY = 24 * 60 * 60 * 1e3;
  var isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
  function usageRows({ dictation, usage }) {
    return [
      ...(dictation?.days || []).map((d) => ({ ...d, source: "dictation", name: "" })),
      ...usage?.map((r) => ({ day: r.day, source: r.api_key_id || "playground", name: "", requests: r.request_count, seconds: r.audio_seconds, errors: r.error_count })) || dictation?.usage || []
    ];
  }
  var sourceName = ({ source, name }, keys) => ({ dictation: "JAR Auris", playground: "Playground" })[source] || keys?.find((k) => k.id === source)?.name || name || "Deleted key";
  var localUsage = (days) => ({ days: Object.entries(days).map(([day, d]) => ({ day, requests: d.count, seconds: d.ms / 1e3, errors: 0 })) });
  function total(rows) {
    const sum = { requests: 0, seconds: 0, errors: 0 };
    for (const r of rows) for (const key2 of Object.keys(sum)) sum[key2] += r[key2];
    return sum;
  }
  function periods(rows, days, now = Date.now()) {
    const start2 = isoDay(now - (days - 1) * DAY), before2 = isoDay(now - (2 * days - 1) * DAY);
    return { current: rows.filter((r) => r.day >= start2), previous: rows.filter((r) => r.day >= before2 && r.day < start2) };
  }
  function buckets(rows, days, now = Date.now()) {
    const size = days > 45 ? 7 : 1;
    const list = Array.from({ length: Math.floor(days / size) }, (_, i, n = Math.floor(days / size)) => ({
      from: isoDay(now - ((n - i) * size - 1) * DAY),
      to: isoDay(now - (n - i - 1) * size * DAY),
      seconds: 0,
      requests: 0,
      errors: 0
    }));
    for (const r of rows) {
      const entry = list.find((b) => r.day >= b.from && r.day <= b.to);
      if (!entry) continue;
      entry.seconds += r.seconds;
      entry.requests += r.requests;
      entry.errors += r.errors;
    }
    return list;
  }
  var change = (now, before2) => before2 > 0 ? (now - before2) / before2 : null;

  // app/renderer/ui.js
  var $ = (id) => document.getElementById(id);
  var voice = window.jarVoice;
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key2, value] of Object.entries(props || {})) {
      if (value === void 0 || value === null || value === false || key2 === "value") continue;
      if (key2 === "class") el.className = value;
      else if (key2.startsWith("on")) el.addEventListener(key2.slice(2), value);
      else el.setAttribute(key2, value === true ? "" : value);
    }
    el.append(...children.flat(Infinity).filter((c) => c !== void 0 && c !== null && c !== false));
    if (props?.value !== void 0 && props.value !== null) el.value = props.value;
    return el;
  }
  var ICONS = {
    home: "M4 11.2 12 4l8 7.2M6 9.6V20h4.2v-5.4h3.6V20H18V9.6",
    insights: "M5 20v-7M12 20V5M19 20V10",
    dictionary: "M6.5 3.5H19v14H6.5a2 2 0 0 0-2 2v-14a2 2 0 0 1 2-2zM4.5 19.5a2 2 0 0 0 2 1.5H19v-3.5",
    snippets: "M9 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12",
    style: "M2.5 18 7.5 6l5 12M4.3 14h6.4M21 18v-7M21 14.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
    notes: "M6 3.5h12A1.5 1.5 0 0 1 19.5 5v9L13.5 20.5H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5zM13.5 20.5V14h6M8.5 8.5h7M8.5 12h3",
    dashboard: "M4 4h7v9H4zM13.5 4H20v5h-6.5zM13.5 11.5H20V20h-6.5zM4 15.5h7V20H4z",
    key: "M12.5 8.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM11.4 11.4 20 20M16.4 16.4l2.4-2.4",
    pin: "M9 4h6l-.7 5.5 3.2 3V14h-11v-1.5l3.2-3zM12 14v6",
    checklist: "M4 6.5l1.6 1.6L8.5 5M4 16l1.6 1.6 2.9-3.1M12 7h8M12 16.5h8",
    bullets: "M5 6.5h.01M5 12h.01M5 17.5h.01M9.5 6.5H20M9.5 12H20M9.5 17.5H20",
    file: "M6.5 3.5h7l4.5 4.5v12.5H6.5zM13.5 3.5V8H18",
    import: "M12 4v10.5M7.8 10.5 12 14.7l4.2-4.2M4.5 15.5v4h15v-4",
    export: "M12 14.7V4M7.8 8.2 12 4l4.2 4.2M4.5 15.5v4h15v-4",
    calendar: "M4.5 6h15v14h-15zM4.5 10.5h15M8.5 3.5V7M15.5 3.5V7",
    audio: "M4 10v4M8 7v10M12 4v16M16 8v8M20 10.5v3",
    stop: "M7 7h10v10H7z",
    compute: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
    settings: "M4 7h8.8M17.2 7H20M4 17h2.8M11.2 17H20M17.2 7a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0zM11.2 17a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0z",
    help: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM9.6 9.5a2.5 2.5 0 1 1 3.7 2.2c-.9.5-1.3 1-1.3 1.9M12 16.7v.1",
    copy: "M9 9h10v11H9zM5 15V4h10",
    edit: "M4 20l1-4L16.5 4.5l3 3L8 19zM14 7l3 3",
    trash: "M4 7h16M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10 11v5M14 11v5",
    original: "M9 6 4.5 10.5 9 15M4.5 10.5H15a4.5 4.5 0 0 1 0 9h-3",
    search: "M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0zM16 16l4.5 4.5",
    close: "M6 6l12 12M18 6 6 18",
    check: "M5 12.5l4.5 4.5L19 7.5",
    mic: "M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 0 0-7 0v5A3.5 3.5 0 0 0 12 15zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3",
    retry: "M19.5 12a7.5 7.5 0 1 1-2.2-5.3L20 9.4M20 4.5v4.9h-4.9",
    plus: "M12 5v14M5 12h14",
    flame: "M12 3c.5 3.5 5.5 5.5 5.5 10.5a5.5 5.5 0 0 1-11 0c0-2 1-3.2 2-4.2.3 1.5 1 2.2 1.8 2.5C10 8.5 10.5 5.5 12 3z",
    words: "M5 6h14M5 11h14M5 16h9",
    speed: "M4.7 17.5a8.5 8.5 0 1 1 14.6 0M12 14l4-4.5",
    alert: "M12 4 2.8 20h18.4zM12 10v4.5M12 17.2v.1",
    account: "M15.5 8.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM5 20c.6-3.6 3.5-5.5 7-5.5s6.4 1.9 7 5.5",
    lock: "M6.5 11h11v9h-11zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
    system: "M3.5 5h17v11h-17zM9 20h6M12 16v4",
    float: "M4 5h16v14H4zM12 12h5v4h-5z",
    external: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
    more: "M4.6 12h.8M11.6 12h.8M18.6 12h.8",
    back: "M14.5 5.5 8 12l6.5 6.5",
    keyboard: "M3 6.5h18v11H3zM7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8 14h8"
  };
  function icon(name, size = 18) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", size);
    svg.setAttribute("height", size);
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("icon");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
    return svg;
  }
  var iconButton = (name, label, onclick, extra = {}) => h("button", { type: "button", class: "icon-btn", title: label, "aria-label": label, onclick, ...extra }, icon(name, 17));
  function toggle(label, checked, onchange) {
    return h("button", {
      type: "button",
      role: "switch",
      class: "switch",
      "aria-checked": String(Boolean(checked)),
      "aria-label": label,
      onclick: (e) => {
        const next2 = e.currentTarget.getAttribute("aria-checked") !== "true";
        e.currentTarget.setAttribute("aria-checked", String(next2));
        onchange(next2);
      }
    }, h("i"));
  }
  var toastTimer = 0;
  var hideToast = () => {
    $("toast").className = "toast";
  };
  function toast(text, { error = false, action = null } = {}) {
    const box = $("toast");
    const hide = hideToast;
    box.popover = "manual";
    if (box.showPopover) {
      if (box.matches(":popover-open")) box.hidePopover();
      box.showPopover();
    }
    box.replaceChildren(text, action ? h("button", { type: "button", onclick: () => {
      hide();
      action[1]();
    } }, action[0]) : "");
    box.className = `toast show${error ? " toast--error" : ""}${action ? " toast--action" : ""}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, error || action ? 6e3 : 3e3);
  }
  async function attempt(action, arg, { onError = (m) => toast(m, { error: true }) } = {}) {
    const r = await voice[action](arg);
    if (r?.ok) return r.value ?? true;
    onError(r?.error || "That didn’t work.");
    return null;
  }
  function openDialog(build, { className = "", onclose = () => {
  }, focusFirst = true } = {}) {
    const dialog = h("dialog", { class: `dialog ${className}`, tabindex: "-1" });
    const close = () => dialog.close();
    dialog.append(build(close));
    dialog.addEventListener("close", () => {
      dialog.remove();
      onclose();
    });
    dialog.addEventListener("mousedown", (e) => {
      if (e.target === dialog) close();
    });
    document.body.append(dialog);
    dialog.showModal();
    if (!focusFirst) dialog.focus();
    return dialog;
  }
  var lastMenu = { anchor: null, closed: 0 };
  function openMenu(anchor, items2) {
    if (["ios", "android"].includes(document.body.dataset.platform)) return actionSheet(items2.filter(Boolean));
    if (lastMenu.anchor === anchor && Date.now() - lastMenu.closed < 250) return void 0;
    const menu = h("div", { class: "menu", role: "menu", popover: "auto" }, items2.map((item) => item ? h(
      "button",
      { type: "button", role: item[3] && "checked" in item[3] ? "menuitemradio" : "menuitem", "aria-checked": item[3] && "checked" in item[3] ? String(item[3].checked) : null, class: item[3]?.danger ? "danger" : "", onclick: () => {
        menu.hidePopover();
        item[2]();
      } },
      icon(item[0], 17),
      h("span", {}, item[1]),
      item[3]?.checked && icon("check", 15)
    ) : h("hr")));
    const buttons = [...menu.querySelectorAll("button")];
    menu.addEventListener("keydown", (e) => {
      const step2 = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (!step2) return;
      e.preventDefault();
      buttons.at((buttons.indexOf(document.activeElement) + step2) % buttons.length).focus();
    });
    menu.addEventListener("toggle", (e) => {
      if (e.newState !== "closed") return;
      lastMenu = { anchor, closed: Date.now() };
      menu.remove();
    });
    (anchor.closest("dialog") || document.body).append(menu);
    menu.showPopover();
    const a = anchor.getBoundingClientRect(), m = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(innerWidth - m.width - 8, a.left + m.width > innerWidth - 8 ? a.right - m.width : a.left))}px`;
    menu.style.top = `${a.bottom + 5 + m.height > innerHeight - 8 ? Math.max(8, a.top - m.height - 5) : a.bottom + 5}px`;
    buttons[0]?.focus({ focusVisible: false });
    return void 0;
  }
  var pickFile = (accept) => new Promise((resolve) => {
    const input = h("input", { type: "file", accept, hidden: true });
    const done = () => {
      resolve(input.files[0] || null);
      input.remove();
    };
    input.addEventListener("change", done);
    input.addEventListener("cancel", done);
    document.body.append(input);
    input.click();
  });
  function actionSheet(actions) {
    openDialog((close) => h("div", { class: "dialog-body" }, actions.map(([name, label, run, { danger = false, checked = false } = {}]) => h("button", { type: "button", class: `nav-item${danger ? " danger" : ""}`, onclick: () => {
      close();
      run();
    } }, icon(name, 20), label, checked && icon("check", 18)))), { className: "dialog--actions", focusFirst: false });
  }
  function confirmDialog({ title, text, confirm, danger = false }) {
    return new Promise((resolve) => {
      let answer = false;
      openDialog(
        (close) => h(
          "div",
          { class: "dialog-body" },
          h("h2", {}, title),
          h("p", { class: "soft" }, text),
          h(
            "div",
            { class: "dialog-actions" },
            h("button", { type: "button", class: "btn", autofocus: true, onclick: close }, "Cancel"),
            h("button", { type: "button", class: `btn ${danger ? "btn-danger" : "btn-dark"}`, onclick: () => {
              answer = true;
              close();
            } }, confirm)
          )
        ),
        { onclose: () => resolve(answer) }
      );
    });
  }
  function formDialog({ title, fields, submit, save: save2 }) {
    openDialog((close) => h(
      "form",
      {
        class: "dialog-body",
        onsubmit: async (e) => {
          e.preventDefault();
          const values = Object.fromEntries(new FormData(e.currentTarget));
          if (await save2(values) !== false) close();
        }
      },
      h("h2", {}, title),
      fields,
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
        h("button", { type: "submit", class: "btn btn-dark" }, submit)
      )
    ));
  }
  var field = (label, control, hint) => h("label", { class: "field" }, h("span", {}, label), control, hint && h("small", {}, hint));
  var number = (n) => Math.round(n).toLocaleString("en-US");
  var plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
  var time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  function dayLabel(ms) {
    const day = new Date(ms).setHours(0, 0, 0, 0);
    const today = (/* @__PURE__ */ new Date()).setHours(0, 0, 0, 0);
    const diff = Math.round((today - day) / 864e5);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    return new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  }

  // app/renderer/charts.js
  var tile = (label, value, note, unit) => h("div", { class: "tile" }, h("span", {}, label), h("strong", {}, value, unit && h("small", {}, unit)), h("em", {}, note));
  var block = (title, action, ...content) => h("section", { class: "block" }, h("div", { class: "block-head" }, h("h2", {}, title), action), content);
  var chartOrTable = (asTable2, flip) => h("button", { type: "button", class: "btn btn-text small", onclick: flip }, asTable2 ? "Show chart" : "Show table");
  function duration(ms) {
    const min = Math.round(ms / 6e4);
    if (min < 1) return ms > 0 ? "< 1 min" : "0 min";
    return min < 60 ? `${number(min)} min` : `${number(Math.floor(min / 60))} h ${min % 60} min`;
  }
  function niceMax(v, least = 10) {
    if (v <= least) return least;
    const step2 = 10 ** Math.floor(Math.log10(v));
    return [1, 2, 4, 5, 10].map((m) => m * step2).find((m) => m >= v);
  }
  var tip = null;
  var hiding = 0;
  function hideTip() {
    clearTimeout(hiding);
    tip?.remove();
    tip = null;
  }
  function showTip(el, title, lines) {
    hideTip();
    tip = h("div", { class: "tip", role: "status" }, lines.map(([value, text, key2]) => h("b", {}, key2 && h("i", { class: key2 }), value, text && h("small", {}, text))), h("span", {}, title));
    document.body.append(tip);
    const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2))}px`;
    tip.style.top = `${Math.max(8, r.top - t.height - 7)}px`;
  }
  function hover(el, title, ...lines) {
    const show = () => showTip(el, title, lines);
    el.addEventListener("pointerenter", show);
    el.addEventListener("focus", show);
    el.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "touch") hiding = setTimeout(hideTip, 1800);
      else hideTip();
    });
    el.addEventListener("blur", hideTip);
    return el;
  }
  function columns(points, series, { label, format = number, least } = {}) {
    const color = (n) => series[n].color || `chart-${n + 1}`;
    const totals = points.map((p) => p.values.reduce((a, b) => a + b, 0));
    const max = niceMax(Math.max(0, ...totals), least);
    const bars = h("div", { class: "bars" }, points.map((p, i) => {
      const stack = h("div", { class: "stack" }, series.map((_, s) => {
        const part = h("i", { class: color(s) });
        part.style.flexGrow = p.values[s] / totals[i] * 100 || 0;
        part.hidden = !p.values[s];
        return part;
      }).reverse());
      stack.style.height = totals[i] ? `max(3px, ${totals[i] / max * 100}%)` : "0";
      return hover(h("div", { tabindex: "-1" }, stack), p.title, ...series.map((s, n) => [s.unit(p.values[n]), series.length > 1 && s.name, series.length > 1 && color(n)]));
    }));
    const chart = h(
      "div",
      {
        class: "columns",
        role: "group",
        tabindex: "0",
        "aria-label": `${label}. Use the arrow keys to read the values.`,
        onkeydown: (e) => {
          const step2 = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
          if (!step2) return;
          e.preventDefault();
          const at2 = [...bars.children].indexOf(document.activeElement);
          bars.children[at2 < 0 ? points.length - 1 : Math.max(0, Math.min(points.length - 1, at2 + step2))].focus();
        }
      },
      [0, 0.5, 1].map((f) => {
        const line = h("div", { class: "grid" }, h("b", {}, format(max * f)));
        line.style.bottom = `${f * 100}%`;
        return line;
      }),
      bars
    );
    const last = points.length - 1;
    const marks = [.../* @__PURE__ */ new Set([0, Math.round(last / 3), Math.round(last * 2 / 3), last])];
    return [
      series.length > 1 && h("div", { class: "legend" }, series.map((s, n) => h("span", {}, h("i", { class: color(n) }), s.name))),
      chart,
      h("div", { class: "x-axis" }, marks.map((i) => h("span", {}, points[i].axis)))
    ].filter(Boolean);
  }
  var dataTable = (head, rows) => h("div", { class: "table-scroll" }, h(
    "table",
    {},
    h("thead", {}, h("tr", {}, head.map((t) => h("th", {}, t)))),
    h("tbody", {}, rows.map((r) => h("tr", {}, r.map((v) => h("td", {}, v)))))
  ));
  function ranked(entries, { format = number, most = 6, nothing = "Nothing yet." } = {}) {
    const top = entries.sort((a, b) => b[1] - a[1]).slice(0, most);
    if (!top.length) return h("p", { class: "muted" }, nothing);
    return h("div", { class: "rank" }, top.map(([name, value, color = "chart-1"]) => {
      const bar = h("i", { class: color });
      bar.style.width = `${value / top[0][1] * 100}%`;
      return h("div", {}, h("span", { title: name }, name), h("b", {}, format(value)), bar);
    }));
  }
  function meter(used, all, label) {
    const share = all > 0 ? Math.min(1, used / all) : 1;
    const bar = h("i", { class: share >= 1 ? "full" : share >= 0.8 ? "high" : "" });
    bar.style.width = `${share > 0 ? Math.max(2, share * 100) : 0}%`;
    return h("div", { class: "meter", role: "meter", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(share * 100) }, bar);
  }
  var words = (n) => plural(n, "word");

  // app/renderer/settings-parts.js
  var setting = (title, text, ...end) => h("div", { class: "setting" }, h("div", {}, h("strong", {}, title), text && h("small", {}, text)), h("div", { class: "end" }, end));
  var group = (...rows) => h("div", { class: "group" }, rows);
  var versionName = (from) => `Version ${from.version.split(".")[0]} (${from.version})`;
  var save = (patch) => attempt("settings", patch);
  var switchFor = (from, key2, title, text) => setting(title, text, toggle(title, from.settings[key2], (on) => save({ [key2]: on })));
  var onPhone = (from) => from.platform === "ios" || from.platform === "android";
  var device = (from) => onPhone(from) ? "device" : "computer";
  var textSettings = (from) => [
    h("h4", {}, "Text"),
    group(
      switchFor(from, "removeFillers", "Remove filler words", "Such as um, uh, äh and ähm."),
      switchFor(from, "layoutCommands", "Spoken line breaks and lists", "Say “new line”, “new paragraph”, “bullet point” or “checkbox”."),
      switchFor(from, "pressEnterCommand", "Spoken Enter key", "End with “press enter” to send a message."),
      switchFor(from, "trailingSpace", "Add a space at the end", "So the next dictation doesn’t stick to the last word."),
      switchFor(from, "autoLearn", "Learn from corrections", "Names you correct on Home are added to your dictionary."),
      from.sharedClipboard && switchFor(from, "restoreClipboard", "Keep my clipboard", "Puts back what you had copied after inserting text.")
    )
  ];
  var CODES = "en de fr es it pt nl pl tr uk ru ar hr sr bs sl sk cs hu ro bg el sv da no fi et lv lt is cy ca gl eu he fa ur hi bn mr ne ta te kn ml pa gu th vi id ms tl zh ja ko hy ka az kk uz mn sw af mk be sq so am".split(" ");
  var names = new Intl.DisplayNames(["en"], { type: "language" });
  var languageName = (code) => names.of(code) || code;
  function chooseLanguages(from, done = () => {
  }) {
    const chosen = new Set(from.settings.languages);
    const list = h("div", { class: "langs" });
    let q = "";
    const draw2 = () => list.replaceChildren(...CODES.filter((c) => languageName(c).toLowerCase().includes(q)).map((c) => h("button", {
      type: "button",
      "aria-pressed": String(chosen.has(c)),
      onclick: () => {
        if (!chosen.delete(c)) chosen.add(c);
        draw2();
      }
    }, languageName(c), chosen.has(c) && icon("check", 16))));
    draw2();
    openDialog((close) => h(
      "div",
      { class: "dialog-body" },
      h("h2", {}, "Languages you speak"),
      h("p", { class: "soft" }, "Choose only the ones you dictate in. With none selected, the language is detected each time."),
      h("input", { type: "search", class: "input", placeholder: "Search", "aria-label": "Search languages", oninput: (e) => {
        q = e.target.value.toLowerCase();
        draw2();
      } }),
      list,
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { type: "button", class: "btn", onclick: () => {
          chosen.clear();
          draw2();
        } }, "Clear"),
        h("button", { type: "button", class: "btn btn-dark", onclick: async () => {
          await save({ languages: [...chosen] });
          close();
          done();
        } }, "Save")
      )
    ));
  }
  var languageSummary = (codes) => codes.length ? codes.map(languageName).join(", ") : "Detected automatically";
  var price = (model) => `${money(model.centsPerHour)} (${credits(model.centsPerHour)} credits) per hour`;
  function modelSummary(settings2) {
    const model = modelOf(settings2.model);
    if (isChosen(model.id)) return `${model.name}, ${languageName(modelLanguage(settings2))}, ${price(model)}`;
    if (isGermanOnly(model.id)) return `${model.name}, ${languageName(modelLanguage(settings2))}`;
    return model.name;
  }
  function chooseModel(from) {
    let chosen = modelOf(from.settings.model).id;
    let ready = null;
    const list = h("div", { class: "models", role: "group", "aria-label": "Speech model" });
    const spoken = h("div");
    const error = h("p", { class: "error", role: "alert" });
    const state4 = (model) => !isChosen(model.id) || ready?.includes(model.id) ? "" : ready ? "Not available yet" : error.textContent ? "Not known" : "Checking…";
    function draw2() {
      const shown = MODELS.filter((m) => !isChosen(m.id) || ready?.includes(m.id) || m.id === modelOf(from.settings.model).id);
      list.replaceChildren(...shown.map((m) => h("button", {
        type: "button",
        "aria-pressed": String(chosen === m.id),
        disabled: Boolean(state4(m)) && chosen !== m.id,
        onclick: () => {
          chosen = m.id;
          draw2();
        }
      }, h("span", {}, h("strong", {}, m.name), state4(m) && h("span", { class: "tag" }, state4(m)), h("small", {}, m.text), isChosen(m.id) && h("small", {}, price(m))), chosen === m.id && icon("check", 16))));
      spoken.replaceChildren(...isGermanOnly(chosen) ? [h("p", { class: "soft" }, `${modelOf(chosen).name} only understands ${MODEL_LANGUAGES.map(languageName).join(" and ")}. For other languages, use the general model. Your dictionary still corrects words, but isn’t sent along.`)] : []);
    }
    draw2();
    openDialog((close) => h(
      "div",
      { class: "dialog-body" },
      h("h2", {}, "Speech model"),
      h("p", { class: "soft" }, "It turns your voice into text, in dictations and in recordings you open."),
      list,
      spoken,
      error,
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { type: "button", class: "btn", onclick: close }, "Cancel"),
        h("button", { type: "button", class: "btn btn-dark", onclick: async () => {
          if (await save(isGermanOnly(chosen) ? { model: chosen, modelLanguage: modelLanguage(from.settings) } : { model: chosen })) close();
        } }, "Save")
      )
    ));
    void attempt("models", {}, { onError: (m) => {
      error.textContent = m;
    } }).then((ids) => {
      ready = ids;
      draw2();
    });
  }
  var modelSetting = (from) => setting("Speech model", modelSummary(from.settings), h("button", { type: "button", class: "btn", onclick: () => chooseModel(from) }, "Change"));
  function signInForm(done = () => {
  }) {
    const error = h("p", { class: "error", role: "alert" });
    let byKey = false;
    const root = h("div", { class: "sign-in" });
    const finish2 = (r) => {
      if (r?.keys) chooseKey(r.keys);
      else if (r) done();
    };
    const submit = (action, values) => async (e) => {
      e.preventDefault();
      const button3 = e.currentTarget.querySelector("[type=submit]");
      const data = values(new FormData(e.currentTarget));
      button3.disabled = true;
      error.textContent = "";
      const r = await attempt(action, data, { onError: (m) => {
        error.textContent = m;
      } });
      button3.disabled = false;
      finish2(r);
    };
    function chooseKey(keys) {
      error.textContent = keys.length ? "" : "Your plan doesn’t allow an API key for this device. Ask J.A.R. Medical for help.";
      const day = (v) => new Date(v).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
      root.replaceChildren(
        h("p", {}, h("strong", {}, "All API keys of your plan are in use.")),
        h("p", { class: "soft" }, "Choose one that you no longer need. It stops working, and this device gets a new one."),
        h("div", { class: "card keys-list" }, keys.map((k) => h(
          "div",
          { class: "line" },
          h("div", {}, h("strong", {}, k.name || k.prefix), h("small", {}, k.last_used_at ? `Last used ${day(k.last_used_at)}` : `Created ${day(k.created_at)}, not used yet`)),
          h("button", { type: "button", class: "btn", onclick: async (e) => {
            e.currentTarget.disabled = true;
            const r = await attempt("signIn", { replace: k.id }, { onError: (m) => {
              error.textContent = m;
              draw2();
            } });
            finish2(r);
          } }, "Replace")
        ))),
        error,
        h("div", { class: "links" }, h("button", { type: "button", class: "btn btn-text", onclick: () => {
          void voice.cancelLogin?.();
          error.textContent = "";
          draw2();
        } }, "Back"))
      );
    }
    const portal = (hash, text) => h("button", { type: "button", class: "btn btn-text", onclick: () => window.jarCompute.openPortal(hash) }, text);
    function draw2() {
      const swap = h("button", { type: "button", class: "btn btn-text", onclick: () => {
        byKey = !byKey;
        error.textContent = "";
        draw2();
      } }, byKey ? "Sign in with email" : "Use an API key");
      const links = (...items2) => h("div", { class: "links" }, items2);
      const social = (label) => h("button", { type: "button", class: "btn", onclick: async () => {
        error.textContent = "";
        root.replaceChildren(
          h("p", {}, "Finish signing in with " + label + " in your browser."),
          h("button", { type: "button", class: "btn", onclick: () => voice.cancelLogin() }, "Cancel")
        );
        const r = await attempt("signIn", { provider: label.toLowerCase() }, { onError: (m) => {
          error.textContent = m;
        } });
        if (r) finish2(r);
        else draw2();
      } }, "Continue with " + label);
      root.replaceChildren(byKey ? h(
        "form",
        { onsubmit: submit("useKey", (f) => ({ key: f.get("key") })) },
        h(
          "label",
          { class: "field" },
          h("span", {}, "API key"),
          h("input", { class: "input", name: "key", type: "password", autocomplete: "off", required: true, placeholder: "jar_sk_…" }),
          h("small", {}, "Create one in your dashboard at jar-medical.tech.")
        ),
        error,
        h("button", { type: "submit", class: "btn btn-dark" }, "Use this key"),
        links(swap, portal("signin", "Open jar-medical.tech"))
      ) : h(
        "form",
        { onsubmit: submit("signIn", (f) => ({ email: f.get("email"), password: f.get("password") })) },
        voice.cancelLogin && h("div", { class: "row" }, social("Google"), social("GitHub")),
        h("label", { class: "field" }, h("span", {}, "Email"), h("input", { class: "input", name: "email", type: "email", autocomplete: "email", required: true })),
        h("label", { class: "field" }, h("span", {}, "Password"), h("input", { class: "input", name: "password", type: "password", autocomplete: "current-password", required: true })),
        error,
        h("button", { type: "submit", class: "btn btn-dark" }, "Sign in"),
        links(portal("register", "Create account"), portal("forgot", "Forgot password?"), swap)
      ));
    }
    draw2();
    return root;
  }
  function accountSettings(from, openDashboard, ...more) {
    const { account: account2 } = from;
    if (!account2) return [h("p", { class: "soft" }, "Sign in with your jar-medical.tech account. The app creates its own API key and doesn’t keep your password."), signInForm(() => toast("Signed in"))];
    const status = h("small", {}, "Checking the connection…");
    void voice.status().then((s) => {
      status.textContent = s.online ? `Service reachable (${s.pingMs} ms)` : "Service not reachable right now";
    });
    return [
      group(
        setting(
          account2.email || "Connected with an API key",
          `Key ${account2.prefix}…, ${from.keySaved ? from.platform === "darwin" ? "stored locally on this Mac" : "stored in your system’s keychain" : "kept until you quit, because this system has no keychain"}`,
          h("button", { type: "button", class: "btn", onclick: () => voice.signOut() }, "Sign out")
        ),
        h("div", { class: "setting" }, h("div", {}, h("strong", {}, "Transcription service"), status)),
        setting("Dashboard", "Your usage, your API keys and your plan", h("button", { type: "button", class: "btn", onclick: openDashboard }, "Open"))
      ),
      ...more
    ];
  }
  var website = (page, label) => h("button", { type: "button", class: "btn btn-text", onclick: () => window.jarCompute.openPortal(page) }, label);
  function conditionsStep(from, redraw) {
    let managing = false;
    let share = from.settings.conditions ? from.settings.shareRecordings : true;
    const line = (name, title, text) => h("div", { class: "ob-check" }, icon(name, 22), h("div", {}, h("strong", {}, title), h("span", { class: "soft small" }, text)));
    const button3 = (style2, label, onclick) => h("button", { type: "button", class: `btn ${style2}`, onclick }, label);
    const show = (on) => {
      managing = on;
      redraw();
    };
    const terms = (label) => [
      h("p", { class: "soft small ob-terms" }, `With “${label}” you accept the terms of use and confirm that you have read the privacy policy.`),
      h("div", { class: "row" }, website("terms", "Terms of use"), website("privacy", "Privacy policy"))
    ];
    return {
      name: "Conditions",
      leave: () => save({ conditions: CONDITIONS, shareRecordings: share }),
      foot: (next2) => managing ? [button3("btn-text", "Back", () => show(false)), button3("btn-dark", "Save and accept", next2)] : [button3("btn-quiet", "Manage preferences", () => show(true)), button3("btn-dark", "Yes, accept", next2)],
      body: () => managing ? [
        h("h1", {}, "Your preferences"),
        group(
          setting("Turn speech into text", "Needed for dictation.", h("span", { class: "soft small" }, "Always on")),
          setting(
            "Store my recordings",
            "Recordings from JAR hypo and the general model with their texts, your dictionary words, your name and your email address. They help to improve the recognition, and the team can listen to them.",
            toggle("Store my recordings", share, (on) => {
              share = on;
            })
          )
        ),
        h("p", { class: "soft small ob-terms" }, "You can dictate either way, and change this at any time in Settings."),
        terms("Save and accept")
      ] : [
        h("h1", {}, "Before you dictate"),
        share ? line("lock", "Your recordings are stored", "J.A.R. Medical keeps recordings from JAR hypo and the general model with their texts, your dictionary words, your name and your email address to improve the recognition. The team can listen to them. You can turn this off under “Manage preferences”. Nothing sent to JAR hyper is stored.") : line("lock", "Your recordings are not stored", "You turned this off. You can change it under “Manage preferences”."),
        line("alert", "Nothing confidential", "Don’t dictate patient data or anything else that is confidential. JAR Auris is not a medical device. Only record other people if they agree."),
        terms("Yes, accept")
      ]
    };
  }
  async function changeRetention(from, select) {
    const value = select.value;
    if (value !== "forever" && !await confirmDialog({
      title: value === "never" ? "Turn history off?" : "Keep only 24 hours?",
      text: value === "never" ? "Your existing history is deleted now, and new dictations are not kept." : "Older dictations are deleted now.",
      confirm: "Change and delete",
      danger: true
    })) {
      select.value = from.settings.retention;
      return;
    }
    await save({ retention: value });
  }
  async function restore(from) {
    const file = await pickFile(".json,application/json");
    if (!file) return;
    if (file.size > 6e7) return void toast("This file isn’t a JAR Auris backup.", { error: true });
    const added = await attempt("restore", { text: await file.text() });
    if (!added) return;
    const parts = [[added.notes, "note"], [added.dictionary, "word"], [added.snippets, "snippet"], [added.history, "dictation"]].filter(([n]) => n).map(([n, one]) => plural(n, one));
    toast(parts.length ? `Restored: ${parts.join(", ")}` : `Everything in this backup was already on this ${device(from)}`);
  }
  function privacySettings(from) {
    const keep = h(
      "select",
      { class: "select", "aria-label": "Keep history", onchange: (e) => changeRetention(from, e.target), value: from.settings.retention },
      h("option", { value: "forever" }, "Until I delete it"),
      h("option", { value: "24h" }, "For 24 hours"),
      h("option", { value: "never" }, "Don’t keep it")
    );
    const seesApp = from.platform !== "ios";
    return [
      h("h4", {}, `On this ${device(from)}`),
      group(
        setting("Keep dictation history", "Text only. Recordings are kept only until a failed dictation has worked.", keep),
        setting("Export history", "Saves your dictations as a CSV file.", h("button", { type: "button", class: "btn", onclick: async () => {
          const name = await attempt("export");
          if (typeof name === "string") toast(`Saved ${name}`);
        } }, "Export…")),
        setting(
          "Backup",
          "Notes, dictionary, snippets, history and settings in one file. Your account is not in it. Restoring adds what is missing and deletes nothing.",
          h("button", { type: "button", class: "btn", onclick: () => restore(from) }, "Restore…"),
          h("button", { type: "button", class: "btn", onclick: async () => {
            const name = await attempt("backup");
            if (typeof name === "string") toast(`Saved ${name}`);
          } }, "Save…")
        ),
        setting("Delete history", "Your statistics stay.", h("button", { type: "button", class: "btn btn-text danger", onclick: async () => {
          if (await confirmDialog({ title: "Delete all dictations?", text: `This removes the whole history from this ${device(from)}. It can’t be undone.`, confirm: "Delete all", danger: true })) {
            await voice.clearHistory();
            toast("History deleted");
          }
        } }, "Delete…"))
      ),
      h("h4", {}, "What is sent"),
      group(
        setting("Conditions", accepted(from.settings) ? `Accepted on ${new Date(from.settings.conditions.at).toLocaleDateString("en-US", { dateStyle: "medium" })}` : "Not accepted yet", website("terms", "Terms of use"), website("privacy", "Privacy policy")),
        accepted(from.settings) && switchFor(from, "shareRecordings", "Store my recordings", "Lets J.A.R. Medical store your recordings from JAR hypo and the general model and their texts to improve recognition. Recordings sent while it is off are not stored.")
      ),
      h("p", { class: "soft" }, `Each recording and your dictionary words go over an encrypted connection to the J.A.R. Medical transcription service. Recordings from JAR hypo and the general model are stored only while “Store my recordings” is on. Nothing sent to JAR hyper is stored. To have stored recordings deleted, write to kontakt@jar-medical.tech.${seesApp ? ` The name of the app you dictate into stays on this ${device(from)}.` : ""}`),
      h("p", { class: "soft footnote" }, "Don’t dictate confidential information such as patient data.")
    ];
  }

  // app/renderer/dashboard.js
  var PERIODS = [[7, "7 days"], [30, "30 days"], [90, "90 days"], [180, "6 months"]];
  var PLANS = [
    { id: "free", name: "Free", summary: "For trying things out and school projects.", minutes: 60, keys: 2, rpm: 10 },
    { id: "starter", name: "Starter", summary: "For a first pilot.", minutes: 1e3, keys: 5, rpm: 30 },
    { id: "pro", name: "Pro", summary: "For applications in regular use.", minutes: 5e3, keys: 10, rpm: 60 },
    { id: "organisation", name: "Organisation", summary: "For ambulance services, hospitals and authorities, also on your own hardware.", minutes: null, keys: 25, rpm: 120 }
  ];
  var REQUESTS = { open: "Open", contacted: "Answered", closed: "Closed" };
  var planOf = (id) => PLANS.find((p) => p.id === id) || PLANS[0];
  var minutes = (seconds) => {
    const m = seconds / 60;
    return m > 0 && m < 10 ? m.toFixed(1).replace(/\.0$/, "") : number(m);
  };
  var longDay = (v) => new Date(v).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  var shortDay = (v) => new Date(v).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  var website2 = (page, label) => h("button", { type: "button", class: "btn btn-text", onclick: () => window.jarCompute.openPortal(page) }, label, icon("external", 14));
  function createDashboard(root, shell2) {
    let tab = "overview";
    let days = 30;
    let data = null;
    let loadedAt = 0;
    let loading = 0;
    let asTable2 = false;
    let who = null;
    const body = h("div", { class: "dash" });
    const tabs = h("div", { class: "tabs", role: "tablist" });
    const TABS2 = { overview: ["Overview", overview], keys: ["API keys", keys], plan: ["Plan", plan], account: ["Account", account2] };
    root.append(shell2.head([!shell2.phone && h("button", { type: "button", class: "btn", onclick: () => window.jarCompute.openPortal("dashboard") }, "Open the website", icon("external", 15))].filter(Boolean)), tabs, body);
    async function load() {
      const mine = ++loading;
      body.classList.add("loading");
      const r = await voice.dashboard({ action: "load", days });
      if (mine !== loading) return;
      body.classList.remove("loading");
      loadedAt = Date.now();
      data = r.ok ? r.value : { days, errors: { all: r.error }, signedIn: false };
      draw2();
    }
    async function act(action, arg, done, options) {
      const r = await attempt("dashboard", { action, ...arg }, options);
      if (r === null) return null;
      if (done) toast(done);
      void load();
      return r;
    }
    function draw2() {
      hideTip();
      const { account: signedIn } = shell2.state();
      tabs.hidden = !signedIn;
      tabs.replaceChildren(...Object.entries(TABS2).map(([id, [label]]) => h("button", { type: "button", role: "tab", "aria-selected": String(id === tab), onclick: () => {
        tab = id;
        draw2();
      } }, label)));
      if (!signedIn) {
        body.replaceChildren(h(
          "div",
          { class: "empty" },
          h("strong", {}, "Sign in to see your dashboard"),
          h("p", {}, "Your usage, your API keys and your plan at jar-medical.tech."),
          h("button", { type: "button", class: "btn btn-dark", onclick: shell2.signIn }, "Sign in")
        ));
        return;
      }
      if (!data) return void body.replaceChildren(h("p", { class: "muted" }, "Loading…"));
      body.replaceChildren(...TABS2[tab][1]().flat().filter(Boolean));
    }
    const onlyKey = () => shell2.state().account?.source === "key";
    function askSignIn() {
      const dialog = openDialog((close) => h(
        "div",
        { class: "dialog-body" },
        h("h2", {}, onlyKey() ? "Sign in" : "Sign in again"),
        h("p", { class: "soft" }, onlyKey() ? "This device then uses your account instead of the API key you pasted. Your notes and your history stay." : "JAR Auris needs your sign-in once more to show your keys and your plan. Your notes and your history stay."),
        signInForm(() => {
          close();
          toast("Signed in");
          void load();
        }),
        h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn", onclick: close }, "Cancel"))
      ), { onclose: () => void voice.cancelLogin?.() });
      return dialog;
    }
    const needsSignIn = () => h(
      "div",
      { class: "notice" },
      icon("account", 20),
      h("div", {}, h("strong", {}, onlyKey() ? "Sign in to see more" : "Sign in once more"), h("span", { class: "soft" }, `${onlyKey() ? "With your account" : "Then"} your API keys, your plan and your profile are shown here.`)),
      h("button", { type: "button", class: "btn", onclick: askSignIn }, "Sign in")
    );
    const failed = (text) => h("div", { class: "notice" }, icon("alert", 20), h("div", {}, text), h("button", { type: "button", class: "btn", onclick: load }, "Try again"));
    const missing = (part) => !data.signedIn ? needsSignIn() : failed(data.errors[part] || "This isn’t available right now.");
    const inMinutes = [minutes, "minutes"], inCredits = [(seconds) => credits(centsOf(seconds)), "credits"];
    function allowance(title, used, all, note, [amount, unit] = inCredits) {
      const left = all === null ? null : Math.max(0, all - used);
      return h(
        "section",
        { class: "block allowance" },
        h("div", { class: "block-head" }, h("h2", {}, title)),
        h("p", { class: "left" }, h("strong", {}, amount(left === null ? used : left)), left === null ? ` ${unit} used, no limit` : ` of ${amount(all)} ${unit} left`),
        all !== null && meter(used, all, `${amount(used)} of ${amount(all)} ${unit} used`),
        h("p", { class: "muted small" }, note)
      );
    }
    const SHARED = "Dictation and your API keys share this.";
    const together = () => Boolean(data.dictation?.usage);
    const planCredits = (b, title = `${planOf(b.plan_id).name} plan`) => {
      const used = Math.min(b.used_seconds, b.included_seconds ?? Infinity), what = together() ? SHARED : "For your own applications and the paid speech models.";
      return allowance(title, used, b.included_seconds, b.included_seconds === null ? what : [
        what,
        together() && `${plural(Math.floor((b.included_seconds - used) / 60), "minute")} of speech with the general model.`,
        b.bonus_seconds > 0 && `Plus ${credits(centsOf(b.bonus_seconds))} gifted credits. Your code decides what they pay for.`,
        `Starts again on ${longDay(b.period_end)}.`
      ].filter(Boolean).join(" "));
    };
    const usedUp = (limit) => limit.limitSeconds !== null && limit.remainingSeconds <= 0;
    function overview() {
      const local = !data.dictation && !data.errors.dictation;
      const rows = usageRows({ dictation: data.dictation || (local ? localUsage(shell2.state().insights.days) : null), usage: data.usage });
      const { current: current2, previous } = periods(rows, days);
      const now = total(current2), before2 = total(previous);
      const list = buckets(rows, days);
      const range = (b) => b.from === b.to ? shortDay(b.from) : `${shortDay(b.from)} – ${shortDay(b.to)}`;
      const trend = (a, b) => {
        const c = change(a, b);
        return c === null ? "nothing to compare yet" : `${c >= 0 ? "+" : "−"}${number(Math.abs(c) * 100)}% vs. the ${days} days before`;
      };
      const rate = (t) => t.requests ? t.errors / t.requests : 0;
      const limit = data.dictation?.allowance;
      const flip = () => {
        asTable2 = !asTable2;
        draw2();
      };
      const bySource = /* @__PURE__ */ new Map();
      for (const r of current2) {
        const name = sourceName(r, data.keys);
        bySource.set(name, (bySource.get(name) || 0) + r.seconds);
      }
      return [
        !data.signedIn && needsSignIn(),
        Object.keys(data.errors).length > 0 && data.signedIn && failed([...new Set(Object.values(data.errors))].join(" ")),
        together() ? data.billing ? planCredits(data.billing) : allowance("Your credits", limit.usedSeconds, limit.limitSeconds, usedUp(limit) ? "Your plan is used up. Gifted credits pay for the rest." : SHARED) : h(
          "div",
          { class: "two" },
          limit && allowance("Dictation", limit.usedSeconds, limit.limitSeconds, usedUp(limit) ? "Your free minutes are used up. Dictation now uses your credits." : "Free minutes for the general model, all your devices together.", inMinutes),
          data.billing && planCredits(data.billing, `API, ${planOf(data.billing.plan_id).name} plan`)
        ),
        h(
          "div",
          { class: "filters" },
          h("div", { class: "segments", role: "group", "aria-label": "Period" }, PERIODS.map(([n, label]) => h("button", { type: "button", "aria-pressed": String(n === days), onclick: () => {
            days = n;
            draw2();
            void load();
          } }, label))),
          h("button", { type: "button", class: "btn", disabled: !now.requests, onclick: async () => {
            const name = await attempt("dashboard", { action: "export", days });
            if (typeof name === "string") toast(`Saved ${name}`);
          } }, icon("export", 15), shell2.phone ? "CSV" : "Save as CSV…")
        ),
        h(
          "div",
          { class: "tiles tiles--three" },
          tile("Minutes", minutes(now.seconds), trend(now.seconds, before2.seconds)),
          tile("Requests", number(now.requests), trend(now.requests, before2.requests)),
          tile("Failed", `${(rate(now) * 100).toFixed(rate(now) > 0 && rate(now) < 0.1 ? 1 : 0)}%`, plural(now.errors, "request"))
        ),
        block(
          days > 45 ? "Minutes per week" : "Minutes per day",
          now.requests > 0 && chartOrTable(asTable2, flip),
          !now.requests ? h("p", { class: "muted" }, "Nothing was transcribed in this period.") : asTable2 ? dataTable([days > 45 ? "Week" : "Day", "Minutes", "Requests", "Failed"], [...list].reverse().map((b) => [range(b), minutes(b.seconds), number(b.requests), number(b.errors)])) : columns(
            list.map((b, i) => ({ title: range(b), axis: i === list.length - 1 && days <= 45 ? "Today" : shortDay(b.from), values: [b.seconds / 60] })),
            [{ name: "Minutes", unit: (m) => `${minutes(m * 60)} min` }],
            { label: "Minutes", format: (v) => minutes(v * 60), least: 2 }
          )
        ),
        bySource.size > 1 && block("Where they come from", "", ranked([...bySource], { format: (s) => `${minutes(s)} min`, most: 8 })),
        h("p", { class: "muted small footnote" }, local ? "The dictations are those of this device. " : "", "Only numbers are stored for this, no recordings and no texts. Days are counted in UTC."),
        h("div", { class: "links" }, website2("playground", "Playground"), website2("docs", "API documentation"), website2("support", "Help"))
      ];
    }
    function keys() {
      if (!data.keys) return [missing("keys")];
      const active = data.keys.filter((k) => !k.revoked_at), old = data.keys.filter((k) => k.revoked_at);
      const own = shell2.state().account?.prefix;
      const most = data.billing?.max_keys;
      const row = (k) => h(
        "div",
        { class: "line" },
        h(
          "div",
          {},
          h("strong", {}, k.name || "Key without a name"),
          k.prefix === own && !k.revoked_at && h("span", { class: "tag tag--on" }, "This device"),
          h("small", {}, [`${k.prefix}…`, `created ${longDay(k.created_at)}`, k.revoked_at ? `revoked ${longDay(k.revoked_at)}` : k.last_used_at && `last used ${longDay(k.last_used_at)}`].filter(Boolean).join(" · "))
        ),
        !k.revoked_at && h("button", { type: "button", class: "btn btn-text danger", onclick: () => revoke(k) }, "Revoke")
      );
      return [
        h(
          "div",
          { class: "toolbar" },
          h("p", { class: "soft" }, most ? `${active.length} of ${most} keys in use` : plural(active.length, "key")),
          h("button", { type: "button", class: "btn btn-dark", disabled: most > 0 && active.length >= most, onclick: create }, icon("plus", 15), "New key")
        ),
        active.length ? h("div", { class: "card keys-list" }, active.map(row)) : h("div", { class: "empty" }, h("strong", {}, "No API keys yet"), "Create one for your own application."),
        old.length > 0 && h("details", { class: "more" }, h("summary", {}, `Revoked keys (${old.length})`), h("div", { class: "card keys-list" }, old.slice(0, 50).map(row))),
        h("p", { class: "muted small footnote" }, "With a key, your own application can use the J.A.R. transcription service. Keep it secret, like a password."),
        h("div", { class: "links" }, website2("docs", "API documentation"))
      ];
    }
    function create() {
      formDialog({
        title: "New API key",
        submit: "Create",
        fields: [field("Name", h("input", { class: "input", name: "name", maxlength: 60, required: true, autofocus: true, placeholder: "My application" }), "So you recognise it later.")],
        save: async ({ name }) => {
          const r = await act("createKey", { name });
          if (r) setTimeout(() => showKey(r.key));
          return Boolean(r);
        }
      });
    }
    function showKey(key2) {
      openDialog((close) => h(
        "div",
        { class: "dialog-body" },
        h("h2", {}, "Your new API key"),
        h("p", { class: "soft" }, "Copy it now. It is not shown again."),
        h("code", { class: "secret" }, key2),
        h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn", onclick: close }, "Done"), h("button", { type: "button", class: "btn btn-dark", autofocus: true, onclick: async () => {
          if (await attempt("copy", { text: key2 })) toast("Copied");
        } }, icon("copy", 15), "Copy"))
      ));
    }
    async function revoke(k) {
      const own = k.prefix === shell2.state().account?.prefix;
      if (await confirmDialog({ title: `Revoke “${k.name}”?`, text: own ? "This device uses this key. You will be signed out and can’t dictate until you sign in again." : "Applications that use this key stop working at once. This can’t be undone.", confirm: "Revoke", danger: true })) await act("revokeKey", { id: k.id }, "Key revoked");
    }
    function plan() {
      if (!data.billing) return [missing("billing")];
      const b = data.billing;
      const now = planOf(b.plan_id);
      const asked = data.planRequests || [];
      const code = h("input", { class: "input", name: "code", placeholder: "JAR-XXXX-XXXX-XXXX", "aria-label": "Free code", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", maxlength: 40, required: true });
      const error = h("p", { class: "error", role: "alert" });
      return [
        planCredits(b),
        h("section", { class: "block" }, h("div", { class: "block-head" }, h("h2", {}, "Redeem a free code")), h("form", { class: "row", onsubmit: async (e) => {
          e.preventDefault();
          error.textContent = "";
          const r = await act("redeem", { code: code.value }, null, { onError: (m) => {
            error.textContent = m;
          } });
          const use = r && creditUse(r.services);
          if (r) toast(`${credits(r.cents)} credits worth ${money(r.cents)} added${use ? `, for ${use}` : ""}`);
        } }, code, h("button", { type: "submit", class: "btn btn-dark" }, "Redeem")), error, h("p", { class: "muted small" }, "€1 is 10 credits. Gifted credits are used only after your plan or your free minutes.")),
        h("div", { class: "plans" }, PLANS.map((p) => h(
          "section",
          { class: `plan${p === now ? " plan--now" : ""}` },
          h("strong", {}, p.name),
          h("small", {}, p.summary),
          h("b", {}, p.id === "free" ? "Free of charge" : "Price on request"),
          h("ul", {}, [p.minutes ? `${credits(centsOf(p.minutes * 60))} credits a month (${number(p.minutes)} minutes with the general model)` : "Credits by agreement", plural(p.keys, "API key"), `${p.rpm} requests a minute`].map((t) => h("li", {}, icon("check", 15), t))),
          p === now ? h("button", { type: "button", class: "btn", disabled: true }, "Your plan") : p.id !== "free" && (asked.some((r) => r.plan_id === p.id && r.status === "open") ? h("button", { type: "button", class: "btn", disabled: true }, "Requested") : h("button", { type: "button", class: "btn btn-dark", onclick: () => ask2(p) }, "Request"))
        ))),
        asked.length > 0 && block("Your requests", "", dataTable(["Plan", "Sent", "Status"], asked.map((r) => [planOf(r.plan_id).name, longDay(r.created_at), REQUESTS[r.status] || r.status]))),
        h("p", { class: "muted small footnote" }, together() ? `Beyond the free minutes, the general model costs ${money(PLAN_CENTS_PER_HOUR)} per hour. The plan pays for dictation and for your own applications together.` : "The plan pays for your own applications. The general model has its own free minutes, see Overview.")
      ];
    }
    function ask2(p) {
      formDialog({
        title: `Request the ${p.name} plan`,
        submit: "Send request",
        fields: [
          h("p", { class: "soft" }, `We reply to ${data.profile?.email || data.email}. The request is not binding and costs nothing.`),
          field("Message", h("textarea", { class: "area", name: "message", maxlength: 1e3, placeholder: "What would you like to use speech recognition for?" }), "Optional.")
        ],
        save: async ({ message }) => Boolean(await act("requestPlan", { plan: p.id, message }, "Request sent"))
      });
    }
    function account2() {
      if (!data.profile) return [missing("profile")];
      const p = data.profile;
      return [
        h(
          "form",
          { class: "block", onsubmit: async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            await act("saveProfile", { name: f.get("name"), organization: f.get("organization") }, "Saved");
          } },
          h("div", { class: "block-head" }, h("h2", {}, "Profile")),
          h("p", { class: "soft" }, `Signed in as ${p.email}`),
          field("Name", h("input", { class: "input", name: "name", maxlength: 120, required: true, autocomplete: "name", value: p.full_name || "" })),
          field("Organisation", h("input", { class: "input", name: "organization", maxlength: 120, required: true, autocomplete: "organization", value: p.organization || "" })),
          h("div", { class: "row form-end" }, h("button", { type: "submit", class: "btn btn-dark" }, "Save"))
        ),
        h(
          "section",
          { class: "block" },
          h("div", { class: "block-head" }, h("h2", {}, "More with this account")),
          h("div", { class: "line" }, h("div", {}, h("strong", {}, "Courses and demos"), h("small", {}, data.courses ? `${plural(data.courses, "course")} unlocked` : "Training for partner organisations")), website2("", "Open")),
          h("div", { class: "line" }, h("div", {}, h("strong", {}, "Research"), h("small", {}, "Research projects and their material")), website2("research", "Open")),
          h("div", { class: "line" }, h("div", {}, h("strong", {}, "Password, sign-in methods, deleting the account"), h("small", {}, "You can change these on the website.")), website2("dashboard", "Open"))
        )
      ];
    }
    return {
      update() {
        const { account: now } = shell2.state();
        const key2 = JSON.stringify(now);
        if (key2 !== who) {
          who = key2;
          data = null;
          loadedAt = 0;
          draw2();
        }
        if (now && Date.now() - loadedAt > 6e4) {
          loadedAt = Date.now();
          void load();
        }
      }
    };
  }

  // app/renderer/insights.js
  var key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  var short = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  var CATEGORY = { personal: "Personal messages", work: "Work messages", email: "Email", documents: "Documents and notes", other: "Other apps" };
  var TYPING_WPM = 40;
  function daysBack(n) {
    const today = /* @__PURE__ */ new Date();
    today.setHours(12, 0, 0, 0);
    return Array.from({ length: n }, (_, i) => {
      const d = new Date(today);
      d.setDate(d.getDate() - (n - 1 - i));
      return d;
    });
  }
  function dailyColumns(days) {
    const points = daysBack(30).map((d, i) => ({
      title: d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
      axis: i === 29 ? "Today" : short(d),
      values: [days[key(d)]?.words || 0]
    }));
    return columns(points, [{ unit: words }], { label: "Words per day" });
  }
  var weeksShown = () => innerWidth < 600 ? 20 : innerWidth < 920 ? 34 : 40;
  function calendar(days) {
    const today = /* @__PURE__ */ new Date();
    today.setHours(12, 0, 0, 0);
    const weekday = (today.getDay() + 6) % 7;
    const weeks = weeksShown();
    const range = daysBack((weeks - 1) * 7 + weekday + 1);
    const top = Math.max(1, ...range.map((d) => days[key(d)]?.words || 0));
    const cells = [];
    let month = -1, labelled = -5;
    range.forEach((d, i) => {
      const column = Math.floor(i / 7) + 1;
      if (i % 7 === 0 && d.getMonth() !== month) {
        month = d.getMonth();
        if (column - labelled >= 3 && column < weeks - 1) {
          const label = h("span", {}, d.toLocaleDateString("en-US", { month: "short" }));
          label.style.gridColumn = column;
          cells.push(label);
          labelled = column;
        }
      }
      const count = days[key(d)]?.words || 0;
      const cell = h("i", { class: count ? `lvl${Math.min(4, Math.ceil(count / top * 4))}` : "" });
      cell.style.gridColumn = column;
      cell.style.gridRow = i % 7 + 2;
      cells.push(hover(cell, d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }), [words(count)]));
    });
    return [
      h("div", { class: "calendar", role: "img", "aria-label": `Activity over the last ${weeks} weeks` }, cells),
      h("div", { class: "scale" }, "Less", ["", "lvl1", "lvl2", "lvl3", "lvl4"].map((c) => h("i", { class: c })), "More")
    ];
  }
  var table = (days) => dataTable(["Day", "Words", "Dictations", "Spoken"], Object.keys(days).filter((d) => days[d].count).sort().reverse().map((d) => [
    (/* @__PURE__ */ new Date(`${d}T12:00:00`)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    number(days[d].words),
    number(days[d].count),
    duration(days[d].ms)
  ]));
  var asTable = false;
  var drawn = null;
  window.addEventListener("resize", () => {
    if (drawn && drawn.weeks !== weeksShown()) renderInsights(...drawn.with);
  });
  function renderInsights(root, s, where) {
    hideTip();
    drawn = { weeks: weeksShown(), with: [root, s, where] };
    const saved = Math.max(0, s.words / TYPING_WPM * 6e4 - s.ms);
    const jar = s.backends["jar-compute"] || 0;
    const cloud = s.requests - jar;
    root.replaceChildren(
      where.head || h("header", { class: "page-head" }, h("h1", {}, "Insights")),
      h(
        "div",
        { class: "tiles" },
        tile("Words dictated", number(s.words), `${plural(s.fixes, "automatic correction")}`),
        tile("Speaking speed", s.wpm ? number(s.wpm) : "–", "average, pauses included", "words/min"),
        tile("Current streak", number(s.streak), `longest: ${plural(s.longestStreak, "day")}`, s.streak === 1 ? "day" : "days"),
        tile("Time saved", duration(saved), `compared with typing ${TYPING_WPM} words/min`)
      ),
      block("Words per day", chartOrTable(asTable, () => {
        asTable = !asTable;
        renderInsights(root, s, where);
      }), asTable ? table(s.days) : dailyColumns(s.days)),
      block("Activity", "", calendar(s.days)),
      where.apps ? h(
        "div",
        { class: "two" },
        block("Where you dictate", "", ranked(Object.entries(s.categories).map(([k, v]) => [CATEGORY[k] || k, v]), { nothing: "Nothing dictated yet." })),
        block("Most used apps", "", ranked(Object.entries(s.apps), { nothing: "Nothing dictated yet." }))
      ) : "",
      block("Transcription", "", h(
        "div",
        { class: "tiles" },
        tile("Requests", number(s.requests), `from ${where.device}`),
        tile("Audio sent", duration(s.audioMs), "transcribed speech"),
        tile("Average response", s.requests ? (s.latencyMs / s.requests / 1e3).toFixed(1) : "–", "from sending to text", s.requests ? "s" : ""),
        tile("Transcribed by", s.requests ? `${Math.round(jar / s.requests * 100)}%` : "–", `J.A.R. computers ${number(jar)}, cloud ${number(cloud)}`, s.requests ? "J.A.R." : "")
      ))
    );
  }

  // app/voice/notes.mjs
  var TODO = "☐";
  var DONE = "☑";
  var BULLET = "•";
  var MARK = /^([ \t]*)(☐|☑|•|(\d{1,3})\.)[ \t]+/u;
  var FENCE = /^([ \t]*)(?:☐|☑|•|\d{1,3}\.|#{1,3})[ \t]+/u;
  var bare = (line) => line.replace(FENCE, "").trim();
  var oneLine = (text, max) => text.replace(/\s+/g, " ").trim().slice(0, max);
  function firstLine(text) {
    for (let at2 = 0; at2 < text.length; ) {
      const end = text.indexOf("\n", at2);
      const line = bare(text.slice(at2, end < 0 ? text.length : Math.min(end, at2 + 2e3)));
      if (line) return { line, rest: end < 0 ? text.length : end + 1 };
      if (end < 0) break;
      at2 = end + 1;
    }
    return { line: "", rest: text.length };
  }
  var noteTitle = ({ title = "", text = "" }) => oneLine(title || firstLine(text).line, 120) || "Empty note";
  function notePreview({ title = "", text = "" }) {
    const rest = title.trim() ? text : text.slice(firstLine(text).rest);
    return oneLine(rest.slice(0, 600).split("\n").map(bare).filter(Boolean).join(" · "), 140);
  }
  var TAG = new RegExp("(?:^|[\\s(])#(\\p{L}[\\p{L}\\p{N}_-]{1,39})", "gu");
  var noteTags = ({ title = "", text = "" }) => [...new Set([...`${title}
${text}`.matchAll(TAG)].map((m) => m[1].toLowerCase()))];
  function matchesNote({ title = "", text = "" }, query) {
    const words2 = query.toLowerCase().split(/\s+/).filter(Boolean);
    const all = `${title}
${text}`.toLowerCase();
    return words2.every((w) => all.includes(w));
  }
  function sortNotes(notes2, by = "edited") {
    const order = by === "title" ? (a, b) => noteTitle(a).localeCompare(noteTitle(b), void 0, { numeric: true, sensitivity: "base" }) : by === "created" ? (a, b) => (b.created ?? b.at) - (a.created ?? a.at) : (a, b) => b.at - a.at;
    return [...notes2].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || order(a, b));
  }
  var lineAt = (value, at2) => {
    const from = value.lastIndexOf("\n", at2 - 1) + 1;
    const end = value.indexOf("\n", at2);
    return { from, to: end < 0 ? value.length : end };
  };
  var edit = (from, to, insert, start2 = from + insert.length, end = start2) => ({ from, to, insert, start: start2, end });
  function enterInList(value, at2) {
    const { from, to } = lineAt(value, at2);
    const line = value.slice(from, to);
    const m = MARK.exec(line) || MARK.exec(`${line} `);
    if (!m || at2 < from + Math.min(m[0].length, line.length)) return null;
    if (!line.slice(m[0].length).trim()) return edit(from, to, "");
    const next2 = m[3] ? `${Number(m[3]) + 1}.` : m[2] === DONE ? TODO : m[2];
    return edit(at2, at2, `
${m[1]}${next2} `);
  }
  function typedList(value, at2) {
    const { from } = lineAt(value, at2);
    const m = /^([ \t]*)(?:([-*])|\[ ?\]) $/.exec(value.slice(from, at2));
    return m && edit(from, at2, `${m[1]}${m[2] ? BULLET : TODO} `);
  }
  function toggleList(value, start2, end, mark) {
    const from = lineAt(value, start2).from;
    const { to } = lineAt(value, end > start2 && value[end - 1] === "\n" ? end - 1 : end);
    const lines = value.slice(from, to).split("\n");
    const same = (line) => {
      const m = MARK.exec(`${line} `);
      return m && (m[2] === mark || mark === TODO && m[2] === DONE);
    };
    const filled = lines.length === 1 ? lines : lines.filter((l) => l.trim());
    const off = filled.length > 0 && filled.every(same);
    const next2 = lines.map((line) => {
      if (!line.trim() && lines.length > 1) return line;
      const m = MARK.exec(line);
      const indent = /^[ \t]*/.exec(line)[0];
      const words2 = line.slice(m ? m[0].length : indent.length);
      return off ? indent + words2 : same(line) ? line : `${indent}${mark} ${words2}`;
    }).join("\n");
    if (start2 === end) return edit(from, to, next2, Math.max(from, start2 + next2.length - (to - from)));
    return edit(from, to, next2, from, from + next2.length);
  }
  function toggleCheck(value, at2) {
    const { from, to } = lineAt(value, at2);
    const m = MARK.exec(`${value.slice(from, to)} `);
    if (!m || m[2] !== TODO && m[2] !== DONE) return null;
    const box = from + m[1].length;
    if (at2 < box || at2 > box + 1) return null;
    return edit(box, box + 1, m[2] === TODO ? DONE : TODO, Math.min(to, box + 2));
  }
  function countTodos(text) {
    const done = (text.match(/^[ \t]*☑/gmu) || []).length;
    return { done, all: done + (text.match(/^[ \t]*☐/gmu) || []).length };
  }
  function fromMarkdown(source, name = "") {
    let text = String(source).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const heading = /^\s*#[ \t]+(.+)(?:\n+|$)/.exec(text);
    if (heading) text = text.slice(heading[0].length);
    text = text.replace(/^([ \t]*)[-*+][ \t]+\[ \][ \t]+/gm, `$1${TODO} `).replace(/^([ \t]*)[-*+][ \t]+\[[xX]\][ \t]+/gm, `$1${DONE} `).replace(/^([ \t]*)[-*+][ \t]+/gm, `$1${BULLET} `);
    return { title: oneLine(heading?.[1] || name, 200), text: text.trimEnd() };
  }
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
  var fromTemplate = ({ title, text }, date) => ({ title: title.replace("{date}", date), text });

  // app/renderer/audio.js
  var RATE = 16e3;
  function toWav(blocks) {
    const samples = blocks.reduce((n, b) => n + b.length, 0);
    const wav = new DataView(new ArrayBuffer(44 + samples * 2));
    const ascii = (at3, s) => {
      for (let i = 0; i < s.length; i++) wav.setUint8(at3 + i, s.charCodeAt(i));
    };
    ascii(0, "RIFF");
    wav.setUint32(4, 36 + samples * 2, true);
    ascii(8, "WAVEfmt ");
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, RATE, true);
    wav.setUint32(28, RATE * 2, true);
    wav.setUint16(32, 2, true);
    wav.setUint16(34, 16, true);
    ascii(36, "data");
    wav.setUint32(40, samples * 2, true);
    let at2 = 44;
    for (const block2 of blocks) {
      for (let i = 0; i < block2.length; i++, at2 += 2) {
        const v = Math.max(-1, Math.min(1, block2[i]));
        wav.setInt16(at2, v < 0 ? v * 32768 : v * 32767, true);
      }
    }
    return new Uint8Array(wav.buffer);
  }
  var Meter = class {
    constructor(bars, { min = 3, max = 20 } = {}) {
      Object.assign(this, { bars: [...bars], min, max, target: 0, level: 0, frame: 0 });
      this.calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    }
    push(level) {
      this.target = Math.min(1, Math.sqrt(Math.max(0, level - 3e-3)) * 3.2);
    }
    start() {
      if (this.frame) return;
      const draw2 = (t) => {
        this.level += (this.target - this.level) * (this.target > this.level ? 0.45 : 0.14);
        this.target *= 0.94;
        const mid = (this.bars.length - 1) / 2;
        this.bars.forEach((bar, i) => {
          const shape = 1 - Math.abs(i - mid) / (mid + 1) * 0.55;
          const wave = this.calm ? 0.8 : 0.62 + 0.38 * Math.sin(t / 90 + i * 1.7) * Math.cos(t / 210 + i);
          bar.style.height = `${(this.min + (this.max - this.min) * this.level * shape * wave).toFixed(1)}px`;
        });
        this.frame = requestAnimationFrame(draw2);
      };
      this.frame = requestAnimationFrame(draw2);
    }
    stop() {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.level = this.target = 0;
      for (const bar of this.bars) bar.style.height = "";
    }
  };

  // app/renderer/recording.js
  var PIECE = 110 * RATE;
  var SEARCH = 25 * RATE;
  var WINDOW = Math.round(0.3 * RATE);
  var MAX_MINUTES = 180;
  var MAX_BYTES = 400 * 1024 * 1024;
  function cuts(samples, { piece = PIECE, search = SEARCH, window: window2 = WINDOW } = {}) {
    const at2 = [0];
    while (samples.length - at2.at(-1) > piece) {
      const end = at2.at(-1) + piece;
      let best = end, least = Infinity;
      for (let from = end - search; from + window2 <= end; from += window2 / 2 | 0) {
        let sum = 0;
        for (let i = from; i < from + window2; i += 4) sum += Math.abs(samples[i]);
        if (sum <= least) {
          least = sum;
          best = from + (window2 >> 1);
        }
      }
      at2.push(best);
    }
    return [...at2, samples.length];
  }
  async function decode(file) {
    if (file.size > MAX_BYTES) throw new Error("This file is too large. Recordings of up to 400 MB work.");
    let audio;
    try {
      audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
    } catch {
      throw new Error("This recording can’t be read. MP3, M4A, WAV, FLAC, Ogg and WebM work.");
    }
    if (audio.duration < 0.3) throw new Error("This recording is empty.");
    if (audio.duration > MAX_MINUTES * 60) throw new Error("This recording is too long. Up to three hours work.");
    const samples = new Float32Array(audio.length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const channel = audio.getChannelData(c);
      for (let i = 0; i < samples.length; i++) samples[i] += channel[i] / audio.numberOfChannels;
    }
    return samples;
  }
  async function transcribeFile(file, { signal, allowance, onProgress, onText }) {
    const samples = await decode(file);
    const minutes2 = Math.max(1, Math.round(samples.length / RATE / 60));
    const left = Number.isFinite(allowance?.remainingSeconds) ? Math.floor(allowance.remainingSeconds / 60) : null;
    if (left !== null && samples.length / RATE > allowance.remainingSeconds && !await confirmDialog({
      title: "This may not be enough",
      text: `The recording is ${plural(minutes2, "minute")} long, and you have ${plural(left, "included minute")} left. After that, your credits are used. Without credits, the text stops there.`,
      confirm: "Start anyway"
    })) return false;
    const at2 = cuts(samples);
    let found = false;
    for (let i = 0; i < at2.length - 1; i++) {
      if (signal.aborted) throw new Error("Stopped.");
      onProgress(i, at2.length - 1);
      const piece = samples.subarray(at2[i], at2[i + 1]);
      if (piece.length < RATE / 5) continue;
      const r = await voice.transcribe({ wav: toWav([piece]), ms: Math.round(piece.length / RATE * 1e3) });
      if (!r.ok) throw new Error(r.error);
      if (r.value) {
        found = true;
        await onText(r.value);
      }
    }
    onProgress(at2.length - 1, at2.length - 1);
    if (!found) throw new Error("No speech was found in this recording.");
    return true;
  }

  // app/renderer/notes.js
  var TRASH_DAYS = 30;
  var TEXT_FILES = ".txt,.md,.markdown,text/plain,text/markdown";
  var longDate = () => (/* @__PURE__ */ new Date()).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  var isText = (file) => /\.(txt|md|markdown)$/i.test(file.name) || file.type.startsWith("text/");
  var plain = ({ title, text }) => `${title} ${text}`.replace(/[☐☑•]/gu, " ");
  function createNotes(root, { floating = false, phone = false } = {}) {
    let state4 = { settings: {} };
    let notes2 = [];
    let id = null;
    let q = "";
    let tag = null;
    let timer = 0;
    let saving = Promise.resolve();
    let problem = "";
    const find = (which) => notes2.find((n) => n.id === which);
    const live = () => notes2.filter((n) => !n.deleted);
    const current2 = () => find(id);
    const sorted = (list2) => sortNotes(list2, state4.settings.notesSort);
    async function put(entry) {
      const r = await voice.save({ kind: "notes", entry });
      if (r.ok) notes2 = [r.value, ...notes2.filter((n) => n.id !== r.value.id)];
      return r;
    }
    async function putOrTell(entry) {
      const r = await put(entry);
      if (!r.ok) toast(r.error, { error: true });
      return r.ok ? r.value : null;
    }
    let shift = false;
    const title = h("input", {
      class: "note-title",
      type: "text",
      placeholder: "Title",
      "aria-label": "Title",
      maxlength: 200,
      autocomplete: "off",
      oninput: () => changed(),
      onkeydown: (e) => {
        if (e.key === "Enter" && !e.isComposing || e.key === "ArrowDown") {
          e.preventDefault();
          area.focus();
          area.setSelectionRange(0, 0);
        }
      }
    });
    const area = h("textarea", {
      placeholder: phone ? "Type, or tap Dictate" : "Type or dictate…",
      "aria-label": "Note",
      spellcheck: "false",
      onkeydown: (e) => {
        shift = e.shiftKey;
        const meta = e.metaKey || e.ctrlKey;
        if (meta && shift && e.code === "KeyL") {
          e.preventDefault();
          list(TODO);
        }
        if (meta && shift && e.code === "Digit7") {
          e.preventDefault();
          list(BULLET);
        }
      },
      onbeforeinput: (e) => {
        if (e.inputType !== "insertLineBreak" || shift || e.isComposing || area.selectionStart !== area.selectionEnd) return;
        const next2 = enterInList(area.value, area.selectionStart);
        if (next2) {
          e.preventDefault();
          apply(next2);
        }
      },
      oninput: (e) => {
        if (e.inputType === "insertText" && e.data === " ") {
          const next2 = typedList(area.value, area.selectionStart);
          if (next2) return apply(next2);
        }
        return changed();
      },
      onpointerdown: () => {
        hadFocus = document.activeElement === area;
      },
      onclick: (e) => {
        if (area.readOnly || area.selectionStart !== area.selectionEnd || e.offsetX > parseFloat(getComputedStyle(area).paddingLeft) + 60) return;
        const next2 = toggleCheck(area.value, area.selectionStart);
        if (!next2) return;
        const { scrollTop } = area;
        apply(next2);
        area.scrollTop = scrollTop;
        if (phone && !hadFocus) area.blur();
      }
    });
    let hadFocus = false;
    function apply({ from, to, insert, start: start2, end }) {
      area.focus();
      area.setSelectionRange(from, to);
      const ok = insert ? document.execCommand("insertText", false, insert) : from === to || document.execCommand("delete");
      if (!ok) area.setRangeText(insert, from, to);
      area.setSelectionRange(start2, end);
      changed();
    }
    function list(mark) {
      if (!area.readOnly) apply(toggleList(area.value, area.selectionStart, area.selectionEnd, mark));
    }
    const isEmpty = () => !title.value.trim() && !area.value.trim();
    function changed() {
      clearTimeout(timer);
      timer = setTimeout(save2, 400);
      describe();
    }
    function save2() {
      clearTimeout(timer);
      timer = 0;
      saving = saving.then(async () => {
        if (area.readOnly || id === null && isEmpty()) return;
        const r = await put({ id, title: title.value, text: area.value });
        problem = r.ok ? "" : r.error;
        if (r.ok && id !== r.value.id) {
          id = r.value.id;
          draw2();
        }
        describe();
      });
      return saving;
    }
    async function leave() {
      if (timer) void save2();
      await saving;
      if (id && isEmpty() && !current2()?.deleted) await voice.remove({ kind: "notes", id });
    }
    function fill(note) {
      id = note?.id ?? null;
      title.value = note?.title || "";
      area.value = note?.text || "";
      title.readOnly = area.readOnly = Boolean(note?.deleted);
      draw2();
    }
    async function open(next2, { focus = true } = {}) {
      await leave();
      fill(find(next2));
      show("note");
      area.scrollTop = 0;
      if (!focus || area.readOnly) return;
      const word = q.trim().toLowerCase().split(/\s+/)[0];
      const at2 = word ? area.value.toLowerCase().indexOf(word) : -1;
      area.focus();
      if (at2 >= 0) {
        area.setSelectionRange(at2, at2 + word.length);
        area.blur();
        area.focus();
      }
    }
    const create = (note) => open(null).then(() => {
      if (!note) return;
      title.value = note.title;
      area.value = note.text;
      const at2 = note.text.search(/(?<=[☐•] )(?=\n|$)/u);
      area.setSelectionRange(at2 < 0 ? 0 : at2, at2 < 0 ? 0 : at2);
      void save2();
      draw2();
    });
    function show(view) {
      if (phone) root.dataset.view = view;
    }
    async function close() {
      const list2 = shown();
      const at2 = list2.findIndex((n) => n.id === id);
      const next2 = list2[at2 + 1] || list2[at2 - 1];
      if (phone) {
        fill(null);
        show("list");
      } else fill(next2);
    }
    async function trash() {
      clearTimeout(timer);
      timer = 0;
      await saving;
      if (id && !isEmpty()) await save2();
      const gone = id;
      if (!gone || isEmpty()) return close();
      await close();
      if (await putOrTell({ id: gone, deleted: true })) toast("Note deleted", { action: ["Undo", () => restore2(gone)] });
      return draw2();
    }
    async function restore2(which) {
      if (await putOrTell({ id: which, deleted: false })) await open(which);
    }
    async function removeForGood(which) {
      if (!await confirmDialog({ title: "Delete this note for good?", text: "It can’t be restored.", confirm: "Delete", danger: true })) return;
      if (which === id) await close();
      await voice.remove({ kind: "notes", id: which });
    }
    async function emptyTrash() {
      const count = notes2.length - live().length;
      if (!await confirmDialog({ title: `Delete ${plural(count, "note")} for good?`, text: "They can’t be restored.", confirm: "Delete all", danger: true })) return;
      if (current2()?.deleted) await close();
      await voice.remove({ kind: "trash" });
    }
    async function importFiles(files) {
      let last = null;
      for (const file of files) {
        if (!isText(file)) {
          toast(`“${file.name}” can’t be imported. Text and Markdown files work.`, { error: true });
          continue;
        }
        if (file.size > 1e6) {
          toast(`“${file.name}” is too large for a note.`, { error: true });
          continue;
        }
        last = await putOrTell(fromMarkdown(await file.text(), file.name.replace(/\.\w+$/, ""))) || last;
      }
      if (last) {
        await open(last.id);
        toast("Imported");
      }
    }
    async function transcribe(file) {
      await open(null, { focus: false });
      title.value = file.name.replace(/\.\w+$/, "");
      await save2();
      const note = id;
      const status = h("span", { role: "status" }, "Opening the recording…");
      const bar = h("i");
      const stop = new AbortController();
      const box = h(
        "div",
        { class: "progress" },
        icon("audio", 18),
        h("div", {}, status, h("div", { class: "progress-bar" }, bar)),
        h("button", { type: "button", class: "btn", onclick: () => {
          stop.abort();
          void voice.stopTranscribing();
        } }, "Stop")
      );
      editor.append(box);
      try {
        const done = await transcribeFile(file, {
          signal: stop.signal,
          allowance: isChosen(state4.settings?.model) ? null : state4.insights?.allowance,
          // the note about the minutes is for the general model
          onProgress: (done2, all) => {
            status.textContent = all > 1 ? `Transcribing, part ${Math.min(done2 + 1, all)} of ${all}` : "Transcribing…";
            bar.style.width = `${done2 / all * 100}%`;
            bar.parentElement.classList.toggle("busy", done2 === 0);
          },
          onText: async (text) => {
            if (id !== note) {
              const kept = find(note);
              if (kept) await put({ id: note, text: [kept.text.trimEnd(), text].filter(Boolean).join("\n\n") });
              return;
            }
            area.setRangeText(area.value.trim() ? `

${text}` : text, area.value.trimEnd().length, area.value.length, "preserve");
            area.scrollTop = area.scrollHeight;
            await save2();
          }
        });
        if (done) toast("The recording is transcribed");
      } catch (err) {
        if (!stop.signal.aborted) toast(err.message, { error: true });
      } finally {
        box.remove();
        if (find(note) && !find(note).text.trim()) {
          if (id === note) await close();
          await voice.remove({ kind: "notes", id: note });
        }
      }
    }
    const saveAs = async (as) => {
      await save2();
      const name = await attempt("exportNote", { id, as });
      if (typeof name === "string") toast(`Saved ${name}`);
    };
    async function exportAll() {
      await save2();
      const name = await attempt("exportNotes");
      if (typeof name === "string") toast(`Saved ${name}`);
    }
    const keepFocus = { onmousedown: (e) => e.preventDefault() };
    const checkButton = iconButton("checklist", "Checklist", () => list(TODO), keepFocus);
    const bulletButton = iconButton("bullets", "Bulleted list", () => list(BULLET), keepFocus);
    const pinButton = iconButton("pin", "Pin to the top", async () => {
      await save2();
      if (id && await putOrTell({ id, pinned: !current2()?.pinned })) draw2();
    });
    const copyText = async () => {
      if (await attempt("copy", { text: [title.value.trim(), area.value.trimEnd()].filter(Boolean).join("\n\n") })) toast("Copied");
    };
    const moreButton = iconButton("more", "More", () => openMenu(moreButton, current2()?.deleted ? [
      ["copy", "Copy the text", copyText],
      ["original", "Restore", () => restore2(id)],
      null,
      ["trash", "Delete for good", () => removeForGood(id), { danger: true }]
    ] : [
      ...floating ? [["checklist", "Checklist", () => list(TODO)], ["bullets", "Bulleted list", () => list(BULLET)]] : [],
      ["calendar", "Insert date and time", () => {
        const now = (/* @__PURE__ */ new Date()).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
        apply({ from: area.selectionStart, to: area.selectionEnd, insert: now, start: area.selectionStart + now.length, end: area.selectionStart + now.length });
      }],
      ["copy", "Copy the text", copyText],
      ...floating ? [] : [
        ["plus", "Duplicate", async () => {
          const copy = await putOrTell({ title: title.value && `${title.value} (copy)`, text: area.value });
          if (copy) await open(copy.id);
        }],
        null,
        !phone && ["file", "Save as PDF…", () => saveAs("pdf")],
        ["export", phone ? "Share as Markdown" : "Save as Markdown…", () => saveAs("md")],
        ["export", phone ? "Share as text" : "Save as text…", () => saveAs("txt")]
      ].filter((x) => x !== false),
      null,
      ["trash", "Delete", trash, { danger: true }]
    ]));
    const newButton = iconButton("plus", "New note", () => create(), { "data-new-note": true });
    const listButton = iconButton("more", "Notes menu", () => openMenu(listButton, [
      ...TEMPLATES.map((t) => ["notes", t.name, () => create(fromTemplate(t, longDate()))]),
      null,
      ["import", "Import a text file…", async () => {
        const file = await pickFile(TEXT_FILES);
        if (file) await importFiles([file]);
      }],
      !phone && ["audio", "Transcribe a recording…", async () => {
        const file = await pickFile("audio/*,video/mp4,video/webm,.m4a,.opus");
        if (file) await transcribe(file);
      }],
      live().length > 0 && ["export", phone ? "Share all notes" : "Save all notes…", exportAll],
      null,
      ...[["edited", "Last edited first"], ["created", "Newest first"], ["title", "By title"]].map(([by, label]) => ["bullets", label, () => attempt("settings", { notesSort: by }), { checked: state4.settings.notesSort === by }])
    ].filter((x) => x !== false)));
    const dictate = h("button", {
      type: "button",
      class: "btn dictate",
      ...keepFocus,
      onclick: () => {
        if (![title, area].includes(document.activeElement)) area.focus();
        void voice.dictate({ action: "toggle" });
      }
    });
    const byline = h("p", { class: "byline", role: "status" });
    const starters = h("div", { class: "starters" }, TEMPLATES.map((t) => h("button", { type: "button", class: "chip", onclick: () => create(fromTemplate(t, longDate())) }, t.name)));
    const bin = h(
      "div",
      { class: "notice bin", hidden: true },
      icon("trash", 18),
      h("span"),
      h("button", { type: "button", class: "btn btn-text danger", onclick: () => removeForGood(id) }, "Delete for good"),
      h("button", { type: "button", class: "btn", onclick: () => restore2(id) }, "Restore")
    );
    const items2 = h("div", { class: "notes-list", onkeydown: (e) => {
      const step2 = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      const rows = [...items2.querySelectorAll(".note")];
      const at2 = rows.indexOf(document.activeElement);
      if (step2 && at2 >= 0) {
        e.preventDefault();
        rows[at2 + step2]?.focus();
      }
    } });
    const tags = h("div", { class: "tags" });
    const picker = h("select", { class: "select", "aria-label": "Open note", onchange: () => open(picker.value || null) });
    const search = h("input", { type: "search", class: "input", placeholder: "Search notes", "aria-label": "Search notes", oninput: () => {
      q = search.value;
      drawList();
    } });
    const editor = h("div", { class: "editor" });
    if (floating) {
      root.append(h("div", { class: "scratch-bar" }, picker, newButton, moreButton), editor);
      editor.append(title, area);
    } else {
      root.append(h(
        "div",
        { class: "notes" },
        h(
          "div",
          { class: "notes-side" },
          h("header", {}, h("h1", {}, "Notes"), h("div", { class: "row" }, newButton, listButton)),
          h("div", { class: "search" }, icon("search", 16), search),
          tags,
          items2
        ),
        editor
      ));
      editor.append(h(
        "div",
        { class: "editor-bar" },
        phone && iconButton("back", "All notes", async () => {
          area.blur();
          title.blur();
          show("list");
          await leave();
          fill(null);
        }),
        h("div", { class: "tools" }, checkButton, bulletButton),
        h(
          "div",
          { class: "tools" },
          !phone && dictate,
          pinButton,
          !phone && iconButton("float", "Open in a small window", () => voice.dictate({ action: "scratchpad" })),
          moreButton
        )
      ), bin, title, byline, area, starters);
      root.addEventListener("dragover", (e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          root.classList.add("dropping");
        }
      });
      root.addEventListener("dragleave", (e) => {
        if (!root.contains(e.relatedTarget)) root.classList.remove("dropping");
      });
      root.addEventListener("drop", (e) => {
        e.preventDefault();
        root.classList.remove("dropping");
        const files = [...e.dataTransfer.files];
        const sound = files.find((f) => /^(audio|video)\//.test(f.type));
        if (sound) void transcribe(sound);
        else if (files.length) void importFiles(files);
      });
      show("list");
    }
    window.addEventListener("blur", () => {
      if (timer) void save2();
    });
    window.addEventListener("pagehide", () => {
      if (timer) void save2();
    });
    const shown = () => sorted(live().filter((n) => (!tag || noteTags(n).includes(tag)) && matchesNote(n, q)));
    function describe() {
      const note = current2();
      const words2 = countWords(plain({ title: title.value, text: area.value }));
      const todo = countTodos(area.value);
      byline.classList.toggle("error", Boolean(problem));
      byline.textContent = problem ? `Not saved. ${problem}` : [
        note ? `${note.deleted ? "Deleted" : "Edited"} ${dayLabel(note.deleted || note.at).toLowerCase()}, ${time(note.deleted || note.at)}` : "New note",
        words2 > 0 && plural(words2, "word"),
        todo.all > 0 && `${todo.done} of ${todo.all} done`
      ].filter(Boolean).join(" · ");
      starters.hidden = Boolean(id) || !isEmpty();
      pinButton.disabled = isEmpty();
    }
    function row(n) {
      const todo = countTodos(n.text);
      return h(
        "button",
        { type: "button", class: "note", "aria-current": String(n.id === id), onclick: () => open(n.id, { focus: !phone }) },
        h("strong", {}, noteTitle(n)),
        notePreview(n) && h("span", {}, notePreview(n)),
        h("small", {}, n.pinned && !n.deleted && icon("pin", 12), n.deleted ? `Deleted ${dayLabel(n.deleted).toLowerCase()}` : dayLabel(state4.settings.notesSort === "created" ? n.created ?? n.at : n.at), todo.all > 0 && ` · ${todo.done}/${todo.all}`)
      );
    }
    let trashOpen = false;
    function drawList() {
      const list2 = shown();
      const counts = /* @__PURE__ */ new Map();
      for (const n of live()) for (const t of noteTags(n)) counts.set(t, (counts.get(t) || 0) + 1);
      if (tag && !counts.has(tag)) tag = null;
      const names2 = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
      tags.replaceChildren(...[.../* @__PURE__ */ new Set([...tag ? [tag] : [], ...names2])].slice(0, 8).map((t) => h("button", { type: "button", class: "chip", "aria-pressed": String(t === tag), onclick: () => {
        tag = t === tag ? null : t;
        drawList();
      } }, `#${t}`)));
      tags.hidden = !names2.length;
      const pinned = list2.filter((n) => n.pinned), others = list2.filter((n) => !n.pinned);
      const binned = notes2.filter((n) => n.deleted && matchesNote(n, q)).sort((a, b) => b.deleted - a.deleted);
      const top = items2.scrollTop;
      items2.replaceChildren(...[
        pinned.length > 0 && h("h3", {}, "Pinned"),
        ...pinned.map(row),
        pinned.length > 0 && others.length > 0 && h("h3", {}, "Notes"),
        ...others.map(row),
        !list2.length && h("div", { class: "empty" }, h("strong", {}, q || tag ? "No matches" : "No notes yet"), q || tag ? "Try another word." : phone ? "Tap + and dictate your first one." : "Write or dictate your first one."),
        binned.length > 0 && !tag && h(
          "details",
          { open: trashOpen || Boolean(current2()?.deleted), ontoggle: (e) => {
            trashOpen = e.currentTarget.open;
          } },
          h("summary", {}, `Recently deleted (${binned.length})`),
          binned.map(row),
          h("button", { type: "button", class: "btn btn-text danger", onclick: emptyTrash }, "Delete all for good")
        )
      ].filter(Boolean));
      items2.scrollTop = top;
    }
    function draw2() {
      const note = current2();
      if (floating) {
        picker.replaceChildren(...note ? [] : [h("option", { value: "" }, "New note")], ...sorted(live()).map((n) => h("option", { value: n.id }, noteTitle(n))));
        picker.value = id || "";
        title.hidden = !title.value && !note?.title;
        return;
      }
      drawList();
      pinButton.setAttribute("aria-pressed", String(Boolean(note?.pinned)));
      pinButton.title = note?.pinned ? "Unpin" : "Pin to the top";
      bin.hidden = !note?.deleted;
      if (note?.deleted) bin.children[1].textContent = `Deleted for good on ${new Date(note.deleted + TRASH_DAYS * 864e5).toLocaleDateString("en-US", { month: "long", day: "numeric" })}.`;
      for (const button3 of [checkButton, bulletButton, pinButton]) button3.hidden = Boolean(note?.deleted);
      editor.classList.toggle("editor--bin", Boolean(note?.deleted));
      describe();
    }
    let phase2 = null;
    let first = true;
    return {
      update(next2) {
        state4 = next2;
        notes2 = next2.notes;
        if (first) {
          first = false;
          if (!phone) fill(sorted(live())[0]);
        } else if (!timer && id) {
          const note = current2();
          if (!note) {
            if (phone) show("list");
            fill(phone ? null : sorted(live())[0]);
          } else if (note.deleted ? !area.readOnly : area.readOnly) fill(note);
          else if (![title, area].includes(document.activeElement)) {
            if (area.value !== note.text) area.value = note.text;
            if (title.value !== (note.title || "")) title.value = note.title || "";
          }
        }
        if (state4.dictation && state4.dictation.phase !== phase2) {
          phase2 = state4.dictation.phase;
          dictate.replaceChildren(icon(phase2 === "recording" ? "stop" : "mic", 16), { recording: "Finish", processing: "Writing…" }[phase2] || "Dictate");
          dictate.classList.toggle("on", phase2 === "recording");
          dictate.disabled = phase2 === "processing";
        }
        draw2();
      },
      create,
      async open(which) {
        await open(which);
      },
      search() {
        if (phone) show("list");
        search.focus();
        search.select();
      },
      saved: () => save2()
    };
  }

  // app/renderer/pages.js
  var state = null;
  var shell = null;
  var setUpPages = (parts) => {
    shell = parts;
  };
  var updatePages = (next2) => {
    state = next2;
  };
  var onPhone2 = () => state.platform === "ios" || state.platform === "android";
  var here = () => onPhone2() ? "this device" : "this computer";
  async function removeEntry(kind, { id, ...entry }, name) {
    await voice.remove({ kind, id });
    toast(`Deleted “${name}”`, { action: ["Undo", () => attempt("save", { kind, entry })] });
  }
  function allowanceNotice() {
    const left = state.insights.allowance;
    if (!left || !state.account || isChosen(state.settings.model) || left.remainingSeconds > left.limitSeconds * 0.15) return null;
    const minutes2 = Math.floor(left.remainingSeconds / 60);
    return h(
      "div",
      { class: "notice" },
      icon("alert", 20),
      h(
        "div",
        {},
        h("strong", {}, left.remainingSeconds <= 0 ? "Your included minutes are used up" : minutes2 ? `${plural(minutes2, "included minute")} left` : "Less than one included minute left"),
        h("span", { class: "soft" }, left.remainingSeconds <= 0 ? "Dictation now uses your credits. Without credits, dictations are kept and can be sent later." : "After that, dictation uses your credits.")
      ),
      h("button", { type: "button", class: "btn", onclick: () => window.jarCompute.openPortal("support") }, "Get more")
    );
  }
  var pageHead = (title, ...actions) => h("header", { class: "page-head" }, h("h1", {}, title), h("div", { class: "row" }, actions));
  var searchBox = (label, oninput) => h(
    "div",
    { class: "search" },
    icon("search", 16),
    h("input", { type: "search", class: "input", placeholder: label, "aria-label": label, oninput: (e) => oninput(e.target.value) })
  );
  var empty = (title, text) => h("div", { class: "empty" }, h("strong", {}, title), text);
  var home = {
    q: "",
    limit: 60,
    editing: null,
    build(root) {
      this.head = h("header", { class: "page-head" });
      this.notices = h("div");
      this.banner = h("div", { class: "banner" });
      this.list = h("div");
      root.append(
        this.head,
        this.notices,
        this.banner,
        h("div", { class: "toolbar" }, h("h2", {}, "Recent dictations"), searchBox("Search", (q) => {
          this.q = q;
          void this.load();
        })),
        this.list
      );
      void this.load();
    },
    update() {
      const hour = (/* @__PURE__ */ new Date()).getHours();
      const greeting = hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
      const i = state.insights;
      this.head.replaceChildren(h("h1", {}, greeting), h(
        "div",
        { class: "stats" },
        h("span", { title: "Days in a row with a dictation" }, icon("flame", 16), plural(i.streak, "day")),
        h("span", { title: "Words dictated" }, icon("words", 16), plural(i.words, "word")),
        h("span", { title: "Average speaking speed" }, icon("speed", 16), i.wpm ? `${i.wpm} wpm` : "– wpm")
      ));
      if (shell.headButton) this.head.append(shell.headButton);
      this.notices.replaceChildren(...[...shell.problems(), allowanceNotice()].filter(Boolean));
      this.banner.replaceChildren(...shell.banner());
    },
    async load() {
      if (!this.list || this.editing) return;
      const { total: total2, items: items2 } = await voice.history({ q: this.q, limit: this.limit });
      if (this.editing) return;
      if (!total2) {
        const off = state.settings.retention === "never";
        this.list.replaceChildren(this.q ? empty("No matches", "Try another word.") : off ? empty("History is off", `Dictations aren’t kept on ${here()}. You can change this in Settings, Data and privacy.`) : empty("Nothing here yet", "Your dictations will show up here, so nothing gets lost."));
        return;
      }
      const days = /* @__PURE__ */ new Map();
      for (const e of items2) {
        const day = dayLabel(e.at);
        if (!days.has(day)) days.set(day, []);
        days.get(day).push(e);
      }
      this.list.replaceChildren(...[...days].flatMap(([label, entries]) => [
        h("div", { class: "day" }, label),
        h("div", { class: "card" }, entries.map((e) => this.row(e)))
      ]), total2 > items2.length ? h("p", {}, h("button", { type: "button", class: "btn btn-text", onclick: () => {
        this.limit += 100;
        void this.load();
      } }, "Show more")) : "");
    },
    row(e) {
      const act = (action, extra) => attempt("entry", { id: e.id, action, ...extra });
      const remove = async () => {
        if (await confirmDialog({ title: "Delete this dictation?", text: `It is removed from ${here()}.`, confirm: "Delete", danger: true })) act("delete");
      };
      if (e.status === "failed") {
        return h(
          "div",
          { class: "entry" },
          h("time", {}, time(e.at)),
          h(
            "div",
            {},
            h("p", { class: "failed" }, icon("alert", 16), e.error || "Not transcribed."),
            h("p", { class: "meta" }, `The recording (${Math.max(1, Math.round(e.ms / 1e3))} s) is kept on ${here()} until it works.`)
          ),
          h("div", { class: "row" }, h("button", { type: "button", class: "btn", onclick: () => act("retry") }, icon("retry", 15), "Retry"), iconButton("trash", "Delete", remove))
        );
      }
      const copy = async () => {
        if (await act("copy")) toast("Copied");
      };
      const actions = [
        ["copy", "Copy", copy],
        ["edit", "Correct", () => this.edit(row, e)],
        ["notes", "Save as a note", async () => {
          const note = await attempt("save", { kind: "notes", entry: { text: e.text } });
          if (note) toast("Saved as a note", { action: ["Open", () => {
            shell.go("notes");
            void notes.view.open(note.id);
          }] });
        }],
        e.raw && e.raw !== e.text && ["original", "Copy the unedited transcript", async () => {
          if (await act("copy-raw")) toast("Unedited transcript copied");
        }],
        ["trash", "Delete", remove]
      ].filter(Boolean);
      const row = h(
        "div",
        { class: "entry" },
        h("time", {}, time(e.at)),
        h("div", {}, h("p", { class: "said", onclick: onPhone2() && copy }, e.text), e.app?.name && h("p", { class: "meta" }, e.app.name)),
        h("div", { class: "acts" }, onPhone2() ? iconButton("more", "More", () => actionSheet(actions)) : actions.map((a) => iconButton(...a)))
      );
      return row;
    },
    edit(row, e) {
      this.editing = e.id;
      const area = h("textarea", { class: "area", "aria-label": "Correct the text", value: e.text });
      const finish2 = () => {
        this.editing = null;
        void this.load();
      };
      row.children[1].replaceChildren(area, h(
        "div",
        { class: "row" },
        h("button", {
          type: "button",
          class: "btn btn-dark",
          onclick: async () => {
            const r = await attempt("entry", { id: e.id, action: "edit", text: area.value });
            if (r?.learned?.length) toast(`Added to your dictionary: ${r.learned.join(", ")}`);
            finish2();
          }
        }, "Save"),
        h("button", { type: "button", class: "btn", onclick: finish2 }, "Cancel"),
        state.settings.autoLearn && h("span", { class: "muted small" }, "Corrected names are added to your dictionary.")
      ));
      area.focus();
    }
  };
  var dictionary = {
    q: "",
    build(root) {
      this.list = h("div");
      root.append(
        pageHead("Dictionary", h("button", { type: "button", class: "btn", onclick: () => this.addSeveral() }, "Add several"), h("button", { type: "button", class: "btn btn-dark", onclick: () => this.edit() }, "Add word")),
        h(
          "div",
          { class: "banner" },
          h("h2", { class: "serif" }, "Teach it the words you use"),
          h("p", {}, "Names, abbreviations and technical terms. They are sent along with your recording so they are recognised, and corrected afterwards if needed."),
          h("div", { class: "row" }, ["J.A.R. Medical", "TriARge", "Suprarenin", "MANV"].map((w) => h("span", { class: "chip" }, w)))
        ),
        h("div", { class: "toolbar" }, searchBox("Search words", (q) => {
          this.q = q.toLowerCase();
          this.update();
        })),
        this.list
      );
    },
    update() {
      const words2 = state.dictionary.filter((e) => `${e.word} ${e.from.join(" ")}`.toLowerCase().includes(this.q));
      this.list.replaceChildren(words2.length ? h("div", { class: "card" }, words2.map((e) => h(
        "div",
        { class: "line" },
        h("div", {}, e.word, e.from.length > 0 && h("span", { class: "muted" }, ` · replaces ${e.from.join(", ")}`)),
        e.source === "learned" && h("span", { class: "tag", title: "Added from one of your corrections" }, "Learned"),
        h("div", { class: "acts" }, iconButton("edit", `Edit ${e.word}`, () => this.edit(e)), iconButton("trash", `Delete ${e.word}`, () => removeEntry("dictionary", e, e.word)))
      ))) : this.q ? empty("No matches", "Try another word.") : empty("No words yet", "Add a word, or correct a dictation on Home and it is added for you."));
    },
    addSeveral() {
      formDialog({
        title: "Add several words",
        submit: "Add",
        fields: [field("Words and names", h("textarea", { class: "area", name: "text", required: true, autofocus: true, maxlength: 5e4, rows: 8, placeholder: "Suprarenin\nAnna Meyer\nMANV" }), "One on each line, or separated by commas. You can paste a list.")],
        save: async (v) => {
          const r = await attempt("addWords", v);
          if (r) toast(r.added ? `${plural(r.added, "word")} added${r.known ? `, ${number(r.known)} already there` : ""}` : "All of them are already in your dictionary");
          return Boolean(r);
        }
      });
    },
    edit(entry) {
      formDialog({
        title: entry ? "Edit word" : "Add word",
        submit: entry ? "Save" : "Add",
        fields: [
          field("Word or name", h("input", { class: "input", name: "word", maxlength: 80, required: true, autofocus: true, value: entry?.word || "" })),
          field("Often misheard as", h("input", { class: "input", name: "from", placeholder: "tri arge, try arch", value: entry?.from.join(", ") || "" }), "Optional. Separate several with commas. These are always replaced.")
        ],
        save: async (v) => Boolean(await attempt("save", { kind: "dictionary", entry: { id: entry?.id, ...v } }))
      });
    }
  };
  var snippets = {
    q: "",
    build(root) {
      this.list = h("div");
      root.append(
        pageHead("Snippets", h("button", { type: "button", class: "btn btn-dark", onclick: () => this.edit() }, "Add snippet")),
        h(
          "div",
          { class: "banner" },
          h("h2", { class: "serif" }, "Say a few words, get the whole text"),
          h("p", {}, "For everything you type again and again: addresses, links, standard replies."),
          h(
            "div",
            { class: "row" },
            h("span", { class: "chip" }, h("b", {}, "my office address"), " → street, postcode, city"),
            h("span", { class: "chip" }, h("b", {}, "meeting link"), " → https://…"),
            h("span", { class: "chip" }, h("b", {}, "report header"), " → Report, {date}")
          )
        ),
        h("div", { class: "toolbar" }, searchBox("Search snippets", (q) => {
          this.q = q.toLowerCase();
          this.update();
        })),
        this.list
      );
    },
    update() {
      const items2 = state.snippets.filter((s) => `${s.trigger} ${s.text}`.toLowerCase().includes(this.q));
      this.list.replaceChildren(items2.length ? h("div", { class: "card" }, items2.map((s) => h(
        "div",
        { class: "line" },
        h("div", {}, h("strong", {}, s.trigger), h("span", { class: "full" }, s.text)),
        h("div", { class: "acts" }, iconButton("edit", `Edit ${s.trigger}`, () => this.edit(s)), iconButton("trash", `Delete ${s.trigger}`, () => removeEntry("snippets", s, s.trigger)))
      ))) : this.q ? empty("No matches", "Try another word.") : empty("No snippets yet", "Add a phrase and the text it stands for."));
    },
    edit(entry) {
      formDialog({
        title: entry ? "Edit snippet" : "Add snippet",
        submit: entry ? "Save" : "Add",
        fields: [
          field("When I say", h("input", { class: "input", name: "trigger", maxlength: 80, required: true, autofocus: true, placeholder: "my office address", value: entry?.trigger || "" })),
          field("Insert", h("textarea", { class: "area", name: "text", required: true, maxlength: 1e4, value: entry?.text || "" }), "Write {date} or {time} where the current date or time belongs.")
        ],
        save: async (v) => Boolean(await attempt("save", { kind: "snippets", entry: { id: entry?.id, ...v } }))
      });
    }
  };
  var STYLES = {
    formal: ["Formal", "Capitals and full punctuation"],
    casual: ["Casual", "Capitals, less punctuation"],
    very_casual: ["very casual", "No capitals, less punctuation"],
    excited: ["Excited!", "Ends with an exclamation mark"]
  };
  var CONTEXTS = {
    personal: ["Personal messages", ["formal", "casual", "very_casual"], "WhatsApp, Signal, Telegram, Messages, Discord and similar apps.", "Hey, are you free for lunch tomorrow? Let’s do twelve if that works for you."],
    work: ["Work messages", ["formal", "casual", "excited"], "Slack, Teams, Mattermost, Element, Nextcloud Talk and similar apps.", "Hi, the exercise footage is uploaded. The second camera worked too."],
    email: ["Email", ["formal", "casual", "excited"], "Mail, Outlook, Thunderbird, Spark and similar apps.", "Hello, thank you for the call today. I will send the updated plan by Friday."],
    other: ["Everything else", ["formal", "casual", "excited"], "Documents, browsers, notes and all other apps.", "So, the test went well. We still need to compare the two microphones."]
  };
  var style = {
    context: "personal",
    build(root) {
      if (state.platform === "ios") this.context = "other";
      this.tabs = h("div", { class: "tabs", role: "tablist" });
      this.where = h("p", { class: "soft" });
      this.cards = h("div", { class: "styles", role: "radiogroup", "aria-label": "Style" });
      root.append(
        pageHead("Style"),
        this.tabs,
        h("div", { class: "banner" }, h("h2", { class: "serif" }, "Sound right in every app"), this.where),
        this.cards,
        h("p", { class: "muted small footnote" }, "Style only changes capitals and punctuation. Your words stay as you said them.")
      );
    },
    update() {
      const everywhere = state.platform === "ios";
      this.tabs.hidden = everywhere;
      this.tabs.replaceChildren(...Object.entries(CONTEXTS).map(([id, [label]]) => h("button", {
        type: "button",
        role: "tab",
        "aria-selected": String(id === this.context),
        onclick: () => {
          this.context = id;
          this.update();
        }
      }, label)));
      const [, styles, apps, sample] = CONTEXTS[this.context];
      this.where.textContent = everywhere ? "An iPhone keyboard can’t see which app you are in, so one style is used everywhere. You can also change it on the keyboard." : `Used in: ${apps}`;
      const current2 = state.settings.styles[this.context];
      this.cards.replaceChildren(...(everywhere ? Object.keys(STYLES) : styles).map((id) => h("button", {
        type: "button",
        role: "radio",
        class: "style-card",
        "aria-checked": String(id === current2),
        onclick: () => attempt("settings", { styles: { [this.context]: id } })
      }, h("strong", {}, STYLES[id][0]), h("small", {}, STYLES[id][1]), h("span", { class: "sample" }, processTranscript(sample, { language: "en", style: id }).text))));
    }
  };
  var notes = {
    build(root) {
      this.view = createNotes(root, { phone: onPhone2() });
    },
    update() {
      this.view.update(state);
    }
  };
  var insights = {
    build(root) {
      this.root = root;
    },
    update() {
      renderInsights(this.root, state.insights, { device: here(), apps: state.platform !== "ios", head: shell.insightsHead });
    }
  };
  var dashboard = {
    build(root) {
      this.view = createDashboard(root, { state: () => state, phone: onPhone2(), signIn: () => shell.signIn(), head: (actions) => shell.dashboardHead || pageHead("Dashboard", ...actions) });
    },
    update() {
      this.view.update();
    }
  };

  // mobile/ui/recorder.js
  var ACTIONS = { undo: "Undo", retry: "Retry", account: "Sign in", conditions: "Open", microphone: "Microphone" };
  var phase = "idle";
  var startedAt = 0;
  var clock = 0;
  var noticeTimer = 0;
  var field2 = null;
  var isField = (el) => !el.readOnly && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement && ["text", "search", ""].includes(el.type));
  document.addEventListener("focusin", (e) => {
    if (isField(e.target)) field2 = e.target;
  });
  async function target() {
    if (field2?.isConnected && field2.offsetParent && !field2.readOnly && (field2 instanceof HTMLTextAreaElement || field2 === document.activeElement)) return field2;
    const page = $("page-notes");
    if (page.hidden) return null;
    if (page.dataset.view === "list") await notes.view.create();
    const note = page.querySelector(".editor textarea");
    return note.readOnly ? null : note;
  }
  var ANSWERS = {
    async cursor() {
      const el = await target();
      return el && { before: el.value.slice(Math.max(0, el.selectionStart - 20), el.selectionStart), after: el.value.slice(el.selectionEnd, el.selectionEnd + 1) };
    },
    async insert({ text, pressEnter }) {
      const el = await target();
      if (!el) return { pasted: false };
      el.setRangeText(text + (pressEnter && el instanceof HTMLTextAreaElement ? "\n" : ""), el.selectionStart, el.selectionEnd, "end");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.scrollTop = el.scrollHeight;
      return { pasted: true };
    }
  };
  function hideNotice() {
    clearTimeout(noticeTimer);
    $("notice").hidden = true;
  }
  function showNotice(notice, open) {
    const label = ACTIONS[notice.action];
    const act = () => {
      hideNotice();
      if (notice.action === "account" || notice.action === "conditions" || notice.action === "microphone") open(notice.action);
      else void voice.dictate({ action: notice.action, id: notice.id });
    };
    $("notice").replaceChildren(
      h("span", {}, notice.text),
      label ? h("button", { type: "button", class: "btn", onclick: act }, label) : "",
      h("button", { type: "button", class: "icon-btn", "aria-label": "Close", onclick: hideNotice }, icon("close", 16))
    );
    $("notice").hidden = false;
    hideToast();
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(hideNotice, notice.ttl);
  }
  function setUpRecorder(open, changed) {
    const act = (action) => () => voice.dictate({ action });
    const bars = h("span", { class: "rec-bars", "aria-hidden": "true" }, Array.from({ length: 15 }, () => h("i")));
    const time2 = h("span", { class: "rec-time", role: "timer" });
    const meter2 = new Meter(bars.children, { min: 4, max: 26 });
    const buttons = [
      h("button", { type: "button", class: "rec-start", onclick: act("toggle") }, icon("mic", 21), "Dictate"),
      h("button", { type: "button", class: "rec-cancel", "aria-label": "Cancel", onclick: act("cancel") }, icon("close", 18)),
      bars,
      time2,
      h("button", { type: "button", class: "rec-finish", "aria-label": "Finish", onclick: act("finish") }, icon("check", 20))
    ];
    $("recorder").append(...buttons);
    $("recorder").addEventListener("pointerdown", (e) => e.preventDefault());
    $("recorder").addEventListener("mousedown", (e) => e.preventDefault());
    const tick = () => {
      const s = Math.floor((Date.now() - startedAt) / 1e3);
      time2.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    };
    function show(state4) {
      if (state4.phase !== "idle" && phase === "idle") hideNotice();
      if (state4.phase === "recording" && phase !== "recording") {
        startedAt = Date.now();
        meter2.start();
        clock = setInterval(tick, 250);
        tick();
      } else if (state4.phase !== "recording" && phase === "recording") {
        meter2.stop();
        clearInterval(clock);
      }
      phase = state4.phase;
      $("recorder").dataset.phase = phase;
      changed();
    }
    voice.on("dictation", show);
    voice.on("level", (level) => meter2.push(level));
    voice.on("notice", (notice) => showNotice(notice, open));
    voice.on("ask", async ({ id, name, arg }) => voice.answer({ id, value: await ANSWERS[name](arg) }));
    return show;
  }

  // mobile/ui/setup.js
  var state2 = null;
  var step = 0;
  var steps = [];
  var offState = () => {
  };
  var onEnd = () => {
  };
  var at = "account";
  async function next() {
    const { leave } = steps[step];
    if (leave && !await leave()) return;
    if (step === steps.length - 1) return void finish();
    step++;
    draw();
  }
  var button = (label, onclick, dark = true) => h("button", { type: "button", class: `btn${dark ? " btn-dark" : ""}`, onclick }, label);
  var ask = (kind) => () => voice.permission({ kind });
  var check = (ok, title, text, end) => h(
    "div",
    { class: `ob-check${ok ? " ok" : ""}` },
    icon(ok ? "check" : "lock", 22),
    h("div", {}, h("strong", {}, title), h("span", { class: "soft small" }, text)),
    !ok && end
  );
  var numbered = (...items2) => h("ol", { class: "ob-list" }, items2.map((item) => h("li", {}, item)));
  var account = {
    ready: () => Boolean(state2.account),
    body: () => [
      h("h1", {}, "Write with your voice, in every app"),
      h("p", { class: "soft" }, "Tap, speak, done. JAR Auris types what you said wherever your cursor is."),
      state2.account ? check(true, "You are signed in", state2.account.email || "with an API key") : signInForm(next),
      h("div", { class: "privacy" }, icon("lock", 18), h("span", {}, "Your recordings go to the J.A.R. Medical transcription service over an encrypted connection, under the conditions you accepted. Don’t dictate confidential information such as patient data."))
    ]
  };
  var microphone = {
    ready: () => state2.permissions.microphone === "granted",
    body: () => {
      const denied = state2.permissions.microphone === "denied";
      const granted = state2.permissions.microphone === "granted";
      return [
        h("h1", {}, "Let it hear you"),
        h("p", { class: "soft" }, "The microphone is only on while you are dictating."),
        check(granted, "Microphone", granted ? "Allowed" : denied ? "Access is off. Turn it on in the settings of this app." : "Your phone asks you once.", button(denied ? "Open settings" : "Allow", ask("microphone")))
      ];
    }
  };
  var keyboard = {
    ready: () => state2.permissions.keyboard,
    body: () => [
      h("h1", {}, "Add the JAR Auris keyboard"),
      h("p", { class: "soft" }, "It works in every app that has a text field."),
      numbered("Open the settings of this app and tap Keyboards.", "Turn on JAR Auris.", "Turn on Allow Full Access and confirm."),
      check(state2.permissions.keyboard, "Keyboard", state2.permissions.keyboard ? "Added" : "Not added yet", button("Open settings", ask("keyboard"))),
      h("div", { class: "privacy" }, icon("lock", 18), h("span", {}, "iOS only lets keyboards use the microphone and the internet with Full Access. This keyboard sends your recordings and nothing else. What you type stays on this iPhone."))
    ]
  };
  var service = {
    ready: () => state2.permissions.service,
    body: () => [
      h("h1", {}, "Dictate in every app"),
      h("p", { class: "soft" }, "Next to every text field, JAR Auris shows a small microphone button. Android calls this an accessibility service."),
      h("div", { class: "privacy" }, icon("lock", 18), h("span", {}, "The service notices when you are in a text field, reads the few characters around your cursor to place spaces correctly, and inserts your dictation. It also sees which app you are in, for your style and your history. All of this stays on your phone, and password fields are left alone.")),
      check(state2.permissions.service, "JAR Auris service", state2.permissions.service ? "On" : "Tap “JAR Auris” in the list and turn it on.", button("Agree and open", ask("service"))),
      !state2.permissions.service && h(
        "details",
        { class: "ob-help" },
        h("summary", {}, "Android says “Restricted setting”"),
        h("p", { class: "soft" }, "This happens when the app was not installed from an app store. Open the app info, tap ⋮ at the top right and choose “Allow restricted settings”. Then try again."),
        button("Open app info", ask("app-info"), false)
      )
    ]
  };
  var languages = {
    body: () => [
      h("h1", {}, "Which languages do you speak?"),
      h("p", { class: "soft" }, "Naming them makes recognition more reliable than guessing each time."),
      h("div", { class: "ob-check" }, icon("style", 22), h("div", {}, h("strong", {}, languageSummary(state2.settings.languages))), button("Choose", () => chooseLanguages(state2), false))
    ]
  };
  var tryIt = {
    live: true,
    // must not be drawn again while the user is typing
    body: () => [
      h("h1", {}, "Your first dictation"),
      state2.platform === "ios" ? numbered("Tap the text field.", "Hold 🌐 and choose JAR Auris.", "Tap the microphone, answer the message and tap ✓.") : numbered("Tap the text field.", "Tap the round button at the edge of the screen and answer the message.", "Tap ✓. You can also hold the button while you speak."),
      h(
        "div",
        { class: "ob-chat" },
        h("div", { class: "bubble" }, "Hey, how did the exercise go today?"),
        h("textarea", { class: "area", "aria-label": "Your answer", placeholder: "Your answer appears here" })
      )
    ]
  };
  function footer() {
    if (steps[step].foot) return void $("setupFoot").replaceChildren(...steps[step].foot(next));
    const last = step === steps.length - 1;
    const ready = steps[step].ready?.() ?? true;
    $("setupFoot").replaceChildren(
      step ? h("button", { type: "button", class: "btn btn-text", onclick: () => {
        step--;
        draw();
      } }, "Back") : h("span"),
      ready ? button(last ? "Finish" : "Continue", next) : h("button", { type: "button", class: "btn btn-text", onclick: next }, "Later")
    );
  }
  function draw() {
    $("setup").replaceChildren(
      h("div", { class: "ob-steps", role: "progressbar", "aria-valuenow": step + 1, "aria-valuemax": steps.length, "aria-label": "Setup" }, steps.map((_, i) => h("span", { class: i <= step ? "done" : "" }))),
      h("div", { class: "ob-body" }, steps[step].body()),
      h("div", { class: "ob-foot", id: "setupFoot" })
    );
    $("setup").scrollTop = 0;
    footer();
  }
  function cover(on) {
    $("setup").hidden = !on;
    for (const id of ["sheet", "recorder", "tabs"]) $(id).inert = on;
  }
  async function finish() {
    offState();
    if (at !== "conditions") await voice.settings({ onboarded: true });
    cover(false);
    $("setup").replaceChildren();
    onEnd();
  }
  function startSetup(now, done, from = "account") {
    state2 = now;
    at = from;
    onEnd = done;
    const system = state2.platform === "ios" ? keyboard : service;
    const conditions = conditionsStep(state2, draw);
    steps = at === "conditions" ? [conditions] : [...accepted(state2.settings) ? [] : [conditions], account, microphone, system, languages, tryIt];
    step = at === "system" && accepted(state2.settings) ? steps.indexOf(system) : 0;
    cover(true);
    offState();
    offState = voice.on("state", (now2) => {
      const relevant = (s) => JSON.stringify([s.account, s.permissions, s.settings.languages]);
      const changed = relevant(now2) !== relevant(state2);
      state2 = now2;
      if (!changed) return;
      if (steps[step].live) footer();
      else draw();
    });
    draw();
  }

  // mobile/ui/phone.js
  var state3 = null;
  var ios = () => state3.platform === "ios";
  var button2 = (label, onclick) => h("button", { type: "button", class: "btn", onclick }, label);
  var banner = () => [
    h("h2", { class: "serif" }, ios() ? "Hold 🌐 and choose JAR Auris" : "Tap the button next to your text"),
    h("p", {}, ios() ? "Then tap the microphone and speak. Your words appear where the cursor is, in any app." : "It appears in any app when you are in a text field. Tap once and speak, or hold it while you talk.")
  ];
  function problems() {
    const p = state3.permissions;
    const list = [];
    const add = (title, text, label, onclick) => list.push(h(
      "div",
      { class: "notice" },
      icon("alert", 20),
      h("div", {}, h("strong", {}, title), h("span", { class: "soft" }, text)),
      button2(label, onclick)
    ));
    if (!state3.account) add("Sign in to start dictating", "With your J.A.R. Medical account.", "Sign in", () => go("settings"));
    if (p.microphone === "denied") add("Microphone access is off", "Turn it on in the settings of this app.", "Open", () => voice.permission({ kind: "microphone" }));
    if (p.microphone === "not-determined") add("Microphone access is missing", "Your phone asks you once.", "Allow", () => voice.permission({ kind: "microphone" }));
    if (p.keyboard === false) add("The keyboard is not added yet", "Tap Keyboards, then turn on JAR Auris and Full Access.", "Open", () => voice.permission({ kind: "keyboard" }));
    if (p.service === false) add("The dictation button is off", "Turn on the JAR Auris accessibility service.", "Turn on", () => startSetup(state3, () => go("home"), "system"));
    return list;
  }
  var BUBBLE_SIZES = [[0.7, "Small"], [0.85, "Normal"], [1, "Large"], [1.15, "Extra large"]];
  var question = (q, a) => h("details", {}, h("summary", {}, q), h("p", {}, a));
  var say = (words2, result) => h("div", { class: "line" }, h("div", {}, words2), h("span", { class: "muted" }, result));
  var settings = {
    drawn: "",
    build(root) {
      this.root = root;
      root.classList.add("help");
    },
    update() {
      const key2 = JSON.stringify([state3.settings, state3.account, state3.permissions]);
      if (key2 === this.drawn) return;
      this.drawn = key2;
      const size = h(
        "select",
        { class: "select", "aria-label": "Size of the button", value: state3.settings.bubbleSize, onchange: (e) => save({ bubbleSize: Number(e.target.value) }) },
        BUBBLE_SIZES.map(([value, label]) => h("option", { value }, label))
      );
      this.root.replaceChildren(...[
        subHead("Settings"),
        h("h4", {}, "Account"),
        ...accountSettings(state3, () => go("dashboard")),
        h("h4", {}, "Dictation"),
        group(
          modelSetting(state3),
          setting("Languages", languageSummary(state3.settings.languages), button2("Change", () => chooseLanguages(state3))),
          ios() && setting("Keyboard", !state3.permissions.keyboard ? "Not added yet" : state3.permissions.keyboardSeen ? "Ready" : "Added. Allow Full Access, too.", button2("Open settings", () => voice.permission({ kind: "keyboard" }))),
          !ios() && switchFor(state3, "showBubble", "Dictation button", "Shown in other apps while you are in a text field. Drag it to another place, or down to the bottom to hide it for 10 minutes."),
          !ios() && state3.settings.showBubble && setting("Size of the button", "", size),
          switchFor(state3, "haptics", "Vibration", "A short tap at the start and the end.")
        ),
        ...textSettings(state3),
        ...privacySettings(state3),
        h("h2", {}, "Say it"),
        h(
          "div",
          { class: "card" },
          say("“new line” or “neue Zeile”", "New line"),
          say("“new paragraph” or “neuer Absatz”", "Blank line"),
          say("“bullet point” or “Stichpunkt”", "List"),
          say("“checkbox” or “Kontrollkästchen”", "Checklist"),
          say("“press enter” or “Enter drücken”, at the end", state3.settings.pressEnterCommand ? "Sends" : "Off")
        ),
        h("h2", {}, "If something doesn’t work"),
        ...ios() ? [
          question("The keyboard doesn’t show the microphone", "Allow Full Access: Settings, Apps, JAR Auris, Keyboards. Password fields and some banking apps never allow other keyboards."),
          question("The keyboard opens this app when I tap the microphone", "Then iOS didn’t let the keyboard record by itself. Dictation starts here instead. Go back to your app, speak, and tap ✓ on the keyboard.")
        ] : [
          question("The button doesn’t appear", "Tap into a text field first. It stays away from password and number fields. If it is missing everywhere, turn the JAR Auris service off and on in the accessibility settings."),
          question("The button disappears after a while", "Some phones stop apps to save battery. Open the app info, tap Battery and choose “Unrestricted”."),
          question("The text is copied but not inserted", "A few apps don’t accept text from others. Hold your finger in the text field and choose Paste.")
        ],
        question("Words are recognised wrongly", "Add them to the Dictionary, and choose your languages above. A single language is recognised more reliably than automatic detection."),
        question("A dictation failed", "The recording stays on this phone. Open Home and tap Retry."),
        question("How do I get my notes onto another device?", "Settings, On this device, Backup. The file contains your notes, dictionary, snippets and history. Restore it on the other phone or computer."),
        h("div", { class: "row foot" }, button2("Run setup again", () => startSetup(state3, () => go("home"))), h("span", { class: "muted small" }, versionName(state3)))
      ]);
    }
  };
  var TABS = { home: ["Home", home], notes: ["Notes", notes], dictionary: ["Dictionary", dictionary], snippets: ["Snippets", snippets], style: ["Style", style] };
  var PAGES = { ...TABS, insights: ["Insights", insights], dashboard: ["Dashboard", dashboard], settings: ["Settings", settings] };
  var subHead = (title, ...more) => h("header", { class: "page-head page-head--sub" }, iconButton("back", "Back", () => goBack()), h("h1", {}, title), ...more);
  var current = null;
  var before = [];
  function showRecorder() {
    $("recorder").hidden = !TABS[current] && $("recorder").dataset.phase === "idle";
  }
  function goBack() {
    go(before.pop() || "home", true);
  }
  function go(name, back = false) {
    const changed = name !== current;
    if (TABS[name]) before = [];
    else if (changed && !back && current) before.push(current);
    current = name;
    for (const id of Object.keys(PAGES)) $(`page-${id}`).hidden = id !== name;
    for (const id of Object.keys(TABS)) {
      if (id === name) $(`tab-${id}`).setAttribute("aria-current", "page");
      else $(`tab-${id}`).removeAttribute("aria-current");
    }
    const [, view] = PAGES[name];
    if (!view.built) {
      view.built = true;
      view.build($(`page-${name}`));
    }
    view.update();
    showRecorder();
    if (changed) $("sheet").scrollTop = 0;
  }
  function askForConditions() {
    if (!state3.settings.onboarded || !state3.account || accepted(state3.settings) || !$("setup").hidden) return;
    for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
    startSetup(state3, () => go("home"), "conditions");
  }
  function setState(next2) {
    state3 = next2;
    updatePages(state3);
    if (current) {
      go(current);
      askForConditions();
    }
  }
  window.JarPage.back = () => {
    const dialog = [...document.querySelectorAll("dialog")].pop();
    const setupBack = !$("setup").hidden && [...$("setup").querySelectorAll(".ob-foot button")].find((b) => b.textContent === "Back");
    if (dialog) dialog.close();
    else if (!$("setup").hidden) {
      if (!setupBack) return false;
      setupBack.click();
    } else if (current === "notes" && $("page-notes").dataset.view === "note") $("page-notes").querySelector(".editor-bar .icon-btn").click();
    else if (current !== "home") goBack();
    else return false;
    return true;
  };
  var tallest = 0;
  function fit() {
    if (window.innerWidth !== fit.width) tallest = 0;
    fit.width = window.innerWidth;
    tallest = Math.max(tallest, window.innerHeight);
    document.body.classList.toggle("typing", window.innerHeight < tallest - 140);
  }
  window.addEventListener("resize", fit);
  async function start() {
    setUpPages({
      banner,
      problems,
      go,
      signIn: () => go("settings"),
      headButton: iconButton("settings", "Settings", () => go("settings")),
      insightsHead: subHead("Insights", h("button", { type: "button", class: "btn", onclick: () => go("dashboard") }, "Dashboard")),
      dashboardHead: subHead("Dashboard")
    });
    setState(await voice.state());
    document.body.dataset.platform = state3.platform;
    $("tabs").append(...Object.entries(TABS).map(([id, [label]]) => h("button", { type: "button", id: `tab-${id}`, onclick: () => go(id) }, icon(id, 22), label)));
    $("page-home").addEventListener("click", (e) => {
      if (e.target.closest(".stats")) go("insights");
    });
    const draw2 = setUpRecorder((action) => go(action === "microphone" ? "home" : "settings"), () => showRecorder());
    fit();
    go("home");
    draw2(state3.dictation);
    if (!state3.settings.onboarded) startSetup(state3, () => go("home"));
    else askForConditions();
    voice.on("state", setState);
    voice.on("history-changed", () => home.load());
    let forKeyboard = 0;
    const session = (phase2) => {
      $("session").hidden = phase2 === "idle" || Date.now() - forKeyboard > 5e3 && $("session").hidden;
    };
    voice.on("open", ({ page }) => {
      if (page === "session") {
        forKeyboard = Date.now();
        session($("recorder").dataset.phase);
      } else if (PAGES[page]) go(page);
    });
    voice.on("dictation", ({ phase: phase2 }) => session(phase2));
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void voice.refresh();
    });
    void voice.refresh();
  }
  void start();
})();
