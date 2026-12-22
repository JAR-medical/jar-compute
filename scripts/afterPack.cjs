const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

/**
 * electron-builder afterPack hook.
 *
 * On macOS Apple Silicon (arm64), skipping signing completely (`identity: null`)
 * leaves Electron's original stale linker signature on the renamed .app bundle,
 * causing macOS Gatekeeper to reject downloaded builds as "damaged and can't be opened".
 *
 * When no Developer ID certificate (`CSC_LINK`) is configured, this hook applies
 * a clean deep ad-hoc signature (`codesign --force --deep --sign -`) with our
 * bundle identifier and entitlements so `codesign --verify --deep --strict` passes.
 */
exports.default = async function afterPack(context) {
  // electron-builder signs the main executable and app.asar.unpacked. Our
  // helper is in extraResources, so sign it before NSIS embeds the app.
  if (context.electronPlatformName === 'win32' && context.packager.forceCodeSigning) {
    const dir = path.join(context.appOutDir, 'resources', 'voice-helper');
    const files = fs.readdirSync(dir);
    if (files.length !== 1 || files[0] !== 'jar-auris-win-x64.exe') throw new Error('Invalid Windows helper');
    if (!await context.packager.signIf(path.join(dir, files[0]))) throw new Error('Windows helper signing failed');
    return;
  }
  if (context.electronPlatformName !== 'darwin') return;
  if (process.env.CSC_LINK) return; // Real Developer ID signing handles it

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  const entitlements = path.resolve(__dirname, '..', 'app', 'assets', 'entitlements.mac.plist');

  if (!fs.existsSync(appPath)) return;

  console.log(`[afterPack] Applying valid ad-hoc code signature to ${appPath}`);
  // codesign --deep skips Mach-O helpers under Contents/Resources/, so sign them explicitly first.
  const helperDir = path.join(appPath, 'Contents', 'Resources', 'voice-helper');
  if (fs.existsSync(helperDir)) {
    for (const file of fs.readdirSync(helperDir)) {
      const helperPath = path.join(helperDir, file);
      if (fs.statSync(helperPath).isFile()) {
        execFileSync('codesign', ['--force', '--sign', '-', helperPath], { stdio: 'inherit' });
      }
    }
  }
  // Sign nested helpers/frameworks first, then the top-level .app bundle with entitlements
  execFileSync(
    'codesign',
    [
      '--force',
      '--deep',
      '--sign',
      '-',
      '--entitlements',
      entitlements,
      appPath,
    ],
    { stdio: 'inherit' }
  );
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
  console.log('[afterPack] macOS code signature verified cleanly');
};
