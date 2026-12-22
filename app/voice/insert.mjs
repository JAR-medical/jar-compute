import { execFile, spawn } from 'node:child_process';
import { linuxPasteKeys } from './apps.mjs';

const run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 3000 }, (err, stdout) => resolve(err ? null : String(stdout)));
});
/** Runs a command that reads its input and may stay in the background, like wl-copy. */
const feed = (cmd, input) => new Promise((resolve) => {
  const child = spawn(cmd, [], { stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000 });
  child.on('error', () => resolve(false));
  child.on('exit', (code) => resolve(code === 0));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
});
const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Reads everything on the clipboard now, because an item is gone once the clipboard changes. */
async function copyOf(clipboard) {
  const items = await clipboard.read().catch(() => []);
  const copies = await Promise.all(items.map(async (item) => Object.fromEntries((await Promise.all(
    item.types.map(async (type) => [type, await item.getType(type).catch(() => null)]))).filter(([, data]) => data !== null))));
  return copies.filter((data) => Object.keys(data).length);
}

/** Among Wayland desktops, only GNOME shares its clipboard with an app that isn't in focus. */
export const sharesClipboard = (wayland, desktop = '') => !wayland || /gnome/i.test(desktop);

/** Puts dictated text into the focused app. Falls back to the clipboard when pasting isn't possible. */
export function createInserter({
  clipboard, ClipboardItem, helper, settings, platform = process.platform, wayland = false, desktop = '',
  restoreMs = 700, giveUpMs = 2500,
}) {
  const pasteKeys = platform === 'darwin' ? '⌘V' : 'Ctrl+V';
  const sharedClipboard = sharesClipboard(wayland, desktop);
  async function copy(text) {
    await clipboard.writeText(text);
    if (sharedClipboard) return;
    if (/kde/i.test(desktop)) await helper.request(`copy ${base64(text)}`, 'copied', 1500);
    else await feed('wl-copy', text);
  }
  // Keys that the user still holds would turn ours into another shortcut. Only macOS keeps them apart.
  // Wayland tells nothing about modifiers, so give the user a moment to let go of them.
  const keysFree = async () => { if (platform !== 'darwin') await helper.released(wayland ? 200 : 0); };
  const copied = async (text, why) => {
    await copy(text);
    return { pasted: false, reason: `${why} Copied. Press ${pasteKeys} to paste.` };
  };

  // ---- Linux: the helper offers the text and tells when the other app has read it, the rest happens here ----

  let pending = null; // the user's clipboard while the dictated text is on it: { text, saved, timer }
  let restoring = Promise.resolve();
  function restore() {
    const { text, saved } = pending;
    pending = null;
    restoring = (async () => {
      // Leave it alone if the user copied something in the meantime.
      if (await clipboard.readText() === text) await clipboard.write(saved.map((data) => new ClipboardItem(data)));
    })().catch(() => {});
  }

  /** Presses the paste keys. Resolves with the name of what pressed them, or null if nothing could. */
  async function pressPaste(keys) {
    if (!wayland || helper.status.access) {
      if ((await helper.request(`paste ${keys}`.trim(), 'sent', wayland ? 8000 : 2500))?.ok) return 'helper';
      if (!wayland) return null;
    }
    // Without the desktop's permission, try the input tools that some users have installed.
    const mods = keys ? ['ctrl', 'shift'] : ['ctrl'];
    const press = mods.flatMap((m) => ['-M', m]), release = mods.flatMap((m) => ['-m', m]);
    if ((await run('wtype', [...press, 'v', ...release])) !== null) return 'wtype';
    const codes = keys ? ['29:1', '42:1', '47:1', '47:0', '42:0', '29:0'] : ['29:1', '47:1', '47:0', '29:0'];
    return (await run('ydotool', ['key', ...codes])) !== null ? 'ydotool' : null;
  }

  async function insertLinux(text, app) {
    // On X11 the clipboard belongs to the program that copied. If that hangs, the dictation waits only a moment.
    const patiently = (work, otherwise) => Promise.race([work, sleep(1500).then(() => otherwise)]);
    await patiently(restoring);
    const keepOld = settings().restoreClipboard && sharedClipboard;
    let saved = [];
    if (keepOld) {
      const again = pending && await patiently(clipboard.readText()) === pending.text; // still the previous dictation
      saved = again ? pending.saved : await patiently(copyOf(clipboard), []);
    }
    clearTimeout(pending?.timer);
    pending = null;

    const keys = linuxPasteKeys(app);
    const flags = (keys === 'insert' ? 1 : 0) + (keepOld ? 2 : 0);
    let offered = false;
    if (sharedClipboard) {
      // Clipboard managers read it at once, and on Wayland so does the desktop, which then has it ready for the app.
      // After that, the next one to read it is the app in focus.
      const kept = helper.next('kept', wayland ? 1000 : 100);
      offered = Boolean((await helper.request(`offer ${flags} ${base64(text)}`, 'offer'))?.ok);
      if (offered) await kept;
    }
    if (!offered) await copy(text);
    await sleep(50);
    const by = await pressPaste(keys);
    if (!by) {
      return copied(text, wayland && helper.status.paste && !helper.status.access
        ? 'Inserting text isn’t allowed yet, see Settings.' : 'This desktop doesn’t allow automatic pasting.');
    }
    const known = offered && by === 'helper';
    for (const end = Date.now() + giveUpMs; known && !helper.taken;) {
      if (Date.now() > end) return copied(text, 'No text field is selected.');
      await sleep(20);
    }
    if (saved.length) pending = { text, saved, timer: setTimeout(restore, known ? restoreMs : giveUpMs) };
    return { pasted: true };
  }

  return async function insert({ text, pressEnter = false, app = null }) {
    let result = { pasted: true };
    await keysFree();
    if (text) {
      if (platform === 'linux') {
        result = await insertLinux(text, app);
      } else if (!helper.status.running || !helper.status.access) {
        return copied(text, platform === 'darwin' ? 'Accessibility access is off.' : 'Automatic pasting isn’t available.');
      } else {
        const b64 = base64(text);
        const sent = b64.length < 500000
          ? await helper.request(`insert ${settings().restoreClipboard ? 1 : 0} ${b64}`, 'sent', 6000)
          : null;
        if (!sent?.ok) return copied(text, 'Pasting didn’t work.');
        if (sent.focus === false) return { pasted: false, reason: `No text field is selected. Copied. Press ${pasteKeys} to paste.` };
      }
    }
    if (pressEnter && result.pasted) {
      await sleep(120);
      await keysFree();
      if (!wayland || helper.status.access) await helper.request('enter', 'sent', 2500);
      else await run('wtype', ['-k', 'Return']);
    }
    return result;
  };
}

