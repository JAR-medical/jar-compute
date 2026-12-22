import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyHostConfig } from '../app/access.mjs';
import {
  HostEngine,
  canonicalJson,
  downloadVerifiedFile,
  sha256Hex,
  verifyLeasedJob,
  buildSilentWav,
  wavDurationSec,
} from '../app/host-engine.mjs';

function signManifest(manifest, privateKey) {
  return crypto.sign(null, Buffer.from(canonicalJson(manifest), 'utf8'), privateKey).toString('base64');
}

test('verifyHostConfig enforces Ed25519 signature, nonce, HTTPS URL, and SHA-256 format', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const signDoc = (obj) => {
    const payload = JSON.stringify(obj);
    return { payload, signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64') };
  };
  const valid = {
    type: 'jar-host-config-v1',
    nonce: 'abc',
    whisperModel: {
      id: 'ggml-large-v3-turbo-q5_0',
      url: 'https://example.com/model.bin',
      sha256: 'a'.repeat(64),
    },
  };
  assert.equal(verifyHostConfig(signDoc(valid), 'abc', publicKey).whisperModel.id, 'ggml-large-v3-turbo-q5_0');
  assert.throws(() => verifyHostConfig(signDoc(valid), 'wrong', publicKey));
  assert.throws(() => verifyHostConfig(signDoc({ ...valid, whisperModel: { ...valid.whisperModel, url: 'http://insecure/m.bin' } }), 'abc', publicKey));
  assert.throws(() => verifyHostConfig(signDoc({ ...valid, whisperModel: { ...valid.whisperModel, sha256: 'not-a-hash' } }), 'abc', publicKey));
});

test('downloadVerifiedFile verifies SHA-256, caches valid file, and deletes tampered downloads', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-dl-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const bytes = Buffer.from('verified-whisper-weights-fixture');
  const expected = sha256Hex(bytes);
  let fetches = 0;
  const fetchGood = async () => {
    fetches++;
    return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
  };

  const dest = path.join(dir, 'model.bin');
  const first = await downloadVerifiedFile({ url: 'https://example.com/m.bin', destPath: dest, expectedSha256: expected, fetchImpl: fetchGood });
  assert.equal(first.cached, false);
  assert.equal(first.sha256, expected);
  assert.equal(fetches, 1);

  const second = await downloadVerifiedFile({ url: 'https://example.com/m.bin', destPath: dest, expectedSha256: expected, fetchImpl: fetchGood });
  assert.equal(second.cached, true);
  assert.equal(fetches, 1);

  const badDest = path.join(dir, 'tampered.bin');
  await assert.rejects(
    downloadVerifiedFile({
      url: 'https://example.com/tampered.bin',
      destPath: badDest,
      expectedSha256: expected,
      fetchImpl: async () => new Response(Buffer.from('corrupted-bytes'), { status: 200 }),
    }),
    /SHA-256 mismatch/
  );
  assert.equal(fs.existsSync(badDest), false);
});

test('verifyLeasedJob accepts signed compute/transcribe jobs and rejects tampering', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const script = 'echo ok';
  const manifest = {
    jobId: 'cmp-1',
    jobType: 'compute',
    mode: 'host',
    scriptSha256: sha256Hex(Buffer.from(script)),
    timeoutMs: 5000,
  };
  const signature = signManifest(manifest, privateKey);
  const ok = verifyLeasedJob({ manifest, signature, scriptBase64: Buffer.from(script).toString('base64') }, publicKey);
  assert.equal(ok.ok, true);
  assert.equal(ok.script, script);

  const tampered = verifyLeasedJob(
    { manifest, signature, scriptBase64: Buffer.from('echo evil').toString('base64') },
    publicKey
  );
  assert.equal(tampered.ok, false);
  assert.match(tampered.reason, /SHA-256/);
});

