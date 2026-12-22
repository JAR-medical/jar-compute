/** Shortcut names shared by the native helper, the settings page and the tray. */

const MODS = ['Fn', 'Ctrl', 'Alt', 'Shift', 'Meta'];
const SIDED = /^[LR](Ctrl|Alt|Shift|Meta)$/;

/** Name of the Linux launcher file. Wayland desktops use it to tell which app asks for shortcuts. */
export const LINUX_APP_ID = 'tech.jar_medical.Compute';

export const SHORTCUT_IDS = ['ptt', 'hands', 'paste', 'scratchpad', 'cancel'];

export function defaultShortcuts(platform = process.platform, wayland = false) {
  if (platform === 'darwin') {
    return { ptt: 'Fn', hands: 'Fn+Space', paste: 'Ctrl+Meta+V', scratchpad: 'Alt+S', cancel: 'Escape' };
  }
  // Wayland desktops only accept a normal key with modifiers, and would keep Esc from every other app. No Alt here:
  // the desktop keeps the normal key to itself, so the focused app would see Alt alone and jump to its menu.
  if (wayland) return { ptt: 'Ctrl+Meta+Space', hands: 'Ctrl+Shift+Space', paste: 'Ctrl+Meta+V', scratchpad: 'Ctrl+Meta+N', cancel: '' };
  const scratchpad = platform === 'linux' ? 'Ctrl+Alt+N' : 'Alt+Meta+S'; // GNOME uses Alt+Super+S for its screen reader
  return { ptt: 'Ctrl+Meta', hands: 'Ctrl+Meta+Space', paste: 'Alt+Shift+Z', scratchpad, cancel: 'Escape' };
}

/** "LCtrl+LMeta" -> "Ctrl+Meta". A single right-hand modifier keeps its side, e.g. "RAlt". */
export function normalizeChord(keys) {
  const list = String(keys || '').split('+').map((k) => k.trim()).filter(Boolean);
  if (list.length === 1 && /^R(Ctrl|Alt|Shift|Meta)$/.test(list[0])) return list[0];
  const names = [...new Set(list.map((k) => (SIDED.test(k) ? k.slice(1) : k)))];
  const rank = (k) => { const i = MODS.indexOf(k); return i < 0 ? MODS.length : i; };
  return names.sort((a, b) => rank(a) - rank(b)).join('+');
}

/** Returns an error message, or '' when the shortcut can be used. */
export function validateChord(id, chord, all = {}) {
  const keys = chord.split('+').filter(Boolean);
  if (!keys.length) return id === 'ptt' || id === 'hands' ? 'Press the keys you want to use.' : '';
  if (keys.some((k) => k === 'Other' || !/^[A-Za-z0-9]{1,12}$/.test(k))) return 'That key can’t be used in a shortcut.';
  if (keys.length > 3) return 'Use at most three keys.';
  const base = keys.map((k) => k.replace(/^[LR](?=Ctrl|Alt|Shift|Meta)/, ''));
  const plain = base.filter((k) => !MODS.includes(k));
  if (plain.length > 1) return 'Use one normal key plus modifiers.';
  const alone = plain.length === 1 && keys.length === 1;
  if (alone && !/^F\d+$/.test(plain[0]) && !(id === 'cancel' && plain[0] === 'Escape')) {
    return 'Add a modifier, so normal typing doesn’t trigger it.';
  }
  if (plain.length === 1 && keys.length === 2 && base.includes('Shift') && !/^F\d+$/.test(plain[0])) {
    return 'Shift plus one key is normal typing. Add another modifier.';
  }
  if (!plain.length && keys.length === 1 && base[0] === 'Shift') return 'Shift alone is needed for typing.';
  if (!plain.length && id !== 'ptt' && id !== 'hands') return 'Add a normal key to this shortcut.';
  for (const [other, value] of Object.entries(all)) {
    if (other !== id && value === chord) return 'Another shortcut already uses these keys.';
  }
  return '';
}

/** Key caps for display, e.g. ["⌃", "⌘", "V"] on a Mac. */
export function chordLabels(chord, platform = process.platform) {
  const mac = { Fn: 'fn', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘', Escape: 'esc', Enter: '↩', Backspace: '⌫' };
  const pc = { Meta: platform === 'win32' ? 'Win' : 'Super', Escape: 'Esc' };
  const arrows = { Left: '←', Right: '→', Up: '↑', Down: '↓' };
  const map = { ...arrows, ...(platform === 'darwin' ? mac : pc) };
  return String(chord || '').split('+').filter(Boolean).map((k) => {
    const right = /^R(Ctrl|Alt|Shift|Meta)$/.exec(k);
    return right ? `Right ${map[right[1]] || right[1]}` : map[k] || k;
  });
}

/** Key caps for what a Wayland desktop reports, e.g. "Press <Control><Alt>space" or "Ctrl+Alt+Space". */
export function triggerLabels(trigger) {
  const names = { control: 'Ctrl', ctrl: 'Ctrl', primary: 'Ctrl', alt: 'Alt', shift: 'Shift', super: 'Super', meta: 'Super', logo: 'Super' };
  return String(trigger || '').replace(/^press\s+/i, '').replace(/<(\w+)>/g, '$1+').split('+').map((k) => k.trim()).filter(Boolean)
    .map((k) => names[k.toLowerCase()] || k[0].toUpperCase() + k.slice(1));
}
