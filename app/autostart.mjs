import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LINUX_APP_ID } from './voice/shortcuts.mjs';

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** The launcher file an AppImage doesn't install by itself. */
export function appImageLauncher() {
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'applications', `${LINUX_APP_ID}.desktop`);
}

/** Wayland desktops only grant shortcuts to an app that has a launcher, so an AppImage writes its own. */
export function registerAppImage(userDataDir, icon) {
  if (process.platform !== 'linux' || !process.env.APPIMAGE) return;
  try {
    const iconCopy = path.join(userDataDir, 'icon.png');
    fs.copyFileSync(icon, iconCopy);
    const content = [
      '[Desktop Entry]', 'Type=Application', 'Name=J.A.R. Compute', 'Comment=Voice dictation for every app',
      `Exec="${process.env.APPIMAGE}" %U`, `Icon=${iconCopy}`, 'Terminal=false', `StartupWMClass=${LINUX_APP_ID}`, 'Categories=Utility;', '',
    ].join('\n');
    fs.mkdirSync(path.dirname(appImageLauncher()), { recursive: true });
    fs.writeFileSync(appImageLauncher(), content, { mode: 0o644 });
  } catch {} // without it, the desktop may refuse the shortcuts and the app says so
}

/**
 * Cross-platform user-level login autostart manager (zero admin privileges).
 * Only enabled AFTER explicit user consent.
 */
export function setAutostart(electronApp, enabled) {
  const platform = process.platform;

  if (platform === 'darwin') {
    try {
      const agentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
      const plistPath = path.join(agentsDir, 'tech.jar-medical.compute.plist');

      // Clear any legacy SMAppService Login Item to prevent duplicate launches
      try {
        electronApp?.setLoginItemSettings?.({ openAtLogin: false });
      } catch {}

      if (!enabled) {
        if (fs.existsSync(plistPath)) fs.unlinkSync(plistPath);
        return { ok: true, method: 'macOS LaunchAgent (removed)' };
      }

      fs.mkdirSync(agentsDir, { recursive: true });
      const plist = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0">',
        '<dict>',
        '  <key>Label</key>',
        '  <string>tech.jar-medical.compute</string>',
        '  <key>ProgramArguments</key>',
        '  <array>',
        `    <string>${escapeXml(process.execPath)}</string>`,
        '    <string>--autostart</string>',
        '  </array>',
        '  <key>RunAtLoad</key>',
        '  <true/>',
        '  <key>KeepAlive</key>',
        '  <false/>',
        '  <key>LimitLoadToSessionType</key>',
        '  <string>Aqua</string>',
        '</dict>',
        '</plist>',
        '',
      ].join('\n');
      fs.writeFileSync(plistPath, plist, { mode: 0o644 });
      return { ok: true, method: 'macOS LaunchAgent' };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  if (platform === 'win32') {
    try {
      electronApp.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        path: process.execPath,
        args: ['--autostart'],
      });
      return { ok: true, method: 'Windows HKCU Run' };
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
        'Comment=Voice dictation for every app',
        `Exec="${execPath}" --autostart`,
        'Icon=jar-compute',
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        'Categories=Utility;',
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
