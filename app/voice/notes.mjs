/** What notes can do with plain text: titles, tags, lists, search and Markdown. Used by the pages and when saving files. */

export const TODO = '☐';
export const DONE = '☑';
export const BULLET = '•';

const MARK = /^([ \t]*)(☐|☑|•|(\d{1,3})\.)[ \t]+/u;
const FENCE = /^([ \t]*)(?:☐|☑|•|\d{1,3}\.|#{1,3})[ \t]+/u;
const bare = (line) => line.replace(FENCE, '').trim();
const oneLine = (text, max) => text.replace(/\s+/g, ' ').trim().slice(0, max);

/** The first line with words in it, and where the rest of the text starts. */
function firstLine(text) {
  for (let at = 0; at < text.length;) {
    const end = text.indexOf('\n', at);
    const line = bare(text.slice(at, end < 0 ? text.length : Math.min(end, at + 2000)));
    if (line) return { line, rest: end < 0 ? text.length : end + 1 };
    if (end < 0) break;
    at = end + 1;
  }
  return { line: '', rest: text.length };
}

export const noteTitle = ({ title = '', text = '' }) => oneLine(title || firstLine(text).line, 120) || 'Empty note';

/** The note with a title of its own, for files. A short first line moves up, so it isn't there twice. */
export function withTitle(note) {
  if (note.title?.trim()) return note;
  const { line, rest } = firstLine(note.text);
  return { ...note, title: noteTitle(note), text: line.length <= 120 ? note.text.slice(rest).replace(/^\n+/, '') : note.text };
}

/** What the list shows below the title. */
export function notePreview({ title = '', text = '' }) {
  const rest = title.trim() ? text : text.slice(firstLine(text).rest);
  return oneLine(rest.slice(0, 600).split('\n').map(bare).filter(Boolean).join(' · '), 140);
}

const TAG = /(?:^|[\s(])#(\p{L}[\p{L}\p{N}_-]{1,39})/gu;
/** #tags in the text, in lower case and without repeats. */
export const noteTags = ({ title = '', text = '' }) => [...new Set([...`${title}\n${text}`.matchAll(TAG)].map((m) => m[1].toLowerCase()))];

/** Every word has to be in the note, in any order. */
export function matchesNote({ title = '', text = '' }, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = `${title}\n${text}`.toLowerCase();
  return words.every((w) => all.includes(w));
}

export function sortNotes(notes, by = 'edited') {
  const order = by === 'title' ? (a, b) => noteTitle(a).localeCompare(noteTitle(b), undefined, { numeric: true, sensitivity: 'base' })
    : by === 'created' ? (a, b) => (b.created ?? b.at) - (a.created ?? a.at) : (a, b) => b.at - a.at;
  return [...notes].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || order(a, b));
}

// ---- Lists. Each function returns { from, to, insert, start, end } for the text field, or null. -------------------

const lineAt = (value, at) => {
  const from = value.lastIndexOf('\n', at - 1) + 1;
  const end = value.indexOf('\n', at);
  return { from, to: end < 0 ? value.length : end };
};
const edit = (from, to, insert, start = from + insert.length, end = start) => ({ from, to, insert, start, end });

/** Enter goes on with the list. On an empty item it ends the list. */
export function enterInList(value, at) {
  const { from, to } = lineAt(value, at);
  const line = value.slice(from, to);
  const m = MARK.exec(line) || MARK.exec(`${line} `);
  if (!m || at < from + Math.min(m[0].length, line.length)) return null;
  if (!line.slice(m[0].length).trim()) return edit(from, to, '');
  const next = m[3] ? `${Number(m[3]) + 1}.` : m[2] === DONE ? TODO : m[2];
  return edit(at, at, `\n${m[1]}${next} `);
}

/** “- ” and “* ” at the start of a line become a bullet, “[] ” becomes a checkbox. Call it after a space was typed. */
export function typedList(value, at) {
  const { from } = lineAt(value, at);
  const m = /^([ \t]*)(?:([-*])|\[ ?\]) $/.exec(value.slice(from, at));
  return m && edit(from, at, `${m[1]}${m[2] ? BULLET : TODO} `);
}

/** Turns the lines of the selection into a list, or back into plain lines if they all are one. */
export function toggleList(value, start, end, mark) {
  const from = lineAt(value, start).from;
  const { to } = lineAt(value, end > start && value[end - 1] === '\n' ? end - 1 : end);
  const lines = value.slice(from, to).split('\n');
  const same = (line) => { const m = MARK.exec(`${line} `); return m && (m[2] === mark || (mark === TODO && m[2] === DONE)); };
  const filled = lines.length === 1 ? lines : lines.filter((l) => l.trim());
  const off = filled.length > 0 && filled.every(same);
  const next = lines.map((line) => {
    if (!line.trim() && lines.length > 1) return line;
    const m = MARK.exec(line);
    const indent = /^[ \t]*/.exec(line)[0];
    const words = line.slice(m ? m[0].length : indent.length);
    return off ? indent + words : same(line) ? line : `${indent}${mark} ${words}`;
  }).join('\n');
  if (start === end) return edit(from, to, next, Math.max(from, start + next.length - (to - from)));
  return edit(from, to, next, from, from + next.length);
}

/** Ticks or unticks the box that was clicked. */
export function toggleCheck(value, at) {
  const { from, to } = lineAt(value, at);
  const m = MARK.exec(`${value.slice(from, to)} `);
  if (!m || (m[2] !== TODO && m[2] !== DONE)) return null;
  const box = from + m[1].length;
  if (at < box || at > box + 1) return null;
  return edit(box, box + 1, m[2] === TODO ? DONE : TODO, Math.min(to, box + 2));
}

export function countTodos(text) {
  const done = (text.match(/^[ \t]*☑/gmu) || []).length;
  return { done, all: done + (text.match(/^[ \t]*☐/gmu) || []).length };
}

// ---- Files ---------------------------------------------------------------------------------------------------------

export function toMarkdown({ title = '', text = '' }) {
  const body = text.replace(/^([ \t]*)☐[ \t]+/gmu, '$1- [ ] ').replace(/^([ \t]*)☑[ \t]+/gmu, '$1- [x] ').replace(/^([ \t]*)•[ \t]+/gmu, '$1- ');
  return `${[title.trim() && `# ${title.trim()}`, body.trimEnd()].filter(Boolean).join('\n\n')}\n`;
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** The note as a page to print. Nothing in it is run or loaded. */
export function toHtml(note, date) {
  const { title, text } = withTitle(note);
  const lines = text.trimEnd().split('\n').map((line) => {
    const m = MARK.exec(line);
    if (!m) return line.trim() ? `<p>${escapeHtml(line)}</p>` : '<p class="gap"></p>';
    const kind = { [TODO]: 'todo', [DONE]: 'todo done', [BULLET]: 'dot' }[m[2]] || 'number';
    return `<div class="item ${kind}" style="margin-left:${m[1].replace(/\t/g, '    ').length * 0.5}em"><b>${m[3] ? `${m[3]}.` : ''}</b><span>${escapeHtml(line.slice(m[0].length))}</span></div>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escapeHtml(title)}</title><style>
body{margin:0;color:#1d1c1a;font:11.5pt/1.55 -apple-system,"Segoe UI",Ubuntu,"Noto Sans",sans-serif}
h1{margin:0;font:500 23pt/1.2 "New York","Iowan Old Style","Palatino Linotype",Palatino,"Noto Serif",Georgia,serif;letter-spacing:-.015em}
small{display:block;margin:4pt 0 16pt;color:#716d64;font-size:9.5pt}
p{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}.gap{height:.8em}
.item{display:flex;gap:7pt;margin:1.5pt 0;break-inside:avoid}.item span{min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}.item b{flex:none;font-weight:400}
.dot b{width:4pt;height:4pt;margin:.62em 3pt 0;border-radius:50%;background:#1d1c1a}
.todo b{box-sizing:border-box;width:10pt;height:10pt;margin-top:.24em;border:1pt solid #716d64;border-radius:2.5pt}
.done b{background:#2443e8;border-color:#2443e8;box-shadow:inset 0 0 0 1.5pt #fff}.done span{color:#716d64;text-decoration:line-through}
</style></head><body><h1>${escapeHtml(title)}</h1><small>${escapeHtml(date)}</small>${lines.join('')}</body></html>`;
}

/** A text or Markdown file as a note. `name` is used if the file has no heading. */
export function fromMarkdown(source, name = '') {
  let text = String(source).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const heading = /^\s*#[ \t]+(.+)(?:\n+|$)/.exec(text);
  if (heading) text = text.slice(heading[0].length);
  text = text.replace(/^([ \t]*)[-*+][ \t]+\[ \][ \t]+/gm, `$1${TODO} `).replace(/^([ \t]*)[-*+][ \t]+\[[xX]\][ \t]+/gm, `$1${DONE} `)
    .replace(/^([ \t]*)[-*+][ \t]+/gm, `$1${BULLET} `);
  return { title: oneLine(heading?.[1] || name, 200), text: text.trimEnd() };
}

/** A name every system accepts. */
export const fileName = (note, extension) =>
  `${noteTitle(note).replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80) || 'Note'}.${extension}`;

// ---- Templates -------------------------------------------------------------------------------------------------------

const items = (...lines) => lines.map((l) => `${TODO} ${l}`).join('\n');
export const TEMPLATES = [
  { id: 'todo', name: 'To-do list', title: 'To do', text: `${TODO} ` },
  { id: 'meeting', name: 'Meeting notes', title: 'Meeting, {date}', text: `Who was there\n${BULLET} \n\nWhat we talked about\n${BULLET} \n\nDecisions\n${BULLET} \n\nNext steps\n${TODO} ` },
  { id: 'debrief', name: 'Exercise debrief', title: 'Exercise debrief, {date}', text: `What was planned\n\n\nWhat happened\n\n\nWent well\n${BULLET} \n\nTo improve\n${BULLET} \n\nNext steps\n${TODO} ` },
  { id: 'log', name: 'Daily log', title: '{date}', text: `${items('', '', '')}\n\nNotes\n` },
];
/** `date` is today in words. */
export const fromTemplate = ({ title, text }, date) => ({ title: title.replace('{date}', date), text });
