import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateEd25519KeyPair,
  sha256Hex,
  signManifest,
  verifyJobBundle,
} from '../shared/crypto.mjs';
import {
  DEFAULT_MODEL_SHAPE,
  decodeTrainingResult,
  encodeTrainingTask,
  parameterCount,
} from '../shared/protocol.mjs';
import { runSandboxedWasiJob } from '../shared/sandbox-runner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const wasmPath = path.join(rootDir, 'wasm-trainer', 'dist', 'jar-trainer.wasm');

function generateSyntheticAcousticBatch(numSamples, shape, seed = 42) {
  let state = seed >>> 0;
  const rand = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
  const gauss = () => {
    const u1 = Math.max(1e-6, rand());
    const u2 = rand();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  // Class prototypes in 16-D acoustic/phonetic feature space (4 classes)
  const features = new Float32Array(numSamples * shape.inDim);
  const labels = new Uint32Array(numSamples);
  for (let s = 0; s < numSamples; s++) {
    const cls = s % shape.outDim;
    labels[s] = cls;
    for (let d = 0; d < shape.inDim; d++) {
      const clusterMean = (d % shape.outDim === cls) ? 1.8 : -0.4;
      features[s * shape.inDim + d] = clusterMean + gauss() * 0.45;
    }
  }
  return { features, labels };
}

function initWeights(shape, seed = 7) {
  let state = seed >>> 0;
  const rand = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
  const pCount = parameterCount(shape);
  const w = new Float32Array(pCount);
  for (let i = 0; i < pCount; i++) {
    w[i] = rand() * 0.2;
  }
  return w;
}

test('Ed25519 bundle signing verifies authentic jobs and rejects tampered WASM or inputs', () => {
  const { publicKey, privateKey } = generateEd25519KeyPair();
  const wasmBytes = fs.readFileSync(wasmPath);
  const inputBytes = Buffer.from('test-input-payload');

  const manifest = {
    jobId: 'job-001',
    campaignId: 'ems-phoneme-v1',
    round: 1,
    wasmSha256: sha256Hex(wasmBytes),
    inputSha256: sha256Hex(inputBytes),
    maxMemMb: 512,
    timeoutMs: 60000,
  };
  const signature = signManifest(manifest, privateKey);
  const bundle = {
    manifest,
    signature,
    wasmBase64: wasmBytes.toString('base64'),
    inputBase64: inputBytes.toString('base64'),
  };

  const valid = verifyJobBundle(bundle, publicKey);
  assert.equal(valid.ok, true);

  // Tamper 1 byte of WASM -> must reject
  const badWasm = Buffer.from(wasmBytes);
  badWasm[0] ^= 0xff;
  const tamperedWasm = verifyJobBundle({ ...bundle, wasmBase64: badWasm.toString('base64') }, publicKey);
  assert.equal(tamperedWasm.ok, false);
  assert.match(tamperedWasm.reason, /WASM SHA-256 mismatch/);

  // Tamper manifest field -> must reject signature
  const tamperedManifest = verifyJobBundle(
    { ...bundle, manifest: { ...manifest, round: 99 } },
    publicKey
  );
  assert.equal(tamperedManifest.ok, false);
  assert.match(tamperedManifest.reason, /Invalid Ed25519/);

  // Wrong public key -> must reject
  const other = generateEd25519KeyPair();
  assert.equal(verifyJobBundle(bundle, other.publicKey).ok, false);
});

test('WASI neural network trainer runs inside OS sandbox and meaningfully reduces loss', async () => {
  const wasmBytes = fs.readFileSync(wasmPath);
  const shape = DEFAULT_MODEL_SHAPE;
  const { features, labels } = generateSyntheticAcousticBatch(120, shape, 101);
  const weights = initWeights(shape, 13);

  const inputBytes = encodeTrainingTask({
    ...shape,
    epochs: 40,
    learningRate: 0.2,
    l2Reg: 1e-4,
    weights,
    features,
    labels,
  });

  const sandboxBase = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-test-sb-'));
  try {
    const run = await runSandboxedWasiJob({
      sandboxBaseDir: sandboxBase,
      wasmBytes,
      inputBytes,
    });

    const result = decodeTrainingResult(run.resultBytes);
    assert.equal(result.stepsCompleted, 40);
    assert.equal(result.numSamples, 120);
    assert.ok(result.finalLoss < result.initialLoss * 0.5, `Expected loss drop: ${result.initialLoss} -> ${result.finalLoss}`);
    assert.ok(result.finalAccuracy > 0.85, `Expected high accuracy, got ${result.finalAccuracy}`);

    // Verify ephemeral job folder was completely wiped after completion
    const leftovers = fs.readdirSync(sandboxBase);
    assert.deepEqual(leftovers, [], `Sandbox base should be clean, found: ${leftovers}`);
  } finally {
    fs.rmSync(sandboxBase, { recursive: true, force: true });
  }
});
