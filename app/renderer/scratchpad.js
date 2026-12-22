import { createNotes } from './notes.js';
import { voice } from './ui.js';

const notes = createNotes(document.body, { floating: true });
voice.on('state', (state) => notes.update(state.notes));
const state = await voice.state();
document.body.dataset.platform = state.platform;
notes.update(state.notes);
