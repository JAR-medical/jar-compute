import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countTodos, enterInList, fileName, fromMarkdown, matchesNote, notePreview, noteTags, noteTitle, sortNotes, toHtml, toMarkdown, toggleCheck, toggleList, typedList, withTitle,
} from '../app/voice/notes.mjs';

/** Applies an edit and marks the cursor with |, or the selection with [ ]. */
const apply = (value, e) => {
  const out = value.slice(0, e.from) + e.insert + value.slice(e.to);
  return e.start === e.end ? `${out.slice(0, e.start)}|${out.slice(e.start)}` : `${out.slice(0, e.start)}[${out.slice(e.start, e.end)}]${out.slice(e.end)}`;
};
/** Runs `fn` with the cursor where the | is. */
const at = (marked, fn, ...rest) => { const pos = marked.indexOf('|'); const value = marked.replace('|', ''); const e = fn(value, pos, ...rest); return e && apply(value, e); };

test('titles, previews and tags come from the text', () => {
  assert.equal(noteTitle({ text: '\n\n☐ Milk\n☐ Eggs' }), 'Milk');
  assert.equal(noteTitle({ title: ' Shopping ', text: 'x' }), 'Shopping');
  assert.equal(noteTitle({ text: '  \n ' }), 'Empty note');
  assert.equal(notePreview({ text: '# Plan\n\n• one\n2. two' }), 'one · two');
  assert.equal(notePreview({ title: 'Plan', text: 'one\ntwo' }), 'one · two');
  assert.deepEqual(noteTags({ title: '#Übung', text: 'a #sk-1 b#no (#Test) #12 https://x.org/#anchor #test' }), ['übung', 'sk-1', 'test']);
  assert.equal(matchesNote({ title: 'Exercise', text: 'Two patients at the bus' }, 'BUS exer'), true);
  assert.equal(matchesNote({ text: 'Two patients' }, 'two buses'), false);
});

test('pinned notes come first, then the chosen order', () => {
  const notes = [{ id: 1, text: 'b10', at: 3 }, { id: 2, text: 'b9', at: 2, created: 9 }, { id: 3, text: 'c', at: 1, pinned: true }];
  assert.deepEqual(sortNotes(notes).map((n) => n.id), [3, 1, 2]);
  assert.deepEqual(sortNotes(notes, 'created').map((n) => n.id), [3, 2, 1]);
  assert.deepEqual(sortNotes(notes, 'title').map((n) => n.id), [3, 2, 1]);
});

test('Enter goes on with a list and ends it on an empty item', () => {
  assert.equal(at('☑ Milk|', enterInList), '☑ Milk\n☐ |');
  assert.equal(at('• a|b\n• c', enterInList), '• a\n• |b\n• c');
  assert.equal(at('9. nine|', enterInList), '9. nine\n10. |');
  assert.equal(at('  • deep|', enterInList), '  • deep\n  • |');
  assert.equal(at('☐ Milk\n☐ |', enterInList), '☐ Milk\n|');
  assert.equal(at('☐ Milk\n☐|', enterInList), '☐ Milk\n|');
  assert.equal(at('plain|', enterInList), null);
  assert.equal(at('|☐ Milk', enterInList), null);
  assert.equal(at('3.5 mg|', enterInList), null);
});

test('typing "- " or "[] " starts a list', () => {
  assert.equal(at('- |', typedList), '• |');
  assert.equal(at('a\n  * |', typedList), 'a\n  • |');
  assert.equal(at('[] |', typedList), '☐ |');
  assert.equal(at('[ ] |x', typedList), '☐ |x');
  assert.equal(at('a - |', typedList), null);
});

test('lines become a list and plain again', () => {
  assert.equal(at('Mi|lk', toggleList, 2, '☐'), '☐ Mi|lk');
  assert.equal(at('☐ Mi|lk', toggleList, 4, '☐'), 'Mi|lk');
  assert.equal(at('☑ Mi|lk', toggleList, 4, '☐'), 'Mi|lk');
  assert.equal(at('|', toggleList, 0, '•'), '• |');
  assert.equal(apply('a\n\nb\nc', toggleList('a\n\nb\nc', 0, 4, '•')), '[• a\n\n• b]\nc');
  assert.equal(apply('• a\n☑ b\n', toggleList('• a\n☑ b\n', 0, 8, '☐')), '[☐ a\n☑ b]\n');
  assert.equal(apply('☐ a\n☑ b', toggleList('☐ a\n☑ b', 0, 7, '☐')), '[a\nb]');
  assert.equal(at('1. on|e', toggleList, 5, '•'), '• on|e');
});

test('only a click on the box ticks it', () => {
  assert.equal(at('|☐ Milk', toggleCheck), '☑ |Milk');
  assert.equal(at('a\n  ☑| Milk', toggleCheck), 'a\n  ☐ |Milk');
  assert.equal(at('☐ M|ilk', toggleCheck), null);
  assert.equal(at('• |Milk', toggleCheck), null);
  assert.deepEqual(countTodos('☐ a\n  ☑ b\n☑ c ☐'), { done: 2, all: 3 });
});

test('Markdown files and notes turn into each other', () => {
  const note = { title: 'Shopping', text: '☐ Milk\n☑ Eggs\n  • brown\n1. first' };
  const md = '# Shopping\n\n- [ ] Milk\n- [x] Eggs\n  - brown\n1. first\n';
  assert.equal(toMarkdown(note), md);
  assert.deepEqual(fromMarkdown(md, 'file'), note);
  assert.deepEqual(fromMarkdown('\uFEFFjust\r\ntext\r\n', 'from the phone'), { title: 'from the phone', text: 'just\ntext' });
  assert.deepEqual(withTitle({ text: '\nFirst\n\nSecond' }), { title: 'First', text: 'Second' });
  const long = 'x'.repeat(300);
  assert.equal(withTitle({ text: long }).text, long, 'a long first line is not cut off');
});

test('file names are safe on every system, and a printed note is only text', () => {
  assert.equal(fileName({ title: 'A/B: "C"?\u0007 ..' }, 'md'), 'A B C.md');
  assert.equal(fileName({ title: '???', text: '' }, 'txt'), 'Note.txt');
  const html = toHtml({ title: '<img src=x>', text: '☑ <b>&"\n\nend' }, 'today');
  assert.doesNotMatch(html.replace(/<style>[\s\S]*<\/style>/, ''), /<img|<b>&/);
  assert.match(html, /class="item todo done"/);
});
