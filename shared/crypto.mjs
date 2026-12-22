import crypto from 'node:crypto';

/**
 * Deterministic canonical JSON encoding (sorted keys recursively) so Ed25519
 * signatures over job manifests verify identically across coordinator & workers.
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function sha256Hex(bufferOrString) {
  return crypto.createHash('sha256').update(bufferOrString).digest('hex');
}

export function generateEd25519KeyPair() {
  return crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

/**
 * Signs a compute job manifest using J.A.R.'s Ed25519 private key.
 * The manifest commits to jobId, campaignId, round, wasmSha256, inputSha256,
 * and resource bounds so nothing in transit can tamper with either code or data.
 */
export function signManifest(manifest, privateKeyPem) {
  const payload = Buffer.from(canonicalJson(manifest), 'utf8');
  const signature = crypto.sign(null, payload, privateKeyPem);
  return signature.toString('base64');
}

export function verifyManifest(manifest, signatureBase64, publicKeyPem) {
  if (!manifest || typeof signatureBase64 !== 'string' || !publicKeyPem) {
    return false;
  }
  try {
    const payload = Buffer.from(canonicalJson(manifest), 'utf8');
    const sig = Buffer.from(signatureBase64, 'base64');
    return crypto.verify(null, payload, publicKeyPem, sig);
  } catch {
    return false;
  }
}

export const BINARY_JOB_MIME = 'application/vnd.jar-job+bin';

/**
 * Compact binary wire format for signed transcription job leases:
 *   [4-byte uint32BE headerLen][UTF-8 JSON { manifest, signature }][raw audioBytes]
 * Eliminates the ~33% Base64 wire expansion and encode/decode CPU overhead.
 */
export function encodeBinaryJobBundle(manifest, signature, audioBytes) {
  const header = Buffer.from(JSON.stringify({ manifest, signature }), 'utf8');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(header.length, 0);
  const raw = Buffer.isBuffer(audioBytes) ? audioBytes : Buffer.from(audioBytes);
  return Buffer.concat([lenBuf, header, raw]);
}

export function decodeBinaryJobBundle(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 4) {
    throw new Error('Truncated binary job bundle');
  }
  const headerLen = buf.readUInt32BE(0);
  if (headerLen <= 0 || headerLen > 2 * 1024 * 1024 || 4 + headerLen > buf.length) {
    throw new Error('Invalid binary job bundle header length');
  }
  const header = JSON.parse(buf.subarray(4, 4 + headerLen).toString('utf8'));
  const audioBytes = buf.subarray(4 + headerLen);
  return {
    manifest: header.manifest,
    signature: header.signature,
    audioBytes,
  };
}

/**
 * Full verification of a leased job bundle before touching disk or launching
 * a sandboxed worker. Supports both WASI `training` shards and signed
 * `transcribe` audio jobs (either raw binary `audioBytes` or legacy `audioBase64`).
 */
export function verifyJobBundle(bundle, trustedPublicKeyPem) {
  if (!bundle || typeof bundle !== 'object') {
    return { ok: false, reason: 'Missing job bundle' };
  }
  const { manifest, signature, wasmBase64, inputBase64, audioBase64, audioBytes: rawAudio } = bundle;
  if (!manifest || !signature) {
    return { ok: false, reason: 'Incomplete job bundle fields' };
  }

  if (!verifyManifest(manifest, signature, trustedPublicKeyPem)) {
    return { ok: false, reason: 'Invalid Ed25519 manifest signature' };
  }

  if (manifest.jobType === 'transcribe') {
    let audioBytes;
    if (Buffer.isBuffer(rawAudio) || rawAudio instanceof Uint8Array) {
      audioBytes = Buffer.isBuffer(rawAudio) ? rawAudio : Buffer.from(rawAudio);
    } else if (audioBase64 && typeof audioBase64 === 'string') {
      audioBytes = Buffer.from(audioBase64, 'base64');
    } else {
      return { ok: false, reason: 'Missing audio payload in transcription job bundle' };
    }
    if (audioBytes.length > 32 * 1024 * 1024) {
      return { ok: false, reason: 'Audio payload exceeds 32 MiB safety cap' };
    }
    const actualAudioHash = sha256Hex(audioBytes);
    if (actualAudioHash !== manifest.audioSha256) {
      return { ok: false, reason: 'Audio SHA-256 mismatch against signed manifest' };
    }
    return { ok: true, jobType: 'transcribe', audioBytes, manifest };
  }

  if (!wasmBase64 || !inputBase64) {
    return { ok: false, reason: 'Incomplete job bundle fields' };
  }

  const wasmBytes = Buffer.from(wasmBase64, 'base64');
  const inputBytes = Buffer.from(inputBase64, 'base64');

  if (wasmBytes.length > 8 * 1024 * 1024) {
    return { ok: false, reason: 'WASM module exceeds 8 MiB safety cap' };
  }
  if (inputBytes.length > 32 * 1024 * 1024) {
    return { ok: false, reason: 'Input tensor bundle exceeds 32 MiB safety cap' };
  }

  const actualWasmHash = sha256Hex(wasmBytes);
  if (actualWasmHash !== manifest.wasmSha256) {
    return { ok: false, reason: 'WASM SHA-256 mismatch against signed manifest' };
  }

  const actualInputHash = sha256Hex(inputBytes);
  if (actualInputHash !== manifest.inputSha256) {
    return { ok: false, reason: 'Input SHA-256 mismatch against signed manifest' };
  }

  return { ok: true, jobType: 'training', wasmBytes, inputBytes, manifest };
}
