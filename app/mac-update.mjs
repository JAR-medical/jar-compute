import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { updateIntervalMs } from '../shared/update-feed.mjs';

// An ad hoc build does not provide a stable publisher identity to Squirrel.Mac.
// Use Chromium's normal download path and leave installation to the user.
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

export function startMacUpdates(report, latest, { app, session, dialog, shell }) {
  let stopped = false, busy = false, prompted = '';
  async function check(manual = true) {
    if (busy || stopped) return;
    busy = true;
    try {
      report('Checking for updates…');
      const info = await latest();
      if (stopped) return;
      if (!isNewer(info.version, app.getVersion())) return report('Up to date');
      const file = info.files[0];
      const root = path.join(app.getPath('userData'), 'verified-updates');
      const destination = path.join(root, 'JAR-Compute-' + info.version + '.dmg');
      if (!await verified(destination, file)) {
        report('Downloading update…');
        await mkdir(root, { recursive: true, mode: 0o700 });
        const dir = await mkdtemp(path.join(root, 'incoming-'));
        const incoming = path.join(dir, 'download.dmg');
        try {
          await download(session, file, incoming);
          if (!await verified(incoming, file)) throw new Error('Invalid update');
          await chmod(incoming, 0o600);
          await rename(incoming, destination);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }
      if (stopped) return;
      report('Update ready · check again to show in Finder');
      if (!manual && prompted === info.version) return;
      prompted = info.version;
      const choice = await dialog.showMessageBox({
        type: 'info', title: 'JAR Auris update', message: 'Version ' + info.version + ' is ready.',
        detail: 'The download matches the signed JAR update manifest. Open the disk image in Finder and drag the app into Applications to replace the old version. macOS will check the publisher.',
        buttons: ['Show in Finder and quit', 'Later'], defaultId: 1, cancelId: 1,
      });
      if (!stopped && choice.response === 0 && await verified(destination, file)) {
        shell.showItemInFolder(destination);
        app.quit();
      }
    } catch {
      if (!stopped) report('Update failed · retry later');
    } finally { busy = false; }
  }
  const timer = setInterval(() => void check(false), updateIntervalMs);
  void check(false);
  return { check, install: () => check(true), stop() { stopped = true; clearInterval(timer); } };
}
