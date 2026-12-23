/**
 * Turns a raw speech-to-text transcript into the text that gets inserted.
 * Everything here is rule-based. No language model is involved.
 */

const L = '(?<![\\p{L}\\p{N}])'; // word boundaries that also work for ä, ß, é …
const R = '(?![\\p{L}\\p{N}])';

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const upperFirst = (s) => s.replace(/^(\P{L}*)(\p{Ll})/u, (_, a, b) => a + b.toUpperCase());
/** Ends in a script that is written without spaces, such as Chinese or Thai. */
export const isUnspaced = (s) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}。、！？]$/u.test(s);
export const countWords = (s) => (String(s || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []).length;

// Every language Whisper knows.
const LANGUAGE_CODES = Object.fromEntries((
  'en english,zh chinese,de german,es spanish,ru russian,ko korean,fr french,ja japanese,pt portuguese,tr turkish,pl polish,ca catalan,' +
  'nl dutch,ar arabic,sv swedish,it italian,id indonesian,hi hindi,fi finnish,vi vietnamese,he hebrew,uk ukrainian,el greek,ms malay,' +
  'cs czech,ro romanian,da danish,hu hungarian,ta tamil,no norwegian,th thai,ur urdu,hr croatian,bg bulgarian,lt lithuanian,la latin,' +
  'mi maori,ml malayalam,cy welsh,sk slovak,te telugu,fa persian,lv latvian,bn bengali,sr serbian,az azerbaijani,sl slovenian,kn kannada,' +
  'et estonian,mk macedonian,br breton,eu basque,is icelandic,hy armenian,ne nepali,mn mongolian,bs bosnian,kk kazakh,sq albanian,' +
  'sw swahili,gl galician,mr marathi,pa punjabi,si sinhala,km khmer,sn shona,yo yoruba,so somali,af afrikaans,oc occitan,ka georgian,' +
  'be belarusian,tg tajik,sd sindhi,gu gujarati,am amharic,yi yiddish,lo lao,uz uzbek,fo faroese,ht haitian creole,ps pashto,tk turkmen,' +
  'nn nynorsk,mt maltese,sa sanskrit,lb luxembourgish,my myanmar,bo tibetan,tl tagalog,mg malagasy,as assamese,tt tatar,haw hawaiian,' +
  'ln lingala,ha hausa,ba bashkir,jw javanese,su sundanese,yue cantonese'
).split(',').map((l) => [l.slice(l.indexOf(' ') + 1), l.slice(0, l.indexOf(' '))]));

/** Whisper backends report "de", "de-DE" or "german". */
export function languageCode(value) {
  const v = String(value || '').trim().toLowerCase();
  return LANGUAGE_CODES[v] || /^[a-z]{2,3}(?=$|[-_])/.exec(v)?.[0] || '';
}

// ---- Non-speech output ----------------------------------------------------

const SOUND_TAG = new RegExp(
  '[\\[(*♪]+\\s*(?:blank[ _]?audio|silence|stille|no speech|inaudible|unverständlich|music|musik|applause|applaus|' +
  'laughter|lachen|gelächter|noise|rauschen|räuspern|coughing|husten|sighs?|seufzt?|clears throat|beep|piep(?:en|ton)?)' +
  '[^\\])*♪]{0,30}[\\])*♪]+', 'giu');

// Phrases speech models invent when the clip is silent. Only dropped when they are the whole transcript.
const PHANTOMS = [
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
  /^[^\p{L}\p{N}]*$/u,
];
const lettersOf = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function dropNonSpeech(text, prompt) {
  const out = text.replace(SOUND_TAG, ' ').replace(/[ \t]+/g, ' ').trim();
  if (PHANTOMS.some((re) => re.test(out))) return '';
  // Silence can also echo the prompt. A single word is more likely what the user said.
  if (prompt.includes(',') && lettersOf(out) === lettersOf(prompt)) return '';
  return out;
}

// ---- Filler words ---------------------------------------------------------

const FILLERS = {
  // "um" and "er" are ordinary German words, so they only count as fillers in English.
  en: ['um+', 'uh+', 'uhm+', 'erm+', 'umm+', 'hmm+', 'mhm+'],
  de: ['äh+', 'ähm+', 'öhm+', 'öh+', 'ehm+', 'hm+', 'mhm+'],
  any: ['uh+', 'uhm+', 'äh+', 'ähm+', 'öhm+', 'hmm+'],
};

function removeFillers(text, lang) {
  const words = (FILLERS[lang] || FILLERS.any).join('|');
  const re = new RegExp(`(,?)([ \\t]*)${L}(?:${words})${R}(\\.{3}|…|,)?([ \\t]*)`, 'giu');
  let removed = 0;
  const out = text.replace(re, (_m, pre, _s1, post, _s2, offset) => {
    removed++;
    const before = text.slice(0, offset).trimEnd();
    const after = text.slice(offset + _m.length);
    const startsSentence = !before || /[.!?…:\n]$/u.test(before);
    if (startsSentence) return before ? ' \u0001' : '\u0001'; // marks where a capital letter is due
    if (/^[.!?,;:]/u.test(after) || !after) return '';
    return pre ? ', ' : ' ';
  });
  return {
    text: out.replace(/\u0001[\s,.;]*(\p{L})?/gu, (_, c) => (c || '').toUpperCase()).replace(/[ \t]{2,}/g, ' ').trim(),
    removed,
  };
}

// ---- Spoken layout commands ------------------------------------------------

const NOT_AFTER = '(?<!(?:^|[^\\p{L}])(?:a|an|the|this|that|each|every|per|another|one|eine|einer|die|der|diese|dieser|jede|jeder|den|das|ein|einen)[ \\t]+)';
const LINE = new RegExp(`[ \\t,;]*${NOT_AFTER}${L}(?:new line|newline|neue zeile|nächste zeile)${R}(?!\\s+(?:of|von|für|for)\\b)[ \\t]*[,.;:!?]?[ \\t]*`, 'giu');
const PARAGRAPH = new RegExp(`[ \\t,;]*${NOT_AFTER}${L}(?:new paragraph|neuer absatz|neuen absatz|nächster absatz)${R}(?!\\s+(?:of|von|für|for)\\b)[ \\t]*[,.;:!?]?[ \\t]*`, 'giu');
const PRESS_ENTER = new RegExp(`[ \\t,;.]*${L}(?:press enter|enter drücken|drücke enter)${R}[ \\t]*[.!]?\\s*$`, 'iu');

const LIST = new RegExp(`([ \\t,;]*)${NOT_AFTER}${L}(?:(bullet ?point|aufzählungspunkt|stichpunkt|spiegelstrich)|check ?box|kontrollkästchen)${R}[ \\t]*[,.;:!?]?[ \\t]*`, 'giu');
const LIST_LINE = /(?:^|\n)[•☐] [^\n]*$/u;

/** “bullet point milk, bullet point eggs”. In the middle of a sentence it can be an ordinary word, unless the user is dictating a list. */
function applyListCommands(text) {
  const isList = new RegExp(`^(?:${LIST.source})`, 'iu').test(text);
  let found = false;
  const out = text.replace(LIST, (hit, gap, bullet, offset) => {
    if (!isList && !/[,;]/.test(gap) && !/(?:^|[.:!?\n])\s*$/u.test(text.slice(0, offset))) return hit;
    found = true;
    return `\n${bullet ? '•' : '☐'} `;
  });
  if (!found) return text;
  return out.replace(/^\n/, '')
    .replace(/^([•☐] )([^\n]*)$/gmu, (_, mark, words) => mark + upperFirst(/[.!?…].*\S/u.test(words) ? words : words.replace(/\.$/u, '')));
}

function applyLayoutCommands(text) {
  return applyListCommands(text
    .replace(PARAGRAPH, '\n\n')
    .replace(LINE, '\n')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n+(\p{Ll})/gu, (m, c) => m.slice(0, -1) + c.toUpperCase()));
}

