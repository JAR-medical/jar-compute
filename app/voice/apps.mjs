/** Maps the app that has focus to a writing category (for Style and Insights). */

const RULES = [
  ['personal', /whatsapp|telegram|signal|discord|messenger|mobilesms|com\.apple\.messages|viber|threema|wire\b/i],
  ['work', /slack|teams|zoom|webex|mattermost|\belement\b|rocket\.?chat|nextcloud.?talk/i],
  ['email', /com\.apple\.mail|outlook|thunderbird|spark|superhuman|mailspring|airmail|evolution|geary|\bmail\b/i],
  ['documents', /winword|microsoft\.word|word\b|pages|notion|obsidian|onenote|libreoffice|soffice|notes\b|textedit|notepad|gedit|bear\b|craft\b|typora|scratchpad/i],
];

export const CATEGORIES = ['personal', 'work', 'email', 'documents', 'other'];

export function categorizeApp(app) {
  const probe = `${app?.id || ''} ${app?.name || ''}`;
  for (const [category, re] of RULES) if (re.test(probe)) return category;
  return 'other';
}

/** Terminals on Linux have paste keys of their own: "shift" is Ctrl+Shift+V, "insert" is Shift+Insert. */
export function linuxPasteKeys(app) {
  const probe = `${app?.id || ''} ${app?.name || ''}`;
  if (/xterm|rxvt/i.test(probe)) return 'insert';
  return /terminal|konsole|kitty|alacritty|tilix|terminator|terminology|wezterm|ghostty|ptyxis|kgx|gnome\.console|\bfoot(client)?\b|guake|yakuake|tilda|blackbox|retro-term|st-256color|warp\b/i.test(probe) ? 'shift' : '';
}
