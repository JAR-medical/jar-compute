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
  // helper and the speech program are in extraResources, so sign them before NSIS embeds the app.
  if (context.electronPlatformName === 'win32' && context.packager.forceCodeSigning) {
    for (const [folder, program] of [['voice-helper', 'jar-auris-win-x64.exe'], ['whisper', 'whisper-cli-win-x64.exe']]) {
      const dir = path.join(context.appOutDir, 'resources', folder);
      const programs = fs.readdirSync(dir).filter((file) => /\.(exe|dll)$/i.test(file));
      if (programs.length !== 1 || programs[0] !== program) throw new Error(`Invalid Windows program in ${folder}`);
      if (!await context.packager.signIf(path.join(dir, program))) throw new Error(`Signing ${program} failed`);
    }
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
  for (const folder of ['voice-helper', 'whisper']) {
    const dir = path.join(appPath, 'Contents', 'Resources', folder);
    for (const file of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (['', '.node'].includes(path.extname(file))) execFileSync('codesign', ['--force', '--sign', '-', path.join(dir, file)], { stdio: 'inherit' });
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
