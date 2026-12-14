import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Cross-platform user-level login autostart manager (zero admin privileges).
 * Only enabled AFTER explicit user consent.
 */
export function setAutostart(electronApp, enabled) {
  const platform = process.platform;

  if (platform === 'darwin' || platform === 'win32') {
    try {
      electronApp.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        openAsHidden: true,
        args: ['--autostart'],
      });
      return { ok: true, method: platform === 'darwin' ? 'macOS Login Item' : 'Windows HKCU Run' };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  if (platform === 'linux') {
    try {
      const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
      const autostartDir = path.join(configHome, 'autostart');
      const desktopFile = path.join(autostartDir, 'jar-compute.desktop');

      if (!enabled) {
        if (fs.existsSync(desktopFile)) fs.unlinkSync(desktopFile);
        return { ok: true, method: 'XDG Autostart (removed)' };
      }

      fs.mkdirSync(autostartDir, { recursive: true });
      const execPath = process.env.APPIMAGE || process.execPath;
      const content = [
        '[Desktop Entry]',
        'Type=Application',
        'Version=1.0',
        'Name=J.A.R. Compute',
        'Comment=Sandboxed scientific research compute for J.A.R. Medical',
        `Exec="${execPath}" --autostart`,
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        'Categories=Science;Utility;',
        '',
      ].join('\n');
      fs.writeFileSync(desktopFile, content, { mode: 0o644 });
      return { ok: true, method: 'XDG Autostart (.desktop)' };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  return { ok: false, error: `Unsupported platform: ${platform}` };
}
