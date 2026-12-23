import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { appImageLauncher, setAutostart } from './autostart.mjs';

/** Removes the login entry and all local data, then the app itself in the way each system does it. */
export async function performCleanUninstall({ electronApp, shell, userDataDir }) {
  setAutostart(electronApp, false);
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {}

  const actions = [];

  if (process.platform === 'win32') {
    const exeDir = path.dirname(process.execPath);
    const uninstaller = path.join(exeDir, 'Uninstall JAR Auris.exe');
    if (fs.existsSync(uninstaller)) {
      const child = spawn(uninstaller, [], { detached: true, stdio: 'ignore' });
      child.unref();
      actions.push('The Windows uninstaller opens next and removes the app.');
    } else {
      actions.push('To remove the app itself, open Settings, Apps in Windows.');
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
          actions.push('The app is in the Trash.');
        } catch {
          shell.showItemInFolder(appBundle);
          actions.push(`Drag ${path.basename(appBundle)} from the Finder window to the Trash.`);
        }
      } else if (shell) {
        shell.showItemInFolder(appBundle);
        actions.push(`Drag ${path.basename(appBundle)} from the Finder window to the Trash.`);
      }
    }
  } else if (process.platform === 'linux') {
    const desktopEntry = path.join(
      process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
      'applications',
      'jar-auris.desktop'
    );
    for (const file of [desktopEntry, appImageLauncher()]) try { fs.rmSync(file, { force: true }); } catch {}

    if (process.env.APPIMAGE && fs.existsSync(process.env.APPIMAGE)) {
      try {
        await shell.trashItem(process.env.APPIMAGE);
        actions.push('The app is in the Trash.');
      } catch {
        actions.push(`You can now delete ${process.env.APPIMAGE}.`);
      }
    } else {
      actions.push('To remove the app itself, run: sudo apt remove jar-auris');
    }
  }

  return { ok: true, actions };
}
