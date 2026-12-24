/** Notes, used in the main window, in the small floating window and on phones. */
import { isChosen } from '../voice/speech.mjs';
import {
  BULLET, TEMPLATES, TODO, countTodos, enterInList, fromMarkdown, fromTemplate, matchesNote, notePreview, noteTags, noteTitle, sortNotes, toggleCheck, toggleList, typedList,
} from '../voice/notes.mjs';
import { countWords } from '../voice/text.mjs';
import { transcribeFile } from './recording.js';
import { attempt, confirmDialog, dayLabel, h, icon, iconButton, openMenu, pickFile, plural, time, toast, voice } from './ui.js';

const TRASH_DAYS = 30;
const TEXT_FILES = '.txt,.md,.markdown,text/plain,text/markdown';
const longDate = () => new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
const isText = (file) => /\.(txt|md|markdown)$/i.test(file.name) || file.type.startsWith('text/');

/** The text of the note without its marks, for counting. */
const plain = ({ title, text }) => `${title} ${text}`.replace(/[☐☑•]/gu, ' ');

/**
 * floating: the small window. Has a menu instead of the list.
 * phone:    shows either the list or one note
 */
export function createNotes(root, { floating = false, phone = false } = {}) {
  let state = { settings: {} };
  let notes = [];
  let id = null; // null = a new note that isn't saved yet
  let q = '';
  let tag = null;
  let timer = 0;
  let saving = Promise.resolve();
  let problem = ''; // why the last change could not be saved

  const find = (which) => notes.find((n) => n.id === which);
  const live = () => notes.filter((n) => !n.deleted);
  const current = () => find(id);
  const sorted = (list) => sortNotes(list, state.settings.notesSort);
  /** Saves and knows about it at once. The new state arrives a moment later. */
  async function put(entry) {
    const r = await voice.save({ kind: 'notes', entry });
    if (r.ok) notes = [r.value, ...notes.filter((n) => n.id !== r.value.id)];
    return r;
  }
  /** The same with a message if it fails. Returns the note. */
  async function putOrTell(entry) {
    const r = await put(entry);
    if (!r.ok) toast(r.error, { error: true });
    return r.ok ? r.value : null;
  }

  // ---- The note ---------------------------------------------------------------------------

  let shift = false;
  const title = h('input', {
    class: 'note-title', type: 'text', placeholder: 'Title', 'aria-label': 'Title', maxlength: 200, autocomplete: 'off', oninput: () => changed(),
    onkeydown: (e) => { if ((e.key === 'Enter' && !e.isComposing) || e.key === 'ArrowDown') { e.preventDefault(); area.focus(); area.setSelectionRange(0, 0); } },
  });
  const area = h('textarea', {
    placeholder: phone ? 'Type, or tap Dictate' : 'Type or dictate…', 'aria-label': 'Note', spellcheck: 'false',
    onkeydown: (e) => {
      shift = e.shiftKey;
      const meta = e.metaKey || e.ctrlKey;
      if (meta && shift && e.code === 'KeyL') { e.preventDefault(); list(TODO); }
      if (meta && shift && e.code === 'Digit7') { e.preventDefault(); list(BULLET); }
    },
    onbeforeinput: (e) => {
      if (e.inputType !== 'insertLineBreak' || shift || e.isComposing || area.selectionStart !== area.selectionEnd) return;
      const next = enterInList(area.value, area.selectionStart);
      if (next) { e.preventDefault(); apply(next); }
    },
    oninput: (e) => {
      if (e.inputType === 'insertText' && e.data === ' ') {
        const next = typedList(area.value, area.selectionStart);
        if (next) return apply(next);
      }
      return changed();
    },
    onpointerdown: () => { hadFocus = document.activeElement === area; },
    onclick: (e) => {
      if (area.readOnly || area.selectionStart !== area.selectionEnd || e.offsetX > parseFloat(getComputedStyle(area).paddingLeft) + 60) return;
      const next = toggleCheck(area.value, area.selectionStart);
      if (!next) return;
      const { scrollTop } = area;
      apply(next);
      area.scrollTop = scrollTop;
      if (phone && !hadFocus) area.blur(); // ticking doesn't need the keyboard
    },
  });
  let hadFocus = false;

  /** Changes the text in a way that the user can undo. */
  function apply({ from, to, insert, start, end }) {
    area.focus();
    area.setSelectionRange(from, to);
    const ok = insert ? document.execCommand('insertText', false, insert) : from === to || document.execCommand('delete');
    if (!ok) area.setRangeText(insert, from, to);
    area.setSelectionRange(start, end);
    changed();
  }
  function list(mark) {
    if (!area.readOnly) apply(toggleList(area.value, area.selectionStart, area.selectionEnd, mark));
  }

  // ---- Saving -----------------------------------------------------------------------------------

  const isEmpty = () => !title.value.trim() && !area.value.trim();
  function changed() {
    clearTimeout(timer);
    timer = setTimeout(save, 400);
    describe();
  }
  function save() {
    clearTimeout(timer);
    timer = 0;
    saving = saving.then(async () => {
      if (area.readOnly || (id === null && isEmpty())) return;
      const r = await put({ id, title: title.value, text: area.value });
      problem = r.ok ? '' : r.error;
      if (r.ok && id !== r.value.id) { id = r.value.id; draw(); }
      describe();
    });
    return saving;
  }
  /** Saves what is open. A note without any text is not kept. */
  async function leave() {
    if (timer) void save();
    await saving; // or the note being saved would take over the new one
    if (id && isEmpty() && !current()?.deleted) await voice.remove({ kind: 'notes', id });
  }

  function fill(note) {
    id = note?.id ?? null;
    title.value = note?.title || '';
    area.value = note?.text || '';
    title.readOnly = area.readOnly = Boolean(note?.deleted);
    draw();
  }
  async function open(next, { focus = true } = {}) {
    await leave();
    fill(find(next));
    show('note');
    area.scrollTop = 0;
    if (!focus || area.readOnly) return;
    const word = q.trim().toLowerCase().split(/\s+/)[0];
    const at = word ? area.value.toLowerCase().indexOf(word) : -1;
    area.focus();
    if (at >= 0) { // shows where the search found it
      area.setSelectionRange(at, at + word.length);
      area.blur();
      area.focus();
    }
  }
  const create = (note) => open(null).then(() => {
    if (!note) return;
    title.value = note.title;
    area.value = note.text;
    const at = note.text.search(/(?<=[☐•] )(?=\n|$)/u); // the first empty item
    area.setSelectionRange(at < 0 ? 0 : at, at < 0 ? 0 : at);
    void save();
    draw();
  });
  /** Phones show either the list or one note. */
  function show(view) { if (phone) root.dataset.view = view; }

  /** Opens the note below the one that goes away. */
  async function close() {
    const list = shown();
    const at = list.findIndex((n) => n.id === id);
    const next = list[at + 1] || list[at - 1];
    if (phone) { fill(null); show('list'); } else fill(next);
  }
  async function trash() {
    clearTimeout(timer);
    timer = 0;
    await saving;
    if (id && !isEmpty()) await save();
    const gone = id;
    if (!gone || isEmpty()) return close();
    await close();
    if (await putOrTell({ id: gone, deleted: true })) toast('Note deleted', { action: ['Undo', () => restore(gone)] });
    return draw();
  }
  async function restore(which) {
    if (await putOrTell({ id: which, deleted: false })) await open(which);
  }
  async function removeForGood(which) {
    if (!await confirmDialog({ title: 'Delete this note for good?', text: 'It can’t be restored.', confirm: 'Delete', danger: true })) return;
    if (which === id) await close();
    await voice.remove({ kind: 'notes', id: which });
  }
  async function emptyTrash() {
    const count = notes.length - live().length;
    if (!await confirmDialog({ title: `Delete ${plural(count, 'note')} for good?`, text: 'They can’t be restored.', confirm: 'Delete all', danger: true })) return;
    if (current()?.deleted) await close();
    await voice.remove({ kind: 'trash' });
  }

  // ---- Files ---------------------------------------------------------------------------------------

  async function importFiles(files) {
    let last = null;
    for (const file of files) {
      if (!isText(file)) { toast(`“${file.name}” can’t be imported. Text and Markdown files work.`, { error: true }); continue; }
      if (file.size > 1000000) { toast(`“${file.name}” is too large for a note.`, { error: true }); continue; }
      last = await putOrTell(fromMarkdown(await file.text(), file.name.replace(/\.\w+$/, ''))) || last;
    }
    if (last) { await open(last.id); toast('Imported'); }
  }
  /** Writes a recording into a new note, piece by piece. */
  async function transcribe(file) {
    await open(null, { focus: false });
    title.value = file.name.replace(/\.\w+$/, '');
    await save();
    const note = id;
    const status = h('span', { role: 'status' }, 'Opening the recording…');
    const bar = h('i');
    const stop = new AbortController();
    const box = h('div', { class: 'progress' }, icon('audio', 18), h('div', {}, status, h('div', { class: 'progress-bar' }, bar)),
      h('button', { type: 'button', class: 'btn', onclick: () => { stop.abort(); void voice.stopTranscribing(); } }, 'Stop'));
    editor.append(box);
    try {
      const done = await transcribeFile(file, {
        signal: stop.signal,
        allowance: isChosen(state.settings?.model) ? null : state.insights?.allowance, // the note about the minutes is for the general model
        onProgress: (done, all) => { status.textContent = all > 1 ? `Transcribing, part ${Math.min(done + 1, all)} of ${all}` : 'Transcribing…'; bar.style.width = `${(done / all) * 100}%`; bar.parentElement.classList.toggle('busy', done === 0); },
        onText: async (text) => {
          if (id !== note) { // the user is reading another note
            const kept = find(note);
            if (kept) await put({ id: note, text: [kept.text.trimEnd(), text].filter(Boolean).join('\n\n') });
            return;
          }
          area.setRangeText(area.value.trim() ? `\n\n${text}` : text, area.value.trimEnd().length, area.value.length, 'preserve');
          area.scrollTop = area.scrollHeight;
          await save();
        },
      });
      if (done) toast('The recording is transcribed');
    } catch (err) {
      if (!stop.signal.aborted) toast(err.message, { error: true });
    } finally {
      box.remove();
      if (find(note) && !find(note).text.trim()) { // nothing came of it
        if (id === note) await close();
        await voice.remove({ kind: 'notes', id: note });
      }
    }
  }
  const saveAs = async (as) => {
    await save();
    const name = await attempt('exportNote', { id, as });
    if (typeof name === 'string') toast(`Saved ${name}`);
  };
  async function exportAll() {
    await save();
    const name = await attempt('exportNotes');
    if (typeof name === 'string') toast(`Saved ${name}`);
  }

  // ---- Buttons and menus -----------------------------------------------------------------------------

  const keepFocus = { onmousedown: (e) => e.preventDefault() };
  const checkButton = iconButton('checklist', 'Checklist', () => list(TODO), keepFocus);
  const bulletButton = iconButton('bullets', 'Bulleted list', () => list(BULLET), keepFocus);
  const pinButton = iconButton('pin', 'Pin to the top', async () => { await save(); if (id && await putOrTell({ id, pinned: !current()?.pinned })) draw(); });
  const copyText = async () => { if (await attempt('copy', { text: [title.value.trim(), area.value.trimEnd()].filter(Boolean).join('\n\n') })) toast('Copied'); };
  const moreButton = iconButton('more', 'More', () => openMenu(moreButton, current()?.deleted ? [
    ['copy', 'Copy the text', copyText],
    ['original', 'Restore', () => restore(id)],
    null,
    ['trash', 'Delete for good', () => removeForGood(id), { danger: true }],
  ] : [
    ...(floating ? [['checklist', 'Checklist', () => list(TODO)], ['bullets', 'Bulleted list', () => list(BULLET)]] : []),
    ['calendar', 'Insert date and time', () => {
      const now = new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
      apply({ from: area.selectionStart, to: area.selectionEnd, insert: now, start: area.selectionStart + now.length, end: area.selectionStart + now.length });
    }],
    ['copy', 'Copy the text', copyText],
    ...(floating ? [] : [['plus', 'Duplicate', async () => {
      const copy = await putOrTell({ title: title.value && `${title.value} (copy)`, text: area.value });
      if (copy) await open(copy.id);
    }],
    null,
    !phone && ['file', 'Save as PDF…', () => saveAs('pdf')], ['export', phone ? 'Share as Markdown' : 'Save as Markdown…', () => saveAs('md')], ['export', phone ? 'Share as text' : 'Save as text…', () => saveAs('txt')]].filter((x) => x !== false)),
    null,
    ['trash', 'Delete', trash, { danger: true }],
  ]));
  const newButton = iconButton('plus', 'New note', () => create(), { 'data-new-note': true });
  const listButton = iconButton('more', 'Notes menu', () => openMenu(listButton, [
    ...TEMPLATES.map((t) => ['notes', t.name, () => create(fromTemplate(t, longDate()))]),
    null,
    ['import', 'Import a text file…', async () => { const file = await pickFile(TEXT_FILES); if (file) await importFiles([file]); }],
    !phone && ['audio', 'Transcribe a recording…', async () => { const file = await pickFile('audio/*,video/mp4,video/webm,.m4a,.opus'); if (file) await transcribe(file); }],
    live().length > 0 && ['export', phone ? 'Share all notes' : 'Save all notes…', exportAll],
    null,
    ...[['edited', 'Last edited first'], ['created', 'Newest first'], ['title', 'By title']].map(([by, label]) => ['bullets', label, () => attempt('settings', { notesSort: by }), { checked: state.settings.notesSort === by }]),
  ].filter((x) => x !== false)));
  const dictate = h('button', {
    type: 'button', class: 'btn dictate', ...keepFocus,
    onclick: () => { if (![title, area].includes(document.activeElement)) area.focus(); void voice.dictate({ action: 'toggle' }); },
  });

  // ---- Layout ------------------------------------------------------------------------------------------

  const byline = h('p', { class: 'byline', role: 'status' });
  const starters = h('div', { class: 'starters' }, TEMPLATES.map((t) => h('button', { type: 'button', class: 'chip', onclick: () => create(fromTemplate(t, longDate())) }, t.name)));
  const bin = h('div', { class: 'notice bin', hidden: true }, icon('trash', 18), h('span'),
    h('button', { type: 'button', class: 'btn btn-text danger', onclick: () => removeForGood(id) }, 'Delete for good'), h('button', { type: 'button', class: 'btn', onclick: () => restore(id) }, 'Restore'));
  const items = h('div', { class: 'notes-list', onkeydown: (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const rows = [...items.querySelectorAll('.note')];
    const at = rows.indexOf(document.activeElement);
    if (step && at >= 0) { e.preventDefault(); rows[at + step]?.focus(); }
  } });
  const tags = h('div', { class: 'tags' });
  const picker = h('select', { class: 'select', 'aria-label': 'Open note', onchange: () => open(picker.value || null) });
  const search = h('input', { type: 'search', class: 'input', placeholder: 'Search notes', 'aria-label': 'Search notes', oninput: () => { q = search.value; drawList(); } });
  const editor = h('div', { class: 'editor' });
  if (floating) {
    root.append(h('div', { class: 'scratch-bar' }, picker, newButton, moreButton), editor);
    editor.append(title, area);
  } else {
    root.append(h('div', { class: 'notes' },
      h('div', { class: 'notes-side' }, h('header', {}, h('h1', {}, 'Notes'), h('div', { class: 'row' }, newButton, listButton)),
        h('div', { class: 'search' }, icon('search', 16), search), tags, items), editor));
    editor.append(h('div', { class: 'editor-bar' }, phone && iconButton('back', 'All notes', async () => { area.blur(); title.blur(); show('list'); await leave(); fill(null); }),
      h('div', { class: 'tools' }, checkButton, bulletButton), h('div', { class: 'tools' }, !phone && dictate, pinButton,
        !phone && iconButton('float', 'Open in a small window', () => voice.dictate({ action: 'scratchpad' })), moreButton)), bin, title, byline, area, starters);
    root.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); root.classList.add('dropping'); } });
    root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove('dropping'); });
    root.addEventListener('drop', (e) => {
      e.preventDefault();
      root.classList.remove('dropping');
      const files = [...e.dataTransfer.files];
      const sound = files.find((f) => /^(audio|video)\//.test(f.type));
      if (sound) void transcribe(sound); else if (files.length) void importFiles(files);
    });
    show('list');
  }
  window.addEventListener('blur', () => { if (timer) void save(); });
  window.addEventListener('pagehide', () => { if (timer) void save(); });

  // ---- Drawing --------------------------------------------------------------------------------------------

  const shown = () => sorted(live().filter((n) => (!tag || noteTags(n).includes(tag)) && matchesNote(n, q)));

  function describe() {
    const note = current();
    const words = countWords(plain({ title: title.value, text: area.value }));
    const todo = countTodos(area.value);
    byline.classList.toggle('error', Boolean(problem));
    byline.textContent = problem ? `Not saved. ${problem}`
      : [note ? `${note.deleted ? 'Deleted' : 'Edited'} ${dayLabel(note.deleted || note.at).toLowerCase()}, ${time(note.deleted || note.at)}` : 'New note',
        words > 0 && plural(words, 'word'), todo.all > 0 && `${todo.done} of ${todo.all} done`].filter(Boolean).join(' · ');
    starters.hidden = Boolean(id) || !isEmpty();
    pinButton.disabled = isEmpty();
  }

  function row(n) {
    const todo = countTodos(n.text);
    return h('button', { type: 'button', class: 'note', 'aria-current': String(n.id === id), onclick: () => open(n.id, { focus: !phone }) },
      h('strong', {}, noteTitle(n)), notePreview(n) && h('span', {}, notePreview(n)),
      h('small', {}, n.pinned && !n.deleted && icon('pin', 12), n.deleted ? `Deleted ${dayLabel(n.deleted).toLowerCase()}` : dayLabel(state.settings.notesSort === 'created' ? n.created ?? n.at : n.at), todo.all > 0 && ` · ${todo.done}/${todo.all}`));
  }
  let trashOpen = false;
  function drawList() {
    const list = shown();
    const counts = new Map();
    for (const n of live()) for (const t of noteTags(n)) counts.set(t, (counts.get(t) || 0) + 1);
    if (tag && !counts.has(tag)) tag = null;
    const names = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
    tags.replaceChildren(...[...new Set([...(tag ? [tag] : []), ...names])].slice(0, 8).map((t) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(t === tag), onclick: () => { tag = t === tag ? null : t; drawList(); } }, `#${t}`)));
    tags.hidden = !names.length;
    const pinned = list.filter((n) => n.pinned), others = list.filter((n) => !n.pinned);
    const binned = notes.filter((n) => n.deleted && matchesNote(n, q)).sort((a, b) => b.deleted - a.deleted);
    const top = items.scrollTop;
    items.replaceChildren(...[
      pinned.length > 0 && h('h3', {}, 'Pinned'), ...pinned.map(row), pinned.length > 0 && others.length > 0 && h('h3', {}, 'Notes'), ...others.map(row),
      !list.length && h('div', { class: 'empty' }, h('strong', {}, q || tag ? 'No matches' : 'No notes yet'), q || tag ? 'Try another word.' : phone ? 'Tap + and dictate your first one.' : 'Write or dictate your first one.'),
      binned.length > 0 && !tag && h('details', { open: trashOpen || Boolean(current()?.deleted), ontoggle: (e) => { trashOpen = e.currentTarget.open; } }, h('summary', {}, `Recently deleted (${binned.length})`), binned.map(row),
        h('button', { type: 'button', class: 'btn btn-text danger', onclick: emptyTrash }, 'Delete all for good')),
    ].filter(Boolean));
    items.scrollTop = top;
  }
  function draw() {
    const note = current();
    if (floating) {
      picker.replaceChildren(...(note ? [] : [h('option', { value: '' }, 'New note')]), ...sorted(live()).map((n) => h('option', { value: n.id }, noteTitle(n))));
      picker.value = id || '';
      title.hidden = !title.value && !note?.title;
      return;
    }
    drawList();
    pinButton.setAttribute('aria-pressed', String(Boolean(note?.pinned)));
    pinButton.title = note?.pinned ? 'Unpin' : 'Pin to the top';
    bin.hidden = !note?.deleted;
    if (note?.deleted) bin.children[1].textContent = `Deleted for good on ${new Date(note.deleted + TRASH_DAYS * 86400000).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}.`;
    for (const button of [checkButton, bulletButton, pinButton]) button.hidden = Boolean(note?.deleted);
    editor.classList.toggle('editor--bin', Boolean(note?.deleted));
    describe();
  }

  let phase = null;
  let first = true;
  return {
    update(next) {
      state = next;
      notes = next.notes;
      if (first) {
        first = false;
        if (!phone) fill(sorted(live())[0]);
      } else if (!timer && id) {
        const note = current();
        if (!note) { if (phone) show('list'); fill(phone ? null : sorted(live())[0]); }
        else if (note.deleted ? !area.readOnly : area.readOnly) fill(note);
        else if (![title, area].includes(document.activeElement)) { // edited in the other window
          if (area.value !== note.text) area.value = note.text;
          if (title.value !== (note.title || '')) title.value = note.title || '';
        }
      }
      if (state.dictation && state.dictation.phase !== phase) {
        phase = state.dictation.phase;
        dictate.replaceChildren(icon(phase === 'recording' ? 'stop' : 'mic', 16), { recording: 'Finish', processing: 'Writing…' }[phase] || 'Dictate');
        dictate.classList.toggle('on', phase === 'recording');
        dictate.disabled = phase === 'processing';
      }
      draw();
    },
    create,
    async open(which) { await open(which); },
    search() { if (phone) show('list'); search.focus(); search.select(); },
    saved: () => save(),
  };
}
