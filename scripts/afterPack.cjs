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
  if (context.electronPlatformName !== 'darwin') return;
  if (process.env.CSC_LINK) return; // Real Developer ID signing handles it

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  const entitlements = path.resolve(__dirname, '..', 'app', 'assets', 'entitlements.mac.plist');

  if (!fs.existsSync(appPath)) return;

  console.log(`[afterPack] Applying valid ad-hoc code signature to ${appPath}`);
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