test('HostEngine downloads verified model, runs self-test, executes signed compute job, and idles cleanly', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-host-engine-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const modelBytes = Buffer.from('fake-ggml-model-binary-content');
  const modelSha = sha256Hex(modelBytes);
  const script = process.platform === 'win32' ? 'Write-Output "jar-host-ok"' : 'echo "jar-host-ok"';
  const computeManifest = {
    jobId: 'cmp-e2e-1',
    jobType: 'compute',
    mode: 'host',
    scriptSha256: sha256Hex(Buffer.from(script)),
    fullHostAccess: true,
    timeoutMs: 10000,
  };
  const computeBundle = {
    manifest: computeManifest,
    signature: signManifest(computeManifest, privateKey),
    scriptBase64: Buffer.from(script).toString('base64'),
  };

  let leased = false;
  let submitted = null;
  const done = Promise.withResolvers();

  const mockAccess = {
    status: 'approved',
    session: { token: 'host-token', expiresAt: Date.now() + 60000 },
    async hostConfig() {
      return {
        type: 'jar-host-config-v1',
        whisperModel: {
          id: 'ggml-small-q5_1',
          url: 'https://models.example.com/ggml-small-q5_1.bin',
          sha256: modelSha,
        },
        allowTranscription: true,
        allowTraining: true,
        allowRemoteCompute: true,
        pollWaitMs: 1000,
        idleBackoffMaxMs: 2000,
      };
    },
  };

  const mockFetch = async (url, opts = {}) => {
    const s = String(url);
    if (s.includes('models.example.com')) {
      return new Response(modelBytes, { status: 200, headers: { 'content-length': String(modelBytes.length) } });
    }
    if (s.includes('/v1/jobs/lease')) {
      if (!leased) {
        leased = true;
        return Response.json(computeBundle);
      }
      return new Response(null, { status: 204 });
    }
    if (s.includes('/v1/jobs/cmp-e2e-1/result')) {
      submitted = JSON.parse(opts.body);
      done.resolve(submitted);
      return Response.json({ accepted: true });
    }
    return new Response(null, { status: 404 });
  };

  const engine = new HostEngine({
    access: mockAccess,
    userDataDir: dir,
    baseUrl: 'https://coord.example.com',
    publicKeyPem: publicKey,
    fetchImpl: mockFetch,
    detectEnv: async () => ({
      hardware: { platform: process.platform, arch: process.arch, cpus: 4, totalMemMb: 8192, gpuName: null, hostname: 'test-pc' },
      ubuntu: { available: false, runtime: null },
      whisperBin: null,
      ffmpegBin: null,
      whisperAccel: 'cpu',
    }),
  });
  t.after(() => engine.stop());

  const alive = setInterval(() => {}, 1000); // the engine's own timers don't keep Node running
  t.after(() => clearInterval(alive));
  const status = await engine.activate();
  assert.equal(status.selfTest.passed, true);
  assert.equal(fs.existsSync(path.join(dir, 'host-runtime', 'models', 'ggml-small-q5_1.bin')), true);

  const res = await done.promise;
  assert.equal(res.exitCode, 0);
  assert.match(res.stdout, /jar-host-ok/);
  assert.equal(engine.stats.compute, 1);

  engine.pause();
  assert.equal(engine.phase, 'paused');
  engine.resume();
  assert.equal(engine.phase, 'idle');
  engine.stop();
  assert.equal(engine.phase, 'stopped');
});

test('a free host asks for work again right after a held poll, and slows down when turned away at once', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-host-poll-'));
  const engine = new HostEngine({
    access: { status: 'approved', session: { token: 'host-token', expiresAt: Date.now() + 60000 } },
    userDataDir: dir,
    fetchImpl: async () => { await new Promise((r) => setTimeout(r, holdMs)); return new Response(null, { status: 204 }); },
  });
  t.after(() => { engine.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  engine.hostConfig = { pollWaitMs: 100 };
  engine.running = true;
  engine._abort = new AbortController();
  const delays = [];
  engine._schedulePoll = (ms) => delays.push(ms);
  let holdMs = 100;
  await engine._pollOnce(engine.generation);
  await engine._pollOnce(engine.generation);
  holdMs = 0;
  await engine._pollOnce(engine.generation);
  await engine._pollOnce(engine.generation);
  assert.deepEqual(delays, [150, 150, 1000, 2000]);
});

test('a transcription reports its audio length and lets whisper-cli detect the language', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-host-whisper-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const whisperBin = path.join(dir, 'whisper-cli');
  fs.writeFileSync(whisperBin, '#!/bin/sh\necho "$@"\n', { mode: 0o700 });
  const engine = new HostEngine({ access: null, userDataDir: dir });
  engine.env = { whisperBin, ffmpegBin: null, hardware: { cpus: 2, gpuName: null } };
  engine.modelPath = path.join(dir, 'model.bin');
  engine.transcription = { ready: true, modelId: 'test-model', accel: 'cpu' };

  const result = await engine._runTranscriptionJob({ filename: 'clip.wav' }, buildSilentWav(1.5));
  assert.equal(result.duration, 1.5);
  assert.match(result.text, / -l auto/);
  const german = await engine._runTranscriptionJob({ filename: 'clip.wav', language: 'de' }, buildSilentWav(1));
  assert.match(german.text, / -l de/);
  assert.equal(wavDurationSec(Buffer.from('not a wav file')), 0);
});