// ---- Style -----------------------------------------------------------------

export const STYLE_IDS = ['formal', 'casual', 'very_casual', 'excited'];
const GREETING = /(^|[.!?\n]\s*)(hey|hi|hello|yeah|yep|ok|okay|so|well|hallo|servus|moin|ja|nein|also|na)( \p{L}+)?,\s+/giu;

function applyStyle(text, style) {
  if (!text) return text;
  let out = text;
  if (style === 'casual' || style === 'very_casual') {
    out = out.replace(GREETING, (_m, a, b, c) => `${a}${b}${c || ''} `).replace(/(?<![.…])\.(?=\s*$)/u, '');
    if (style === 'very_casual') {
      // Acronyms such as MANV or SK keep their capitals.
      out = out.replace(/\p{L}[\p{L}\p{N}'’-]*/gu, (w) => (/\p{Lu}.*\p{Lu}/u.test(w) ? w : w.toLowerCase()));
    }
    return out;
  }
  if (style === 'excited') out = out.replace(/(?<![.…])\.(?=\s*$)/u, '!');
  out = upperFirst(out);
  if (countWords(out) > 3 && /[\p{L}\p{N}]$/u.test(out) && !LIST_LINE.test(out)) out += style === 'excited' ? '!' : '.';
  return out;
}

// ---- Dictionary and snippets ------------------------------------------------

function wordsPattern(phrase) {
  return phrase.trim().split(/\s+/).map(escapeRe).join('[\\s-]+');
}
const sameForm = (s) => String(s).toLowerCase().replace(/[\s-]+/g, ' ').trim();
const TERM = /.\p{Lu}|\d/u; // capitals inside or digits, as in TriARge, Anna Meyer or SK1

function applyDictionary(text, dictionary) {
  const words = new Map(); // how it may appear in the transcript -> how the user writes it
  for (const { word: raw, from = [], source } of dictionary) {
    const word = String(raw || '').trim();
    if (!word) continue;
    // A learned everyday word such as "Morgen" only helps recognition. It must not change "morgen" elsewhere.
    const forms = source === 'learned' && !TERM.test(word) ? from : [word, ...from];
    for (const form of forms.map(sameForm)) if (form && !words.has(form)) words.set(form, word);
  }
  if (!words.size) return { text, fixes: 0 };
  let fixes = 0;
  // One pass over all words, so a replacement is never replaced again.
  const longestFirst = [...words.keys()].sort((a, b) => b.length - a.length).map(wordsPattern).join('|');
  const out = text.replace(new RegExp(`${L}(?:${longestFirst})${R}`, 'giu'), (hit) => {
    const word = words.get(sameForm(hit)) ?? hit;
    if (hit !== word) fixes++;
    return word;
  });
  return { text: out, fixes };
}

/** {date} and {time} in a snippet become the current ones, written as usual in the dictated language. */
function fillIn(text, language, now) {
  if (!/\{(?:date|time)\}/.test(text)) return text;
  const own = new Intl.DateTimeFormat().resolvedOptions().locale;
  const locale = !language || own.toLowerCase().startsWith(language) ? own : language;
  return text.replaceAll('{date}', now.toLocaleDateString(locale, { dateStyle: 'long' })).replaceAll('{time}', now.toLocaleTimeString(locale, { timeStyle: 'short' }));
}

function applySnippets(text, snippets, fill) {
  const list = snippets
    .filter((s) => String(s.trigger || '').trim() && s.text)
    .sort((a, b) => b.trigger.length - a.trigger.length);
  if (!list.length) return { text, used: [] };
  const used = [];
  const whole = text.replace(/^[\s"„“]+|[\s.,!?"“”…]+$/gu, '').toLowerCase();
  const exact = list.find((s) => s.trigger.trim().toLowerCase().replace(/\s+/g, ' ') === whole.replace(/\s+/g, ' '));
  if (exact) return { text: fill(exact.text), used: [exact.id] };

  // One pass over all triggers, so text inside an expansion is never expanded again.
  const re = new RegExp(`${L}(?:${list.map((s) => `(${wordsPattern(s.trigger)})`).join('|')})${R}`, 'giu');
  const out = text.replace(re, (hit, ...groups) => {
    const s = list[groups.findIndex((g, i) => i < list.length && g !== undefined)];
    if (!s) return hit;
    used.push(s.id);
    return fill(s.text);
  });
  return { text: out, used };
}

/** Words that nudge the speech model towards the user's spelling. */
export function buildPrompt(dictionary, maxChars = 600) {
  const words = [];
  let size = 0;
  for (const { word } of dictionary) {
    const w = String(word || '').trim();
    if (!w || size + w.length + 2 > maxChars) continue;
    words.push(w);
    size += w.length + 2;
  }
  return words.join(', ');
}

/**
 * @returns {{text: string, words: number, fixes: number, snippets: string[], pressEnter: boolean}}
 */
export function processTranscript(raw, {
  language = '', dictionary = [], snippets = [], style = 'formal', prompt = '',
  removeFillers: dropFillers = true, layoutCommands = true, pressEnterCommand = false, now = new Date(),
} = {}) {
  let text = dropNonSpeech(String(raw || '').replace(/\r\n?/g, '\n'), prompt);
  let fixes = 0;
  let pressEnter = false;
  if (text && dropFillers) {
    const r = removeFillers(text, languageCode(language));
    text = r.text;
    fixes += r.removed;
  }
  if (text && pressEnterCommand && PRESS_ENTER.test(text)) {
    text = text.replace(PRESS_ENTER, '');
    pressEnter = true;
  }
  if (text && layoutCommands) text = applyLayoutCommands(text);
  text = applyStyle(text.replace(/^[ \t]+|[ \t]+$/g, ''), style);
  const d = applyDictionary(text, dictionary);
  fixes += d.fixes;
  const s = applySnippets(d.text, snippets, (inserted) => fillIn(inserted, languageCode(language), now));
  const out = /\S/.test(s.text) ? s.text : '';
  return { text: out, words: countWords(out), fixes, snippets: s.used, pressEnter };
}

// ---- Learning from corrections -----------------------------------------------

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

const CALENDAR = /^(?:\p{L}+(?:day|tag)|mittwoch|januar|january|februar|february|märz|march|april|mai|may|juni|june|juli|july|august|september|oktober|october|november|dezember|december)$/iu;

/**
 * Compares a transcript with the user's corrected version and returns names and terms worth
 * remembering. They become hints for the recognition. Only another way to write the same
 * letters ("tri arge" -> "TriARge") is replaced automatically later, because a correction can
 * also be a changed fact ("Meier" -> "Meyer", "SK1" -> "SK2") that is only true once.
 */
export function learnCorrections(before, after) {
  const tok = (s) => String(s).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [];
  const a = tok(before), b = tok(after);
  if (!a.length || !b.length || a.length * b.length > 1e6) return [];
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const found = [];
  let i = 0, j = 0, from = [], to = [];
  const flush = () => {
    const f = from.join(' '), t = to.join(' ');
    from = [];
    to = [];
    if (!f || t.length < 3 || f.split(' ').length > 3 || t.split(' ').length > 3) return;
    if (!/[\p{Lu}\p{N}]/u.test(t) || CALENDAR.test(t)) return; // everyday words
    const x = lettersOf(f), y = lettersOf(t);
    if (x === y) {
      // A pure change of the first capital is sentence casing, not a spelling.
      if (f.slice(1) !== t.slice(1)) found.push({ word: t, from: sameForm(f) === sameForm(t) ? [] : [f] });
      return;
    }
    if (x.replace(/\d/g, '') === y.replace(/\d/g, '')) return; // only a number changed
    if (x.startsWith(y) || y.startsWith(x)) return; // "Patient" -> "Patienten" is grammar
    if (similarity(x, y) >= (TERM.test(t) ? 0.5 : 0.6)) found.push({ word: t, from: [] });
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { flush(); i++; j++; }
    else if (j >= b.length || (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1])) from.push(a[i++]);
    else to.push(b[j++]);
  }
  flush();
  return found;
}
