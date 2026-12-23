#!/usr/bin/env node
/**
 * Smoke-tests the actual packaged Electron binary (macOS .app, Windows win-unpacked,
 * Linux linux-unpacked) right after electron-builder finishes:
 *   1. Verifies all extraResources & unpacked official J.A.R. Medical assets exist.
 *   2. Verifies ESM imports from inside app.asar resolve cleanly (prevents ERR_MODULE_NOT_FOUND).
 *   3. Starts the native dictation helper from the package.
 *   4. Runs the self-test of JAR Compute with the packaged speech program and a small model from the internet.
 *   5. Rejects bundled Compute resources.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { helperBinary, panelModule } from '../app/voice/helper.mjs';
import { bundledWhisper } from '../app/host-engine.mjs';
import { releasePublicKey } from '../shared/update-feed.mjs';
import { packagedApp, rootDir } from './packaged-app.mjs';

const { exePath, resourcesDir } = packagedApp(process.argv[2]);
console.log(`[smoke] Executable: ${exePath}`);
console.log(`[smoke] Resources:  ${resourcesDir}`);

const { build } = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
if (process.env.GITHUB_REF_TYPE === 'tag' && !fs.existsSync(path.join(resourcesDir, 'app-update.yml'))) {
  throw new Error('Missing updater configuration in release build');
}
const assets = build.files.filter((file) => file.startsWith('app/assets/'));
const extraFiles = [];
const voiceHelper = path.basename(helperBinary({ rootDir }));
const voiceFiles = [voiceHelper, ...(process.platform === 'darwin' ? [path.basename(panelModule({ rootDir }))] : [])];
const whisperFiles = [...Object.values(bundledWhisper({ rootDir })).map((file) => path.basename(file)), 'LICENSE.txt'];
extraFiles.push(...voiceFiles.map((file) => `voice-helper/${file}`), ...whisperFiles.map((file) => `whisper/${file}`));
for (const name of ['sandbox', 'wasm-trainer', 'coordinator', 'models']) {
  if (fs.existsSync(path.join(resourcesDir, name))) throw new Error('Unexpected packaged resource ' + name);
}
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
verifyTree(path.join(resDir, 'voice-helper'), ${JSON.stringify(voiceFiles)});
verifyTree(path.join(resDir, 'whisper'), ${JSON.stringify(whisperFiles)});
const imp = (rel) => import(pathToFileURL(path.join(asarDir, rel)).href);

const { AccountAccess } = await imp('app/access.mjs');
if (typeof AccountAccess !== 'function') throw new Error('Account access missing');
await Promise.all(['shared/supabase-auth.mjs', 'app/uninstall.mjs', 'app/autostart.mjs'].map(imp));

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

// JAR Compute: activates like after an approval. The coordinator is made up and has no jobs, the model is real but small.
const { HostEngine, bundledWhisper } = await imp('app/host-engine.mjs');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-smoke-host-'));
const engine = new HostEngine({
  access: { status: 'approved', session: { token: 'smoke', expiresAt: Date.now() + 600000 }, hostConfig: async () => ({ whisperModel: {
    id: 'ggml-tiny.en-q5_1',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en-q5_1.bin',
    sha256: 'c77c5766f1cef09b6b7d47f21b546cbddd4157886b3b5d6d4f709e91e66c7c2b',
  } }) },
  userDataDir: dataDir,
  whisper: bundledWhisper({ resourcesPath: resDir, packaged: true }),
  fetchImpl: async (url, options) => (String(url).startsWith('https://huggingface.co/') ? fetch(url, options) : new Response(null, { status: 204 })),
});
let step = ''; // shown when the check fails or takes too long
engine.onChange = ({ detail }) => { if (detail !== step) console.error('[compute]', step = detail); };
const { selfTest, transcription } = await engine.activate();
engine.stop();
fs.rmSync(dataDir, { recursive: true, force: true });
if (!selfTest?.passed || !selfTest.transcriptionOk) {
  throw new Error('JAR Compute self-test failed: ' + JSON.stringify({ selfTest, transcription, log: engine.logs }));
}

console.log(JSON.stringify({ok:true, voice:true, selfTest:selfTest.note}));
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
    timeout: 300000,
  });
  console.log('[smoke] Packaged Voice client PASS:', out.trim());
} finally {
  try {
    fs.rmSync(probeScript, { force: true });
  } catch {}
}
