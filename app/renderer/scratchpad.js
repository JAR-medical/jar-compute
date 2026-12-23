import { createNotes } from './notes.js';
import { voice } from './ui.js';

const notes = createNotes(document.body, { floating: true });
voice.on('state', (state) => notes.update(state));
const state = await voice.state();
document.body.dataset.platform = state.platform;
notes.update(state);
window.addEventListener('keydown', (e) => {
  if (e.key !== 'n' || !(state.platform === 'darwin' ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return;
  e.preventDefault();
  void notes.create();
});
