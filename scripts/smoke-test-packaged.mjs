#!/usr/bin/env node
/**
 * Smoke-tests the actual packaged Electron binary (macOS .app, Windows win-unpacked,
 * Linux linux-unpacked) right after electron-builder finishes:
 *   1. Verifies all extraResources & unpacked official J.A.R. Medical assets exist.
 *   2. Verifies ESM imports from inside app.asar resolve cleanly (prevents ERR_MODULE_NOT_FOUND).
 *   3. Runs a real signed-format WASI neural-network training shard using the packaged
 *      Electron binary itself inside the native OS kernel sandbox (Seatbelt / AppContainer / Landlock).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(rootDir, 'build', 'release');

function locatePackagedApp() {
  const argPath = process.argv[2];
  if (process.platform === 'darwin') {
    const candidates = [
      argPath,
      path.join(releaseDir, 'mac-arm64', 'J.A.R. Compute.app'),
      path.join(releaseDir, 'mac', 'J.A.R. Compute.app'),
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
      path.join(releaseDir, 'linux-unpacked'),
      path.join(releaseDir, 'linux-arm64-unpacked'),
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

const requiredRelative = [
  'app.asar',
  path.join('app.asar.unpacked', 'app', 'assets', 'icon.png'),
  path.join('app.asar.unpacked', 'app', 'assets', 'logo-horizontal.svg'),
  path.join('app.asar.unpacked', 'app', 'assets', 'tray-standby.png'),
  path.join('app.asar.unpacked', 'app', 'assets', 'tray-active.png'),
  path.join('app.asar.unpacked', 'app', 'assets', 'tray-paused.png'),
  path.join('app.asar.unpacked', 'app', 'assets', 'tray-stopped.png'),
  path.join('sandbox', 'wasi-worker.mjs'),
  path.join('wasm-trainer', 'dist', 'jar-trainer.wasm'),
];
if (process.platform === 'darwin') {
  requiredRelative.push(path.join('sandbox', 'macos', 'worker.sb.tmpl'));
} else if (process.platform === 'linux') {
  requiredRelative.push(path.join('sandbox', 'bin', `jar-sandbox-linux-${process.arch}`));
} else if (process.platform === 'win32') {
  requiredRelative.push(path.join('sandbox', 'bin', `jar-sandbox-win-${process.arch}.exe`));
}

for (const rel of requiredRelative) {
  const full = path.join(resourcesDir, rel);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing required packaged resource: ${full}`);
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

const resDir = process.env.JAR_SMOKE_RESOURCES;
const asarDir = path.join(resDir, 'app.asar');
const imp = (rel) => import(pathToFileURL(path.join(asarDir, rel)).href);

const [runner, proto, supervisorMod, storeMod, telemetryMod, uninstallMod, autostartMod] = await Promise.all([
  imp('shared/sandbox-runner.mjs'),
  imp('shared/protocol.mjs'),
  imp('app/supervisor.mjs'),
  imp('app/store.mjs'),
  imp('app/telemetry.mjs'),
  imp('app/uninstall.mjs'),
  imp('app/autostart.mjs'),
]);

if (typeof supervisorMod.ComputeSupervisor !== 'function') throw new Error('ComputeSupervisor missing');
if (typeof storeMod.ConfigStore !== 'function') throw new Error('ConfigStore missing');
if (typeof telemetryMod.collectResourceTelemetry !== 'function') throw new Error('collectResourceTelemetry missing');
if (typeof uninstallMod.performCleanUninstall !== 'function') throw new Error('performCleanUninstall missing');
if (typeof autostartMod.setAutostart !== 'function') throw new Error('setAutostart missing');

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