/** Mutes the speakers during a dictation and restores the previous state afterwards. */
export function createMuter({ helper, platform = process.platform }) {
  let muted = false;
  let mixer = null; // Linux: the command that was found when muting
  /** Resolves with true when the sound was already off, so it is left alone afterwards. */
  async function set(on) {
    if (platform === 'win32') return (await helper.request(`mute ${on ? 1 : 0}`, 'mute', 1500))?.was ?? true;
    if (platform === 'darwin') {
      if (on) {
        const was = await run('osascript', ['-e', 'output muted of (get volume settings)']);
        if (was === null || /true|missing/.test(was)) return true;
      }
      await run('osascript', ['-e', `set volume output muted ${on}`]); // unmuting starts at once, the app may be quitting
      return false;
    }
    if (on) {
      const state = await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@']);
      const pulse = state === null ? await run('pactl', ['get-sink-mute', '@DEFAULT_SINK@']) : '';
      if (pulse === null || /MUTED/.test(state || '') || /yes/i.test(pulse)) return true;
      mixer = state === null ? ['pactl', 'set-sink-mute', '@DEFAULT_SINK@'] : ['wpctl', 'set-mute', '@DEFAULT_AUDIO_SINK@'];
    }
    await run(mixer[0], [...mixer.slice(1), on ? '1' : '0']);
    return false;
  }
  let chain = Promise.resolve();
  return {
    mute() { chain = chain.then(async () => { if (!muted) muted = !(await set(true)); }).catch(() => {}); return chain; },
    restore() { chain = chain.then(async () => { if (muted) { muted = false; await set(false); } }).catch(() => {}); return chain; },
  };
}
