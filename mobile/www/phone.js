(() => {
  // mobile/ui/bridge.js
  var CALLS = ["state", "history", "status", "settings", "signIn", "useKey", "signOut", "save", "remove", "entry", "clearHistory", "export", "permission", "refresh", "dictate", "openPortal", "answer"];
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
    if (countWords(out) > 3 && /[\p{L}\p{N}]$/u.test(out)) out += style2 === "excited" ? "!" : ".";
    return out;
  }
  function wordsPattern(phrase) {
    return phrase.trim().split(/\s+/).map(escapeRe).join("[\\s-]+");
  }
  var sameForm = (s) => String(s).toLowerCase().replace(/[\s-]+/g, " ").trim();
  var TERM = new RegExp(".\\p{Lu}|\\d", "u");
  function applyDictionary(text, dictionary2) {
    const words = /* @__PURE__ */ new Map();
    for (const { word: raw, from = [], source } of dictionary2) {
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
  function applySnippets(text, snippets2) {
    const list = snippets2.filter((s) => String(s.trigger || "").trim() && s.text).sort((a, b) => b.trigger.length - a.trigger.length);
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
  function processTranscript(raw, {
    language = "",
    dictionary: dictionary2 = [],
    snippets: snippets2 = [],
    style: style2 = "formal",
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
    text = applyStyle(text.replace(/^[ \t]+|[ \t]+$/g, ""), style2);
    const d = applyDictionary(text, dictionary2);
    fixes += d.fixes;
    const s = applySnippets(d.text, snippets2);
    const out = /\S/.test(s.text) ? s.text : "";
    return { text: out, words: countWords(out), fixes, snippets: s.used, pressEnter };
  }
  var CALENDAR = new RegExp("^(?:\\p{L}+(?:day|tag)|mittwoch|januar|january|februar|february|märz|march|april|mai|may|juni|june|juli|july|august|september|oktober|october|november|dezember|december)$", "iu");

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
    scratchpad: "M6 3.5h12A1.5 1.5 0 0 1 19.5 5v9L13.5 20.5H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5zM13.5 20.5V14h6M8.5 8.5h7M8.5 12h3",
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
  function toast(text, { error = false } = {}) {
    const box = $("toast");
    box.textContent = text;
    box.className = `toast show${error ? " toast--error" : ""}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      box.className = "toast";
    }, error ? 6e3 : 3e3);
  }
  async function attempt(action, arg, { onError = (m) => toast(m, { error: true }) } = {}) {
    const r = await voice[action](arg);
    if (r?.ok) return r.value ?? true;
    onError(r?.error || "That didn’t work.");
    return null;
  }
  function openDialog(build, { className = "", onclose = () => {
  } } = {}) {
    const dialog = h("dialog", { class: `dialog ${className}` });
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
    return dialog;
  }
  function actionSheet(actions) {
    openDialog((close) => h("div", { class: "dialog-body" }, actions.map(([name, label, run]) => h("button", { type: "button", class: "nav-item", onclick: () => {
      close();
      run();
    } }, icon(name, 20), label))), { className: "dialog--actions" });
  }
  function confirmDialog({ title: title2, text, confirm, danger = false }) {
    return new Promise((resolve) => {
      let answer = false;
      openDialog(
        (close) => h(
          "div",
          { class: "dialog-body" },
          h("h2", {}, title2),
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
  function formDialog({ title: title2, fields, submit, save: save2 }) {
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
      h("h2", {}, title2),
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
  function duration(ms) {
    const min = Math.round(ms / 6e4);
    if (min < 1) return ms > 0 ? "< 1 min" : "0 min";
    return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
  }
  function niceMax(v) {
    if (v <= 10) return 10;
    const step2 = 10 ** Math.floor(Math.log10(v));
    return [1, 2, 4, 5, 10].map((m) => m * step2).find((m) => m >= v);
  }
  var tile = (label, value, note, unit) => h("div", { class: "tile" }, h("span", {}, label), h("strong", {}, value, unit && h("small", {}, unit)), h("em", {}, note));
  var tip = null;
  function hover(el, value, text) {
    el.addEventListener("pointerenter", () => {
      tip?.remove();
      tip = h("div", { class: "tip" }, h("b", {}, value), h("span", {}, text));
      document.body.append(tip);
      const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
      tip.style.left = `${Math.max(8, Math.min(innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2))}px`;
      tip.style.top = `${Math.max(8, r.top - t.height - 7)}px`;
    });
    el.addEventListener("pointerleave", () => {
      tip?.remove();
      tip = null;
    });
    return el;
  }
  function dailyColumns(days) {
    const range = daysBack(30);
    const values = range.map((d) => days[key(d)]?.words || 0);
    const max = niceMax(Math.max(...values));
    const chart = h(
      "div",
      { class: "columns", role: "img", "aria-label": `Words per day for the last 30 days, highest ${number(Math.max(...values))}` },
      [0, 0.5, 1].map((f) => {
        const line = h("div", { class: "grid" }, h("b", {}, number(max * f)));
        line.style.bottom = `${f * 100}%`;
        return line;
      }),
      h("div", { class: "bars" }, range.map((d, i) => {
        const bar = h("i");
        bar.style.height = values[i] ? `max(3px, ${values[i] / max * 100}%)` : "0";
        return hover(h("div", {}, bar), plural(values[i], "word"), d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }));
      }))
    );
    return [chart, h("div", { class: "x-axis" }, [0, 10, 20, 29].map((i) => h("span", {}, i === 29 ? "Today" : short(range[i]))))];
  }
  var weeksShown = () => innerWidth < 600 ? 20 : 40;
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
      const words = days[key(d)]?.words || 0;
      const cell = h("i", { class: words ? `lvl${Math.min(4, Math.ceil(words / top * 4))}` : "" });
      cell.style.gridColumn = column;
      cell.style.gridRow = i % 7 + 2;
      cells.push(hover(cell, plural(words, "word"), d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })));
    });
    return [
      h("div", { class: "calendar", role: "img", "aria-label": `Activity over the last ${weeks} weeks` }, cells),
      h("div", { class: "scale" }, "Less", ["", "lvl1", "lvl2", "lvl3", "lvl4"].map((c) => h("i", { class: c })), "More")
    ];
  }
  function ranked(entries) {
    const top = entries.sort((a, b) => b[1] - a[1]).slice(0, 6);
    if (!top.length) return h("p", { class: "muted" }, "Nothing dictated yet.");
    return h("div", { class: "rank" }, top.map(([name, words]) => {
      const bar = h("i");
      bar.style.width = `${words / top[0][1] * 100}%`;
      return h("div", {}, h("span", { title: name }, name), h("b", {}, number(words)), bar);
    }));
  }
  var table = (days) => h("div", { class: "table-scroll" }, h(
    "table",
    {},
    h("thead", {}, h("tr", {}, ["Day", "Words", "Dictations", "Spoken"].map((t) => h("th", {}, t)))),
    h("tbody", {}, Object.keys(days).filter((d) => days[d].count).sort().reverse().map((d) => h(
      "tr",
      {},
      h("td", {}, (/* @__PURE__ */ new Date(`${d}T12:00:00`)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })),
      h("td", {}, number(days[d].words)),
      h("td", {}, number(days[d].count)),
      h("td", {}, duration(days[d].ms))
    )))
  ));
  var asTable = false;
  function renderInsights(root, s, where) {
    tip?.remove();
    const saved = Math.max(0, s.words / TYPING_WPM * 6e4 - s.ms);
    const jar = s.backends["jar-compute"] || 0;
    const cloud = s.requests - jar;
    const block = (title2, ...content) => h("section", { class: "block" }, h("div", { class: "block-head" }, h("h2", {}, title2)), content);
    const daily = h(
      "section",
      { class: "block" },
      h(
        "div",
        { class: "block-head" },
        h("h2", {}, "Words per day"),
        h("button", { type: "button", class: "btn btn-text small", onclick: () => {
          asTable = !asTable;
          renderInsights(root, s, where);
        } }, asTable ? "Show chart" : "Show table")
      ),
      asTable ? table(s.days) : dailyColumns(s.days)
    );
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
      daily,
      block("Activity", calendar(s.days)),
      where.apps ? h(
        "div",
        { class: "two" },
        block("Where you dictate", ranked(Object.entries(s.categories).map(([k, v]) => [CATEGORY[k] || k, v]))),
        block("Most used apps", ranked(Object.entries(s.apps)))
      ) : "",
      block("J.A.R. API usage", h(
        "div",
        { class: "tiles" },
        tile("Requests", number(s.requests), `from ${where.device}`),
        tile("Audio sent", duration(s.audioMs), "transcribed speech"),
        tile("Average response", s.requests ? (s.latencyMs / s.requests / 1e3).toFixed(1) : "–", "from sending to text", s.requests ? "s" : ""),
        tile("Transcribed by", s.requests ? `${Math.round(jar / s.requests * 100)}%` : "–", `J.A.R. computers ${number(jar)}, cloud ${number(cloud)}`, s.requests ? "J.A.R." : "")
      ))
    );
  }

  // app/renderer/notes.js
  var title = (text) => text.trim().split("\n")[0].slice(0, 80) || "Empty note";
  function createNotes(root, { floating = false, phone = false } = {}) {
    let notes2 = [];
    let id = null;
    let timer = 0;
    let saving = Promise.resolve();
    const area = h("textarea", { placeholder: "Type or dictate a quick note…", "aria-label": "Note", spellcheck: "false", autofocus: true, oninput: () => {
      clearTimeout(timer);
      timer = setTimeout(save2, 400);
    } });
    const info = h("span");
    function save2() {
      clearTimeout(timer);
      timer = 0;
      saving = saving.then(async () => {
        if (id === null && !area.value.trim()) return;
        const r = await voice.save({ kind: "notes", entry: { id, text: area.value } });
        if (r.ok && id !== r.value.id) {
          id = r.value.id;
          draw2();
        }
      });
      return saving;
    }
    async function open(next2) {
      if (timer) void save2();
      await saving;
      id = next2;
      area.value = notes2.find((n) => n.id === id)?.text || "";
      draw2();
      show("note");
      area.focus();
    }
    function show(view) {
      if (phone) root.dataset.view = view;
    }
    async function remove() {
      if (area.value.trim() && !await confirmDialog({ title: "Delete this note?", text: "It can’t be restored.", confirm: "Delete", danger: true })) return;
      clearTimeout(timer);
      timer = 0;
      await saving;
      if (id) await voice.remove({ kind: "notes", id });
      if (phone) {
        id = null;
        area.value = "";
        show("list");
      } else await open(notes2.find((n) => n.id !== id)?.id ?? null);
    }
    const list = h("div", { class: "notes-list" });
    const picker = h("select", { class: "select", "aria-label": "Open note", onchange: () => open(picker.value || null) });
    const newButton = iconButton("plus", "New note", () => open(null));
    const deleteButton = iconButton("trash", "Delete note", remove);
    if (floating) {
      root.append(h("div", { class: "scratch-bar" }, picker, newButton, deleteButton), h("div", { class: "editor" }, area));
    } else {
      root.append(h(
        "div",
        { class: "notes" },
        h("div", { class: "notes-side" }, h("header", {}, h("h1", {}, phone ? "Notes" : "Scratchpad"), newButton), list),
        h("div", { class: "editor" }, h(
          "div",
          { class: "editor-bar" },
          phone && iconButton("back", "All notes", () => {
            if (timer) void save2();
            area.blur();
            show("list");
          }),
          info,
          !phone && iconButton("float", "Open in a small window", () => voice.dictate({ action: "scratchpad" })),
          deleteButton
        ), area)
      ));
      show("list");
    }
    function draw2() {
      const note = notes2.find((n) => n.id === id);
      info.textContent = note ? `Edited ${dayLabel(note.at).toLowerCase()}` : "New note";
      deleteButton.disabled = !note;
      if (phone && !notes2.length) list.replaceChildren(h("div", { class: "empty" }, h("strong", {}, "No notes yet"), "Tap + and dictate your first one."));
      else list.replaceChildren(...notes2.map((n) => h(
        "button",
        { type: "button", class: "note", "aria-current": String(n.id === id), onclick: () => open(n.id) },
        h("strong", {}, title(n.text)),
        h("small", {}, dayLabel(n.at))
      )));
      picker.replaceChildren(...note ? [] : [h("option", { value: "" }, "New note")], ...notes2.map((n) => h("option", { value: n.id }, title(n.text))));
      picker.value = id || "";
    }
    let first = true;
    return {
      update(next2) {
        notes2 = [...next2].sort((a, b) => b.at - a.at);
        if (first) {
          first = false;
          if (!phone) {
            id = notes2[0]?.id ?? null;
            area.value = notes2[0]?.text || "";
          }
        } else if (!timer && id) {
          const note = notes2.find((n) => n.id === id);
          if (!note && phone) {
            id = null;
            area.value = "";
            show("list");
          } else if (!note) {
            id = notes2[0]?.id ?? null;
            area.value = notes2[0]?.text || "";
          } else if (document.activeElement !== area && area.value !== note.text) area.value = note.text;
        }
        draw2();
      }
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
  var onPhone = () => state.platform === "ios" || state.platform === "android";
  var here = () => onPhone() ? "this device" : "this computer";
  var pageHead = (title2, ...actions) => h("header", { class: "page-head" }, h("h1", {}, title2), h("div", { class: "row" }, actions));
  var searchBox = (label, oninput) => h(
    "div",
    { class: "search" },
    icon("search", 16),
    h("input", { type: "search", class: "input", placeholder: label, "aria-label": label, oninput: (e) => oninput(e.target.value) })
  );
  var empty = (title2, text) => h("div", { class: "empty" }, h("strong", {}, title2), text);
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
      this.notices.replaceChildren(...shell.problems());
      this.banner.replaceChildren(...shell.banner());
    },
    async load() {
      if (!this.list || this.editing) return;
      const { total, items } = await voice.history({ q: this.q, limit: this.limit });
      if (this.editing) return;
      if (!total) {
        const off = state.settings.retention === "never";
        this.list.replaceChildren(this.q ? empty("No matches", "Try another word.") : off ? empty("History is off", `Dictations aren’t kept on ${here()}. You can change this in Settings, Data and privacy.`) : empty("Nothing here yet", "Your dictations will show up here, so nothing gets lost."));
        return;
      }
      const days = /* @__PURE__ */ new Map();
      for (const e of items) {
        const day = dayLabel(e.at);
        if (!days.has(day)) days.set(day, []);
        days.get(day).push(e);
      }
      this.list.replaceChildren(...[...days].flatMap(([label, entries]) => [
        h("div", { class: "day" }, label),
        h("div", { class: "card" }, entries.map((e) => this.row(e)))
      ]), total > items.length ? h("p", {}, h("button", { type: "button", class: "btn btn-text", onclick: () => {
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
        e.raw && e.raw !== e.text && ["original", "Copy the unedited transcript", async () => {
          if (await act("copy-raw")) toast("Unedited transcript copied");
        }],
        ["trash", "Delete", remove]
      ].filter(Boolean);
      const row = h(
        "div",
        { class: "entry" },
        h("time", {}, time(e.at)),
        h("div", {}, h("p", { class: "said", onclick: onPhone() && copy }, e.text), e.app?.name && h("p", { class: "meta" }, e.app.name)),
        h("div", { class: "acts" }, onPhone() ? iconButton("more", "More", () => actionSheet(actions)) : actions.map((a) => iconButton(...a)))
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
        pageHead("Dictionary", h("button", { type: "button", class: "btn btn-dark", onclick: () => this.edit() }, "Add word")),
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
      const words = state.dictionary.filter((e) => `${e.word} ${e.from.join(" ")}`.toLowerCase().includes(this.q));
      this.list.replaceChildren(words.length ? h("div", { class: "card" }, words.map((e) => h(
        "div",
        { class: "line" },
        h("div", {}, e.word, e.from.length > 0 && h("span", { class: "muted" }, ` · replaces ${e.from.join(", ")}`)),
        e.source === "learned" && h("span", { class: "tag", title: "Added from one of your corrections" }, "Learned"),
        h("div", { class: "acts" }, iconButton("edit", `Edit ${e.word}`, () => this.edit(e)), iconButton("trash", `Delete ${e.word}`, () => voice.remove({ kind: "dictionary", id: e.id })))
      ))) : this.q ? empty("No matches", "Try another word.") : empty("No words yet", "Add a word, or correct a dictation on Home and it is added for you."));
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
            h("span", { class: "chip" }, h("b", {}, "meeting link"), " → https://…")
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
      const items = state.snippets.filter((s) => `${s.trigger} ${s.text}`.toLowerCase().includes(this.q));
      this.list.replaceChildren(items.length ? h("div", { class: "card" }, items.map((s) => h(
        "div",
        { class: "line" },
        h("div", {}, h("strong", {}, s.trigger), h("span", { class: "full" }, s.text)),
        h("div", { class: "acts" }, iconButton("edit", `Edit ${s.trigger}`, () => this.edit(s)), iconButton("trash", `Delete ${s.trigger}`, () => this.remove(s)))
      ))) : this.q ? empty("No matches", "Try another word.") : empty("No snippets yet", "Add a phrase and the text it stands for."));
    },
    async remove(entry) {
      if (await confirmDialog({ title: `Delete “${entry.trigger}”?`, text: "The phrase and its text are removed.", confirm: "Delete", danger: true })) void voice.remove({ kind: "snippets", id: entry.id });
    },
    edit(entry) {
      formDialog({
        title: entry ? "Edit snippet" : "Add snippet",
        submit: entry ? "Save" : "Add",
        fields: [
          field("When I say", h("input", { class: "input", name: "trigger", maxlength: 80, required: true, autofocus: true, placeholder: "my office address", value: entry?.trigger || "" })),
          field("Insert", h("textarea", { class: "area", name: "text", required: true, maxlength: 1e4, value: entry?.text || "" }))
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
      this.view = createNotes(root, { phone: onPhone() });
    },
    update() {
      this.view.update(state.notes);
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

  // app/renderer/settings-parts.js
  var setting = (title2, text, ...end) => h("div", { class: "setting" }, h("div", {}, h("strong", {}, title2), text && h("small", {}, text)), h("div", { class: "end" }, end));
  var group = (...rows) => h("div", { class: "group" }, rows);
  var save = (patch) => attempt("settings", patch);
  var switchFor = (from, key2, title2, text) => setting(title2, text, toggle(title2, from.settings[key2], (on) => save({ [key2]: on })));
  var onPhone2 = (from) => from.platform === "ios" || from.platform === "android";
  var device = (from) => onPhone2(from) ? "device" : "computer";
  var textSettings = (from) => [
    h("h4", {}, "Text"),
    group(
      switchFor(from, "removeFillers", "Remove filler words", "Such as um, uh, äh and ähm."),
      switchFor(from, "layoutCommands", "Spoken line breaks", "Say “new line” or “new paragraph”."),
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
  function signInForm(done = () => {
  }) {
    const error = h("p", { class: "error", role: "alert" });
    let byKey = false;
    const root = h("div");
    const submit = (action, values) => async (e) => {
      e.preventDefault();
      const button3 = e.currentTarget.querySelector("[type=submit]");
      const data = values(new FormData(e.currentTarget));
      button3.disabled = true;
      error.textContent = "";
      const ok = await attempt(action, data, { onError: (m) => {
        error.textContent = m;
      } });
      button3.disabled = false;
      if (ok) done();
    };
    const portal = (hash, text) => h("button", { type: "button", class: "btn btn-text", onclick: () => window.jarCompute.openPortal(hash) }, text);
    function draw2() {
      const swap = h("button", { type: "button", class: "btn btn-text", onclick: () => {
        byKey = !byKey;
        error.textContent = "";
        draw2();
      } }, byKey ? "Sign in with email" : "Use an API key");
      const links = (...items) => h("div", { class: "links" }, items);
      const social = (label) => h("button", { type: "button", class: "btn", onclick: async () => {
        error.textContent = "";
        root.replaceChildren(
          h("p", {}, "Finish signing in with " + label + " in your browser."),
          h("button", { type: "button", class: "btn", onclick: () => voice.cancelLogin() }, "Cancel")
        );
        const ok = await attempt("signIn", { provider: label.toLowerCase() }, { onError: (m) => {
          error.textContent = m;
        } });
        if (ok) done();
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
          h("small", {}, "Create one on jar-medical.tech, for example if you sign in there with Google.")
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
  function accountSettings(from, ...more) {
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
        h("div", { class: "setting" }, h("div", {}, h("strong", {}, "Transcription service"), status))
      ),
      ...more,
      h("p", { class: "muted small footnote" }, "You can see and revoke your keys on jar-medical.tech.")
    ];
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
        setting("Delete history", "Your statistics stay.", h("button", { type: "button", class: "btn btn-text danger", onclick: async () => {
          if (await confirmDialog({ title: "Delete all dictations?", text: `This removes the whole history from this ${device(from)}. It can’t be undone.`, confirm: "Delete all", danger: true })) {
            await voice.clearHistory();
            toast("History deleted");
          }
        } }, "Delete…"))
      ),
      h("h4", {}, "What is sent"),
      h("p", { class: "soft" }, `Each recording and your dictionary words go over an encrypted connection to the J.A.R. Medical transcription service. The service can store the audio and the text, and the J.A.R. team decides how long.${seesApp ? ` The name of the app you dictate into stays on this ${device(from)}.` : ""}`),
      h("p", { class: "soft footnote" }, "Don’t dictate confidential information such as patient data.")
    ];
  }

  // app/renderer/audio.js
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

  // mobile/ui/recorder.js
  var ACTIONS = { undo: "Undo", retry: "Retry", account: "Sign in", microphone: "Microphone" };
  var phase = "idle";
  var startedAt = 0;
  var clock = 0;
  var noticeTimer = 0;
  var field2 = null;
  var isField = (el) => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement && ["text", "search", ""].includes(el.type);
  document.addEventListener("focusin", (e) => {
    if (isField(e.target)) field2 = e.target;
  });
  function target() {
    if (field2?.isConnected && field2.offsetParent) return field2;
    const note = $("page-notes").querySelector(".editor textarea");
    if (!note || $("page-notes").hidden) return null;
    if (!note.offsetParent) $("page-notes").querySelector(".notes-side .icon-btn").click();
    return note;
  }
  var ANSWERS = {
    async cursor() {
      const el = target();
      await Promise.resolve();
      return el && { before: el.value.slice(Math.max(0, el.selectionStart - 20), el.selectionStart), after: el.value.slice(el.selectionEnd, el.selectionEnd + 1) };
    },
    insert({ text, pressEnter }) {
      const el = target();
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
      if (notice.action === "account" || notice.action === "microphone") open(notice.action);
      else void voice.dictate({ action: notice.action, id: notice.id });
    };
    $("notice").replaceChildren(
      h("span", {}, notice.text),
      label ? h("button", { type: "button", class: "btn", onclick: act }, label) : "",
      h("button", { type: "button", class: "icon-btn", "aria-label": "Close", onclick: hideNotice }, icon("close", 16))
    );
    $("notice").hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(hideNotice, notice.ttl);
  }
  function setUpRecorder(open, changed) {
    const act = (action) => () => voice.dictate({ action });
    const bars = h("span", { class: "rec-bars", "aria-hidden": "true" }, Array.from({ length: 15 }, () => h("i")));
    const time2 = h("span", { class: "rec-time", role: "timer" });
    const meter = new Meter(bars.children, { min: 4, max: 26 });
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
        meter.start();
        clock = setInterval(tick, 250);
        tick();
      } else if (state4.phase !== "recording" && phase === "recording") {
        meter.stop();
        clearInterval(clock);
      }
      phase = state4.phase;
      $("recorder").dataset.phase = phase;
      changed();
    }
    voice.on("dictation", show);
    voice.on("level", (level) => meter.push(level));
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
  var next = () => {
    step++;
    draw();
  };
  var button = (label, onclick, dark = true) => h("button", { type: "button", class: `btn${dark ? " btn-dark" : ""}`, onclick }, label);
  var ask = (kind) => () => voice.permission({ kind });
  var check = (ok, title2, text, end) => h(
    "div",
    { class: `ob-check${ok ? " ok" : ""}` },
    icon(ok ? "check" : "lock", 22),
    h("div", {}, h("strong", {}, title2), h("span", { class: "soft small" }, text)),
    !ok && end
  );
  var numbered = (...items) => h("ol", { class: "ob-list" }, items.map((item) => h("li", {}, item)));
  var account = {
    ready: () => Boolean(state2.account),
    body: () => [
      h("h1", {}, "Write with your voice, in every app"),
      h("p", { class: "soft" }, "Tap, speak, done. JAR Auris types what you said wherever your cursor is."),
      state2.account ? check(true, "You are signed in", state2.account.email || "with an API key") : signInForm(next),
      h("div", { class: "privacy" }, icon("lock", 18), h("span", {}, "Your recordings are sent to the J.A.R. Medical transcription service, which can store the audio and the text. Don’t dictate confidential information such as patient data."))
    ]
  };
  var microphone = {
    ready: () => state2.permissions.microphone === "granted",
    body: () => {
      const denied = state2.permissions.microphone === "denied";
      return [
        h("h1", {}, "Let it hear you"),
        h("p", { class: "soft" }, "The microphone is only on while you are dictating."),
        check(state2.permissions.microphone === "granted", "Microphone", denied ? "Access is off. Turn it on in the settings of this app." : "Your phone asks you once.", button(denied ? "Open settings" : "Allow", ask("microphone")))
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
    const last = step === steps.length - 1;
    const ready = steps[step].ready?.() ?? true;
    $("setupFoot").replaceChildren(
      step ? h("button", { type: "button", class: "btn btn-text", onclick: () => {
        step--;
        draw();
      } }, "Back") : h("span"),
      ready ? button(last ? "Finish" : "Continue", last ? finish : next) : h("button", { type: "button", class: "btn btn-text", onclick: next }, "Later")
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
    await voice.settings({ onboarded: true });
    cover(false);
    $("setup").replaceChildren();
    onEnd();
  }
  function startSetup(from, done, at = "account") {
    state2 = from;
    onEnd = done;
    const system = from.platform === "ios" ? keyboard : service;
    steps = [account, microphone, system, languages, tryIt];
    step = at === "system" ? steps.indexOf(system) : 0;
    cover(true);
    offState();
    offState = voice.on("state", (now) => {
      const relevant = (s) => JSON.stringify([s.account, s.permissions, s.settings.languages]);
      const changed = relevant(now) !== relevant(state2);
      state2 = now;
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
    const add = (title2, text, label, onclick) => list.push(h(
      "div",
      { class: "notice" },
      icon("alert", 20),
      h("div", {}, h("strong", {}, title2), h("span", { class: "soft" }, text)),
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
        ...accountSettings(state3),
        h("h4", {}, "Dictation"),
        group(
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
          h("div", { class: "line" }, h("div", {}, "“new line” or “neue Zeile”"), h("span", { class: "muted" }, "New line")),
          h("div", { class: "line" }, h("div", {}, "“new paragraph” or “neuer Absatz”"), h("span", { class: "muted" }, "Blank line")),
          h("div", { class: "line" }, h("div", {}, "“press enter” or “Enter drücken”, at the end"), h("span", { class: "muted" }, state3.settings.pressEnterCommand ? "Sends" : "Off"))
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
        h("div", { class: "row foot" }, button2("Run setup again", () => startSetup(state3, () => go("home"))), h("span", { class: "muted small" }, `Version ${state3.version}`))
      ]);
    }
  };
  var TABS = { home: ["Home", home], dictionary: ["Dictionary", dictionary], snippets: ["Snippets", snippets], style: ["Style", style], notes: ["Notes", notes, "scratchpad"] };
  var PAGES = { ...TABS, insights: ["Insights", insights], settings: ["Settings", settings] };
  var subHead = (title2) => h("header", { class: "page-head page-head--sub" }, iconButton("back", "Back", () => go("home")), h("h1", {}, title2));
  var current = null;
  function showRecorder() {
    $("recorder").hidden = !TABS[current] && $("recorder").dataset.phase === "idle";
  }
  function go(name) {
    const changed = name !== current;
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
  function setState(next2) {
    state3 = next2;
    updatePages(state3);
    if (current) go(current);
  }
  window.JarPage.back = () => {
    const dialog = [...document.querySelectorAll("dialog")].pop();
    const setupBack = !$("setup").hidden && [...$("setup").querySelectorAll(".ob-foot button")].find((b) => b.textContent === "Back");
    if (dialog) dialog.close();
    else if (!$("setup").hidden) {
      if (!setupBack) return false;
      setupBack.click();
    } else if (current === "notes" && $("page-notes").dataset.view === "note") $("page-notes").querySelector(".editor-bar .icon-btn").click();
    else if (current !== "home") go("home");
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
    setUpPages({ banner, problems, headButton: iconButton("settings", "Settings", () => go("settings")), insightsHead: subHead("Insights") });
    setState(await voice.state());
    document.body.dataset.platform = state3.platform;
    $("tabs").append(...Object.entries(TABS).map(([id, [label, , picture = id]]) => h("button", { type: "button", id: `tab-${id}`, onclick: () => go(id) }, icon(picture, 22), label)));
    $("page-home").addEventListener("click", (e) => {
      if (e.target.closest(".stats")) go("insights");
    });
    const draw2 = setUpRecorder((action) => go(action === "microphone" ? "home" : "settings"), () => showRecorder());
    fit();
    go("home");
    draw2(state3.dictation);
    if (!state3.settings.onboarded) startSetup(state3, () => go("home"));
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
