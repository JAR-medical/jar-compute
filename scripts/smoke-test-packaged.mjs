#!/usr/bin/env node
/**
 * Smoke-tests the actual packaged Electron binary (macOS .app, Windows win-unpacked,
 * Linux linux-unpacked) right after electron-builder finishes:
 *   1. Verifies all extraResources & unpacked official J.A.R. Medical assets exist.
 *   2. Verifies ESM imports from inside app.asar resolve cleanly (prevents ERR_MODULE_NOT_FOUND).
 *   3. Starts the native dictation helper from the package.
 *   4. Runs a real signed-format WASI neural-network training shard using the packaged
 *      Electron binary itself inside the native OS kernel sandbox (Seatbelt / AppContainer / Landlock).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { helperBinary } from '../app/voice/helper.mjs';
import { releasePublicKey } from '../shared/update-feed.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(rootDir, 'build', 'release');

function locatePackagedApp() {
  const argPath = process.argv[2];
  if (process.platform === 'darwin') {
    const candidates = [
      argPath,
      path.join(releaseDir, process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'J.A.R. Compute.app'),
    ].filter(Boolean);
    const appDir = candidates.find((p) => fs.existsSync(p));
    if (!appDir) throw new Error(`No packaged macOS .app found in ${releaseDir}`);
    return {
      exePath: path.join(appDir, 'Contents', 'MacOS', 'J.A.R. Compute'),
      resourcesDir: path.join(appDir, 'Contents', 'Resources'),
    };
  }
  if (process.platform === 'win32') {
    const dir = argPath || path.join(releaseDir, 'win-unpacked');
    if (!fs.existsSync(dir)) throw new Error(`No packaged Windows dir found at ${dir}`);
    return {
      exePath: path.join(dir, 'J.A.R. Compute.exe'),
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
      exePath: path.join(dir, 'jar-compute'),
      resourcesDir: path.join(dir, 'resources'),
    };
  }
  throw new Error(`Unsupported platform: ${process.platform}`);
}

const { exePath, resourcesDir } = locatePackagedApp();
console.log(`[smoke] Executable: ${exePath}`);
console.log(`[smoke] Resources:  ${resourcesDir}`);

const { build } = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
if (process.env.GITHUB_REF_TYPE === 'tag' && !fs.existsSync(path.join(resourcesDir, 'app-update.yml'))) {
  throw new Error('Missing updater configuration in release build');
}
const assets = build.files.filter((file) => file.startsWith('app/assets/'));
const extraFiles = [
  'sandbox/wasi-worker.mjs',
  'sandbox/macos/worker.sb.tmpl',
  'wasm-trainer/dist/jar-trainer.wasm',
];
const voiceHelper = path.basename(helperBinary({ rootDir }));
extraFiles.push(`voice-helper/${voiceHelper}`);
if (process.platform === 'linux') extraFiles.push(`sandbox/bin/jar-sandbox-linux-${process.arch}`);
if (process.platform === 'win32') extraFiles.push(`sandbox/bin/jar-sandbox-win-${process.arch}.exe`);
const requiredRelative = ['app.asar', ...assets.map((file) => `app.asar.unpacked/${file}`), ...extraFiles];
for (const rel of requiredRelative) {
  if (!fs.statSync(path.join(resourcesDir, rel)).isFile()) {
    throw new Error(`Missing packaged file: ${rel}`);
  }
}
console.log(`[smoke] All ${requiredRelative.length} required packaged resources verified.`);

// Run an inline ESM verification script using the ACTUAL packaged Electron executable
const probeScript = path.join(os.tmpdir(), `jar-smoke-${process.pid}.mjs`);
const probeCode = `
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

if (process.arch !== process.env.JAR_SMOKE_ARCH) {
  throw new Error('Packaged Electron architecture mismatch: ' + process.arch);
}
const resDir = process.env.JAR_SMOKE_RESOURCES;
const asarDir = path.join(resDir, 'app.asar');
function verifyTree(root, entries) {
  const expected = new Set(entries);
  function walk(dir, prefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = prefix + entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), file + '/');
      else if (!entry.isFile() || !expected.delete(file)) throw new Error('Unexpected packaged file: ' + file);
    }
  }
  walk(root, '');
  if (expected.size) throw new Error('Missing packaged files: ' + Array.from(expected).join(', '));
}
verifyTree(asarDir, ${JSON.stringify(build.files)});
if (process.env.GITHUB_REF_TYPE === 'tag' &&
    !fs.readFileSync(path.join(asarDir, 'app/updates.bundle.cjs'), 'utf8').includes(${JSON.stringify(releasePublicKey)})) {
  throw new Error('Release updater is missing its pinned public key');
}
verifyTree(path.join(resDir, 'app.asar.unpacked'), ${JSON.stringify(assets)});
verifyTree(path.join(resDir, 'sandbox'), ${JSON.stringify(extraFiles.filter((file) => file.startsWith('sandbox/')).map((file) => file.slice('sandbox/'.length)))});
verifyTree(path.join(resDir, 'wasm-trainer'), ['dist/jar-trainer.wasm']);
verifyTree(path.join(resDir, 'voice-helper'), [${JSON.stringify(voiceHelper)}]);
const imp = (rel) => import(pathToFileURL(path.join(asarDir, rel)).href);

const [runner, proto, sbAuthMod, supervisorMod, storeMod, telemetryMod, uninstallMod, autostartMod] = await Promise.all([
  imp('shared/sandbox-runner.mjs'),
  imp('shared/protocol.mjs'),
  imp('shared/supabase-auth.mjs'),
  imp('app/supervisor.mjs'),
  imp('app/store.mjs'),
  imp('app/telemetry.mjs'),
  imp('app/uninstall.mjs'),
  imp('app/autostart.mjs'),
]);

if (typeof sbAuthMod.signInWithSupabasePassword !== 'function') throw new Error('signInWithSupabasePassword missing');
if (typeof supervisorMod.ComputeSupervisor !== 'function') throw new Error('ComputeSupervisor missing');
if (typeof storeMod.ConfigStore !== 'function') throw new Error('ConfigStore missing');
if (typeof telemetryMod.collectResourceTelemetry !== 'function') throw new Error('collectResourceTelemetry missing');
if (typeof uninstallMod.performCleanUninstall !== 'function') throw new Error('performCleanUninstall missing');
if (typeof autostartMod.setAutostart !== 'function') throw new Error('setAutostart missing');

// Dictation: every module that works without a window, and the native helper from its packaged place.
const voiceModules = ${JSON.stringify(build.files.filter((file) => file.startsWith('app/voice/') && file !== 'app/voice/index.mjs'))};
await Promise.all(voiceModules.map(imp));
const { VoiceHelper, helperBinary } = await imp('app/voice/helper.mjs');
const helper = new VoiceHelper({ binary: helperBinary({ resourcesPath: resDir, packaged: true }) });
const helperStatus = await new Promise((resolve, reject) => {
  setTimeout(() => reject(new Error('Voice helper did not start')), 15000).unref();
  helper.once('status', resolve);
  helper.start();
});
helper.stop();
if (!helperStatus.running) throw new Error('Voice helper is not usable: ' + JSON.stringify(helperStatus));

const caps = runner.detectSandboxCapabilities();
if (!caps.osSandboxActive) {
  throw new Error('Expected osSandboxActive=true, got: ' + JSON.stringify(caps));
}

const wasmBytes = fs.readFileSync(path.join(resDir, 'wasm-trainer', 'dist', 'jar-trainer.wasm'));
const shape = proto.DEFAULT_MODEL_SHAPE;
const pCount = proto.parameterCount(shape);
const weights = new Float32Array(pCount);
for (let i = 0; i < pCount; i++) {
  weights[i] = (((i * 2654435761) >>> 0) % 1000) / 1000 * 0.4 - 0.2;
}
const numSamples = 48;
const features = new Float32Array(numSamples * shape.inDim);
const labels = new Uint32Array(numSamples);
for (let s = 0; s < numSamples; s++) {
  const cls = s % shape.outDim;
  labels[s] = cls;
  for (let d = 0; d < shape.inDim; d++) {
    features[s * shape.inDim + d] = d % shape.outDim === cls ? 1.5 : -0.3;
  }
}
const inputBytes = proto.encodeTrainingTask({
  ...shape,
  epochs: 12,
  learningRate: 0.2,
  l2Reg: 1e-4,
  weights,
  features,
  labels,
});

const tmpSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-smoke-sb-'));
try {
  const run = await runner.runSandboxedWasiJob({
    sandboxBaseDir: tmpSandbox,
    wasmBytes,
    inputBytes,
    nodeExecutable: process.execPath,
  });
  const decoded = proto.decodeTrainingResult(run.resultBytes);
  if (!(decoded.finalLoss < decoded.initialLoss)) {
    throw new Error('Expected loss decrease, got ' + decoded.initialLoss + ' -> ' + decoded.finalLoss);
  }
  const leftover = fs.readdirSync(tmpSandbox);
  if (leftover.length !== 0) {
    throw new Error('Expected empty sandbox dir after job, found: ' + leftover.join(', '));
  }
  console.log(JSON.stringify({
    ok: true,
    sandboxMode: run.sandboxMode,
    durationMs: run.durationMs,
    initialLoss: Number(decoded.initialLoss.toFixed(4)),
    finalLoss: Number(decoded.finalLoss.toFixed(4)),
    finalAccuracy: Number((decoded.finalAccuracy * 100).toFixed(1)),
  }));
} finally {
  fs.rmSync(tmpSandbox, { recursive: true, force: true });
}
`;

fs.writeFileSync(probeScript, probeCode, 'utf8');
try {
  const out = execFileSync(exePath, [probeScript], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      JAR_SMOKE_RESOURCES: resourcesDir,
      JAR_SMOKE_ARCH: process.arch,
    },
    encoding: 'utf8',
    timeout: 60000,
  });
  console.log('[smoke] Packaged binary sandbox run PASS:', out.trim());
} finally {
  try {
    fs.rmSync(probeScript, { force: true });
  } catch {}
}
