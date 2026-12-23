import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, rmSync } from 'node:fs';
import { access, chmod, lstat, mkdir, mkdtemp, open, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { updateIntervalMs } from '../shared/update-feed.mjs';

const run = promisify(execFile);
const BUNDLE_ID = 'tech.jar-medical.auris';
const STAGE = '.jar-auris-update-';

// Squirrel.Mac needs a stable publisher identity, which an ad hoc build doesn't have. So the app replaces itself:
// the signed manifest vouches for the .zip, and a small script swaps the app after it has quit.

/** Downloads without the quarantine mark. The caller compares the checksum from the signed manifest. */
async function downloadArchive(file, destination) {
  const response = await fetch(file.url, { signal: AbortSignal.timeout(20 * 60 * 1000), credentials: 'omit' });
  if (!response.ok) throw new Error('Update unavailable');
  const out = await open(destination, 'wx', 0o600);
  try {
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > file.size) throw new Error('Unexpected update download');
      await out.writeFile(chunk);
    }
  } finally { await out.close(); }
}

/** False on a disk image, for an app macOS runs from a hidden copy, and without the right to change the folder. */
export async function canReplace(bundle) {
  if (!bundle.endsWith('.app') || bundle.includes('/AppTranslocation/')) return false;
  try {
    if (!(await lstat(bundle)).isDirectory()) return false;
    await access(bundle, constants.W_OK);
    await access(path.dirname(bundle), constants.W_OK);
    return true;
  } catch { return false; }
}

/** Unpacks next to the app, so that swapping is only a rename. Returns the folder with new.app in it. */
export async function stageApp(archive, bundle, version) {
  const dir = await mkdtemp(path.join(path.dirname(bundle), STAGE));
  try {
    await run('/usr/bin/ditto', ['-x', '-k', archive, path.join(dir, 'unpacked')]);
    const apps = (await readdir(path.join(dir, 'unpacked'))).filter((name) => name.endsWith('.app'));
    if (apps.length !== 1) throw new Error('Unexpected update contents');
    const next = path.join(dir, 'new.app');
    await rename(path.join(dir, 'unpacked', apps[0]), next);
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', next]);
    const plist = path.join(next, 'Contents', 'Info.plist');
    const read = async (key) => (await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])).stdout.trim();
    if (await read('CFBundleIdentifier') !== BUNDLE_ID || await read('CFBundleShortVersionString') !== version) {
      throw new Error('Unexpected update contents');
    }
    return dir;
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

// Arguments: process to wait for, app, folder with new.app, 1 to open the app again, program that opens it.
// If the new app can't be put in place, the old one goes back.
const SWAP = `
pid=$1 app=$2 dir=$3 again=$4 opener=$5 n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n + 1)); [ "$n" -gt 600 ] && exit 1
  sleep 0.1
done
if [ -d "$dir/new.app" ] && mv "$app" "$dir/old.app"; then
  mv "$dir/new.app" "$app" || mv "$dir/old.app" "$app"
fi
if [ "$again" = 1 ]; then "$opener" -g "$app" || { sleep 2; "$opener" -g "$app"; }; fi
[ -d "$app" ] && rm -rf "$dir"
`;

export function swapApp({ pid = process.pid, bundle, dir, relaunch, opener = '/usr/bin/open' }) {
  const child = spawn('/bin/sh', ['-c', SWAP, 'jar-auris-update', String(pid), bundle, dir, relaunch ? '1' : '0', opener],
    { detached: true, stdio: 'ignore', cwd: '/' });
  child.unref();
  return child;
}

