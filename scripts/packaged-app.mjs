import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(rootDir, 'build', 'release');

/** The app that electron-builder has just packaged for this system. */
export function packagedApp(argPath) {
  if (process.platform === 'darwin') {
    const candidates = [
      argPath,
      path.join(releaseDir, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'JAR Auris.app'),
    ].filter(Boolean);
    const appDir = candidates.find((p) => fs.existsSync(p));
    if (!appDir) throw new Error(`No packaged macOS .app found in ${releaseDir}`);
    return {
      exePath: path.join(appDir, 'Contents', 'MacOS', 'JAR Auris'),
      resourcesDir: path.join(appDir, 'Contents', 'Resources'),
    };
  }
  if (process.platform === 'win32') {
    const dir = argPath || path.join(releaseDir, 'win-unpacked');
    if (!fs.existsSync(dir)) throw new Error(`No packaged Windows dir found at ${dir}`);
    return {
      exePath: path.join(dir, 'JAR Auris.exe'),
      resourcesDir: path.join(dir, 'resources'),
    };
  }
  if (process.platform === 'linux') {
    const candidates = [
      argPath,
      path.join(releaseDir, process.arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked'),
    ].filter(Boolean);
    const dir = candidates.find((p) => fs.existsSync(p));
    if (!dir) throw new Error(`No packaged Linux dir found in ${releaseDir}`);
    return {
      exePath: path.join(dir, 'jar-auris'),
      resourcesDir: path.join(dir, 'resources'),
    };
  }
  throw new Error(`Unsupported platform: ${process.platform}`);
}
