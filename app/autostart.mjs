import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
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
        'Comment=Sandboxed scientific research compute for J.A.R. Medical',
        `Exec="${execPath}" --autostart`,
        'Icon=jar-compute',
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
