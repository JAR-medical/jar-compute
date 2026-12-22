import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { appImageLauncher, setAutostart } from './autostart.mjs';

/**
 * Cleanly uninstalls J.A.R. Compute from the user's machine:
 *   1. Stops & kills any active sandboxed worker process
 *   2. Removes OS login autostart entry
 *   3. Deletes the isolated sandbox directory and local app data/config
 *   4. Triggers native OS app removal (Windows NSIS uninstaller / macOS Trash / Linux AppImage cleanup)
 */
export async function performCleanUninstall({ electronApp, shell, supervisor, userDataDir }) {
  // 1. Stop worker & wipe active sandbox
  if (supervisor) {
    await supervisor.destroy();
  }

  // 2. Remove autostart cleanly
  setAutostart(electronApp, false);

  // 3. Delete all local config, logs, and isolated sandbox directories
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {}

  const actions = [];

  if (process.platform === 'win32') {
    const exeDir = path.dirname(process.execPath);
    const uninstaller = path.join(exeDir, 'Uninstall J.A.R. Compute.exe');
    if (fs.existsSync(uninstaller)) {
      const child = spawn(uninstaller, [], { detached: true, stdio: 'ignore' });
      child.unref();
      actions.push('Launched Windows uninstaller.');
    } else {
      actions.push('Removed autostart and local sandbox data.');
    }
  } else if (process.platform === 'darwin') {
    const marker = '.app/Contents/MacOS/';
    const idx = process.execPath.indexOf(marker);
    if (idx !== -1) {
      const appBundle = process.execPath.slice(0, idx + 4);
      const inApps =
        appBundle.startsWith('/Applications/') ||
        appBundle.startsWith(path.join(os.homedir(), 'Applications') + path.sep);
      if (inApps && shell && typeof shell.trashItem === 'function') {
        try {
          await shell.trashItem(appBundle);
          actions.push(`Moved ${path.basename(appBundle)} to Trash.`);
        } catch {
          shell.showItemInFolder(appBundle);
          actions.push(`Revealed ${path.basename(appBundle)} in Finder so you can drag it to Trash.`);
        }
      } else if (shell) {
        shell.showItemInFolder(appBundle);
        actions.push(`Revealed ${path.basename(appBundle)} in Finder.`);
      }
    }
  } else if (process.platform === 'linux') {
    const desktopEntry = path.join(
      process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
      'applications',
      'jar-compute.desktop'
    );
    for (const file of [desktopEntry, appImageLauncher()]) try { fs.rmSync(file, { force: true }); } catch {}

    if (process.env.APPIMAGE && fs.existsSync(process.env.APPIMAGE)) {
      try {
        await shell.trashItem(process.env.APPIMAGE);
        actions.push('Moved AppImage to Trash.');
      } catch {
        actions.push(`You can now delete ${process.env.APPIMAGE}.`);
      }
    } else {
      actions.push('Autostart and sandbox data removed. If installed via .deb, run: sudo apt remove jar-compute');
    }
  }

  return { ok: true, actions };
}
