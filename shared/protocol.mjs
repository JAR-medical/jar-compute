/**
 * Shared binary protocol for J.A.R. Compute WASI scientific ML training jobs.
 *
 * All data exchanged across the sandbox boundary uses fixed little-endian
 * binary tensors (never Python pickle or arbitrary code):
 *
 *   /work/in/task.bin   -> header + float32 model weights + float32 feature batch + uint32 labels
 *   /work/out/result.bin -> header + float32 updated weights (or deltas) + training metrics
 *
 * Model architecture (compact acoustic/phoneme/triage-feature 2-layer MLP):
 *   input (inDim) -> Dense(W1, b1) + ReLU -> hidden (hiddenDim) -> Dense(W2, b2) + Softmax -> output (outDim)
 */

export const TASK_MAGIC = 0x4a415231; // "JAR1"
export const RESULT_MAGIC = 0x4a415252; // "JARR"

export const DEFAULT_MODEL_SHAPE = Object.freeze({
  inDim: 16,
  hiddenDim: 32,
  outDim: 4, // e.g., SK I / SK II / SK III / Normal-noise phonetic acoustic classes
});

export function parameterCount({ inDim, hiddenDim, outDim }) {
  return inDim * hiddenDim + hiddenDim + hiddenDim * outDim + outDim;
}

/**
 * Encodes a training task (hyperparameters + initial weights + mini-batch samples)
 * into a flat little-endian ArrayBuffer written to /work/in/task.bin.
 *
 * Header (36 bytes, 9 x 4-byte fields):
 *   0:  uint32 magic (TASK_MAGIC)
 *   4:  uint32 inDim
 *   8:  uint32 hiddenDim
 *   12: uint32 outDim
 *   16: uint32 numSamples
 *   20: uint32 epochs
 *   24: float32 learningRate
 *   28: float32 l2Reg
 *   32: uint32 reserved (0)
 * Followed by:
 *   - weights: Float32Array[paramCount]
 *   - features: Float32Array[numSamples * inDim]
 *   - labels: Uint32Array[numSamples]
 */
export function encodeTrainingTask({
  inDim,
  hiddenDim,
  outDim,
  epochs,
  learningRate,
  l2Reg = 1e-4,
  weights,
  features,
  labels,
}) {
  const numSamples = labels.length;
  const pCount = parameterCount({ inDim, hiddenDim, outDim });
  if (weights.length !== pCount) {
    throw new Error(`Expected ${pCount} weights, got ${weights.length}`);
  }
  if (features.length !== numSamples * inDim) {
    throw new Error(`Expected ${numSamples * inDim} features, got ${features.length}`);
  }

  const headerBytes = 36;
  const weightsBytes = pCount * 4;
  const featuresBytes = numSamples * inDim * 4;
  const labelsBytes = numSamples * 4;
  const buf = Buffer.alloc(headerBytes + weightsBytes + featuresBytes + labelsBytes);

  buf.writeUInt32LE(TASK_MAGIC, 0);
  buf.writeUInt32LE(inDim, 4);
  buf.writeUInt32LE(hiddenDim, 8);
  buf.writeUInt32LE(outDim, 12);
  buf.writeUInt32LE(numSamples, 16);
  buf.writeUInt32LE(epochs, 20);
  buf.writeFloatLE(learningRate, 24);
  buf.writeFloatLE(l2Reg, 28);
  buf.writeUInt32LE(0, 32);

  let offset = headerBytes;
  for (let i = 0; i < pCount; i++, offset += 4) {
    buf.writeFloatLE(weights[i], offset);
  }
  for (let i = 0; i < features.length; i++, offset += 4) {
    buf.writeFloatLE(features[i], offset);
  }
  for (let i = 0; i < numSamples; i++, offset += 4) {
    buf.writeUInt32LE(labels[i], offset);
  }
  return buf;
}

/**
 * Decodes /work/out/result.bin produced by the sandboxed WASI trainer.
 *
 * Header (36 bytes):
 *   0:  uint32 magic (RESULT_MAGIC)
 *   4:  uint32 paramCount
 *   8:  uint32 stepsCompleted
 *   12: uint32 numSamples
 *   16: float32 initialLoss
 *   20: float32 finalLoss
 *   24: float32 initialAccuracy
 *   28: float32 finalAccuracy
 *   32: uint32 reserved
 * Followed by:
 *   - updatedWeights: Float32Array[paramCount]
 */
export function decodeTrainingResult(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 36) {
    throw new Error(`Result buffer too short (${buf.length} bytes)`);
  }
  const magic = buf.readUInt32LE(0);
  if (magic !== RESULT_MAGIC) {
    throw new Error(`Invalid result magic: 0x${magic.toString(16)}`);
  }
  const pCount = buf.readUInt32LE(4);
  const stepsCompleted = buf.readUInt32LE(8);
  const numSamples = buf.readUInt32LE(12);
  const initialLoss = buf.readFloatLE(16);
  const finalLoss = buf.readFloatLE(20);
  const initialAccuracy = buf.readFloatLE(24);
  const finalAccuracy = buf.readFloatLE(28);

  const expectedLen = 36 + pCount * 4;
  if (buf.length !== expectedLen) {
    throw new Error(`Result size mismatch: expected ${expectedLen}, got ${buf.length}`);
  }

  const updatedWeights = new Float32Array(pCount);
  for (let i = 0; i < pCount; i++) {
    updatedWeights[i] = buf.readFloatLE(36 + i * 4);
  }

  return {
    paramCount: pCount,
    stepsCompleted,
    numSamples,
    initialLoss,
    finalLoss,
    initialAccuracy,
    finalAccuracy,
    updatedWeights,
  };
}

export const WORKER_STATES = Object.freeze({
  AWAITING_CONSENT: 'AWAITING_CONSENT',
  IDLE: 'IDLE',
  COMPUTING: 'COMPUTING',
  STOPPED: 'STOPPED',
  POSTPONED: 'POSTPONED',
  PAUSED_BATTERY: 'PAUSED_BATTERY',
  ERROR: 'ERROR',
});

export const POSTPONE_PRESETS_MS = Object.freeze({
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '2h': 2 * 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
});
