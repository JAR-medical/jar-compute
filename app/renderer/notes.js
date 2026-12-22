/** Scratchpad notes, used in the main window and in the small floating window. */
import { confirmDialog, dayLabel, h, iconButton, voice } from './ui.js';

const title = (text) => text.trim().split('\n')[0].slice(0, 80) || 'Empty note';

export function createNotes(root, { floating = false } = {}) {
  let notes = [];
  let id = null; // null = a new note that isn't saved yet
  let timer = 0;
  let saving = Promise.resolve();
  const area = h('textarea', { placeholder: 'Type or dictate a quick note…', 'aria-label': 'Note', spellcheck: 'false', autofocus: true, oninput: () => { clearTimeout(timer); timer = setTimeout(save, 400); } });
  const info = h('span');

  function save() {
    clearTimeout(timer);
    timer = 0;
    saving = saving.then(async () => {
      if (id === null && !area.value.trim()) return;
      const r = await voice.save({ kind: 'notes', entry: { id, text: area.value } });
      if (r.ok && id !== r.value.id) { id = r.value.id; draw(); }
    });
    return saving;
  }
  async function open(next) {
    if (timer) void save();
    await saving; // or the note being saved would take over the new one
    id = next;
    area.value = notes.find((n) => n.id === id)?.text || '';
    draw();
    area.focus();
  }
  async function remove() {
    if (area.value.trim() && !await confirmDialog({ title: 'Delete this note?', text: 'It can’t be restored.', confirm: 'Delete', danger: true })) return;
    clearTimeout(timer);
    timer = 0;
    await saving;
    if (id) await voice.remove({ kind: 'notes', id });
    await open(notes.find((n) => n.id !== id)?.id ?? null);
  }

  const list = h('div', { class: 'notes-list' });
  const picker = h('select', { class: 'select', 'aria-label': 'Open note', onchange: () => open(picker.value || null) });
  const newButton = iconButton('plus', 'New note', () => open(null));
  const deleteButton = iconButton('trash', 'Delete note', remove);
  if (floating) {
    root.append(h('div', { class: 'scratch-bar' }, picker, newButton, deleteButton), h('div', { class: 'editor' }, area));
  } else {
    root.append(h('div', { class: 'notes' },
      h('div', { class: 'notes-side' }, h('header', {}, h('h1', {}, 'Scratchpad'), newButton), list),
      h('div', { class: 'editor' }, h('div', { class: 'editor-bar' }, info,
        iconButton('float', 'Open in a small window', () => voice.dictate({ action: 'scratchpad' })), deleteButton), area)));
  }

  function draw() {
    const note = notes.find((n) => n.id === id);
    info.textContent = note ? `Edited ${dayLabel(note.at).toLowerCase()}` : 'New note';
    deleteButton.disabled = !note;
    list.replaceChildren(...notes.map((n) => h('button', { type: 'button', class: 'note', 'aria-current': String(n.id === id), onclick: () => open(n.id) },
      h('strong', {}, title(n.text)), h('small', {}, dayLabel(n.at)))));
    picker.replaceChildren(...(note ? [] : [h('option', { value: '' }, 'New note')]), ...notes.map((n) => h('option', { value: n.id }, title(n.text))));
    picker.value = id || '';
  }

  let first = true;
  return {
    update(next) {
      notes = [...next].sort((a, b) => b.at - a.at);
      if (first) {
        first = false;
        id = notes[0]?.id ?? null;
        area.value = notes[0]?.text || '';
      } else if (!timer && id) {
        const note = notes.find((n) => n.id === id);
        if (!note) { id = notes[0]?.id ?? null; area.value = notes[0]?.text || ''; }
        else if (document.activeElement !== area && area.value !== note.text) area.value = note.text; // edited in the other window
      }
      draw();
    },
  };
}