/** What a crash or a shutdown left behind. A folder that was just made may still be in use. */
async function clearStages(bundle) {
  const parent = path.dirname(bundle);
  for (const name of await readdir(parent).catch(() => [])) {
    if (!name.startsWith(STAGE)) continue;
    const dir = path.join(parent, name);
    const stat = await lstat(dir).catch(() => null);
    if (stat?.isDirectory() && Date.now() - stat.mtimeMs > 60 * 60 * 1000) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Where the app can't replace itself, use Chromium's normal download path and leave installation to the user.
async function download(session, file, destination) {
  const isolated = session.fromPartition('jar-update-' + randomUUID(), { cache: false });
  await new Promise((resolve, reject) => {
    let current;
    const timeout = setTimeout(() => {
      current?.cancel();
      reject(new Error('Update download timed out'));
    }, 20 * 60 * 1000);
    isolated.on('will-download', (event, item) => {
      if (current || item.getURLChain()[0] !== file.url ||
          (item.getTotalBytes() > 0 && item.getTotalBytes() !== file.size)) {
        event.preventDefault();
        clearTimeout(timeout);
        reject(new Error('Unexpected update download'));
        return;
      }
      current = item;
      item.setSavePath(destination);
      item.on('updated', () => {
        if (item.getReceivedBytes() > file.size) item.cancel();
      });
      item.once('done', (_event, state) => {
        clearTimeout(timeout);
        if (state === 'completed') resolve();
        else reject(new Error('Update did not finish'));
      });
    });
    isolated.downloadURL(file.url);
  });
}

async function verified(file, expected) {
  const stat = await lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.size !== expected.size) return false;
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('base64') === expected.sha512;
}

function isNewer(version, current) {
  const parts = current.split('.').map(Number);
  for (const [i, part] of version.split('.').entries()) {
    if (Number(part) !== parts[i]) return Number(part) > parts[i];
  }
  return false;
}

/** latest(diskImage) reads the signed manifest. failedVersion is an update that already didn't work by itself. */
export function startMacUpdates(report, latest, {
  app, session, dialog, shell, failedVersion = null, bundle = path.resolve(process.execPath, '../../..'), stage = stageApp, swap = swapApp,
}) {
  let stopped = false, busy = false, prompted = '';
  let prepared = null; // { version, dir }
  let relaunch = false;
  const root = path.join(app.getPath('userData'), 'verified-updates');

  /** Returns the path of the verified file. A finished download is used again. */
  async function fetchVerified(file, name, get) {
    const destination = path.join(root, name);
    if (await verified(destination, file)) return destination;
    report('Downloading update…');
    await mkdir(root, { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(path.join(root, 'incoming-'));
    const incoming = path.join(dir, 'download' + path.extname(name));
    try {
      await get(file, incoming);
      if (!await verified(incoming, file)) throw new Error('Invalid update');
      await chmod(incoming, 0o600);
      await rename(incoming, destination);
      return destination;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Returns false if this Mac couldn't unpack or check the app. A failed download throws and is tried again later. */
  async function prepare(info) {
    const archive = await fetchVerified(info.files[0], 'JAR-Auris-' + info.version + '.zip', downloadArchive);
    if (stopped) return true;
    const dir = await stage(archive, bundle, info.version).catch(() => null);
    if (!dir) return false;
    const old = prepared;
    prepared = { version: info.version, dir };
    if (stopped) discard();
    if (old) await rm(old.dir, { recursive: true, force: true });
    return true;
  }

  function discard() {
    if (prepared) rmSync(prepared.dir, { recursive: true, force: true });
    prepared = null;
  }

  async function offerDiskImage(manual) {
    const info = await latest(true);
    const file = info.files[0];
    const destination = await fetchVerified(file, 'JAR-Auris-' + info.version + '.dmg', (f, to) => download(session, f, to));
    if (stopped) return;
    report('Update ready · open it in Finder');
    if (!manual && prompted === info.version) return;
    prompted = info.version;
    const choice = await dialog.showMessageBox({
      type: 'info', title: 'JAR Auris update', message: 'Version ' + info.version + ' is ready.',
      detail: 'JAR Auris can’t replace itself here. Open the disk image in Finder and drag the app into Applications to replace the old version. After that, updates install by themselves.',
      buttons: ['Show in Finder and quit', 'Later'], defaultId: 1, cancelId: 1,
    });
    if (!stopped && choice.response === 0 && await verified(destination, file)) {
      shell.showItemInFolder(destination);
      app.quit();
    }
  }

  async function check(manual = true) {
    if (busy || stopped) return;
    busy = true;
    try {
      report('Checking for updates…');
      const info = await latest(false);
      if (stopped) return;
      if (!isNewer(info.version, app.getVersion())) {
        await rm(root, { recursive: true, force: true });
        return report('Up to date');
      }
      if (info.version !== prepared?.version) {
        const prepares = info.version !== failedVersion && await canReplace(bundle) && await prepare(info);
        if (!prepares) return await offerDiskImage(manual);
      }
      if (!stopped) report('Update ready · installs by itself');
    } catch {
      if (!stopped) report(prepared ? 'Update ready · installs by itself' : 'Update failed · retry later');
    } finally { busy = false; }
  }

  app.once('quit', () => {
    if (prepared && !stopped) swap({ bundle, dir: prepared.dir, relaunch });
  });
  const timer = setInterval(() => void check(false), updateIntervalMs);
  void clearStages(bundle);
  void check(false);
  return {
    check,
    ready: () => prepared?.version ?? null,
    install() {
      if (!prepared) return check(true);
      relaunch = true;
      app.quit();
      return true;
    },
    stop() { stopped = true; clearInterval(timer); discard(); },
  };
}
