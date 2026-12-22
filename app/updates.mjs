import { autoUpdater as systemUpdater, AppImageUpdater, Provider, DebUpdater } from 'electron-updater';
import { releases, readUpdate, updateIntervalMs, updateKey } from '../shared/update-feed.mjs';

import { startMacUpdates } from './mac-update.mjs';
import { app, dialog, session, shell } from 'electron';

async function fetchManifest() {
  const response = await fetch(releases + '/latest/download/updates.json', {
    signal: AbortSignal.timeout(20000), credentials: 'omit',
  });
  if (!response.ok) throw new Error('Release unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 65536) throw new Error('Release manifest too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export function startUpdates(report) {
  if (!JAR_UPDATE_KEY) return null;
  const key = updateKey(JAR_UPDATE_KEY);
  if (process.platform === 'darwin') {
    return startMacUpdates(report, async () =>
      readUpdate(await fetchManifest(), key, 'darwin-' + process.arch, true),
      { app, dialog, session, shell });
  }
  const autoUpdater = process.platform === 'linux' && process.env.APPIMAGE
    ? new AppImageUpdater() : systemUpdater;
  const platform = autoUpdater instanceof DebUpdater ? 'deb' : process.platform;
  class SignedProvider extends Provider {
    constructor(_options, _updater, runtime) { super(runtime); }
    async getLatestVersion() {
      return readUpdate(await fetchManifest(), key, platform + '-' + process.arch);
    }
    resolveFiles(info) {
      return info.files.map(file => ({ url: new URL(file.url), info: file }));
    }
  }

  autoUpdater.logger = null;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.setFeedURL({ provider: 'custom', updateProvider: SignedProvider });
  let busy = false;
  let ready = false;
  autoUpdater.on('error', () => { ready = false; report('Update failed · retry later'); });
  autoUpdater.on('update-downloaded', () => {
    ready = true;
    report('Update ready · installs on quit');
  });
  async function check() {
    if (busy || ready) return;
    busy = true;
    try {
      report('Checking for updates…');
      const result = await autoUpdater.checkForUpdates();
      if (result?.downloadPromise) {
        report('Downloading update…');
        await result.downloadPromise;
      } else {
        report(result ? 'Up to date' : 'Updates unavailable');
      }
    } catch {
      report('Update failed · retry later');
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(check, updateIntervalMs);
  void check();
  return {
    check,
    install() {
      if (!ready) return false;
      autoUpdater.quitAndInstall(false, true);
      return true;
    },
    stop() {
      clearInterval(timer);
      autoUpdater.autoInstallOnAppQuit = false;
    },
  };
}
