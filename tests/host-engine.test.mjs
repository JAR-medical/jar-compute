import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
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
  bundledWhisper,
  wavDurationSec,
} from '../app/host-engine.mjs';
import { NO_WORD_LIST } from '../shared/local-speech.mjs';

/** A silent WAV file, 16 kHz mono. */
function silentWav(durationSec) {
  const pcm = Math.round(16000 * durationSec) * 2;
  const wav = Buffer.alloc(44 + pcm);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + pcm, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(pcm, 40);
  return wav;
}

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

test('a computer without the speech program says so, runs signed scripts, and idles cleanly', async (t) => {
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
  // Without a speech program there is nothing to test and no use for the model, but other jobs run.
  assert.equal(status.selfTest.passed, false);
  assert.equal(status.transcription.status, 'Speech program missing');
  assert.equal(fs.existsSync(path.join(dir, 'host-runtime', 'models', 'ggml-small-q5_1.bin')), false);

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

test('a model server on this computer transcribes signed clips, and nothing is written to disk', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-host-local-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'host-runtime'));
  fs.writeFileSync(path.join(dir, 'host-runtime', 'local-models.json'), JSON.stringify({ models: ['jar-hypo'], keys: { 'jar-hypo': 'k'.repeat(64) } }));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const audio = Buffer.from('RIFF-a-voice');
  const manifestOf = (jobId) => ({ jobId, jobType: 'transcribe', jarModel: 'jar-hypo', words: ['Ibuprofen'], audioSha256: sha256Hex(audio), filename: 'audio.wav', contentType: 'audio/wav', timeoutMs: 5000 });
  const jobs = ['tx-1', 'tx-2', 'tx-3'], leases = [], results = [], heard = [];
  const fetchImpl = async (url, { body, headers } = {}) => {
    if (url === 'http://127.0.0.1:8080/v1/audio/transcriptions') {
      assert.equal(headers['X-JAR-Key'], 'k'.repeat(64));
      heard.push([body.get('file').size, body.get('words')]);
      const own = { 'X-JAR-Model': 'jar-hypo', 'X-JAR-Zero-Retention': 'true' };
      if (results.length === 1) return new Response('{}', { status: 413, headers: own });
      if (results.length === 2) return Response.json({ error: NO_WORD_LIST }, { status: 400, headers: own });
      const corrections = body.has('words') ? { corrections: [{ segment: 0, from: 'Ibu profen', to: 'Ibuprofen' }] } : {};
      return Response.json({ text: 'Zwerchfellruptur', segments: [{ start: 0, end: 1, text: 'Zwerchfellruptur' }], duration: 1, ...corrections }, { headers: own });
    }
    if (url.includes('/lease')) {
      const { models, wordLists, keepsNothing } = JSON.parse(body).capabilities;
      leases.push([models, wordLists, keepsNothing]);
      const jobId = jobs.shift();
      if (!jobId) return new Response(null, { status: 204 });
      const manifest = manifestOf(jobId);
      return Response.json({ manifest, signature: signManifest(manifest, privateKey), audioBase64: audio.toString('base64') });
    }
    if (url.includes('/result')) results.push(JSON.parse(body));
    return Response.json({});
  };
  const engine = new HostEngine({
    access: { status: 'approved', session: { token: 'host-token', expiresAt: Date.now() + 60000 }, hostConfig: async () => ({ pollWaitMs: 1000, idleBackoffMaxMs: 2000 }) },
    userDataDir: dir, baseUrl: 'https://coord.example.com', publicKeyPem: publicKey, fetchImpl,
    detectEnv: async () => ({ hardware: { cpus: 4, totalMemMb: 8192, gpuName: null, hostname: 'pc' }, ubuntu: { available: false, runtime: null }, whisperBin: null, ffmpegBin: null, whisperAccel: 'cpu' }),
  });
  t.after(() => engine.stop());
  await engine.activate();
  for (let i = 0; i < 300 && results.length < 3; i++) await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(leases[0], [['jar-hypo'], ['jar-hypo'], true]);
  assert.deepEqual(heard.slice(0, 3).map(([, words]) => words), [null, '["Midazolam"]', '["Ibuprofen"]']); // the first two are the check with silence
  assert.equal(heard[2][0], audio.length);
  assert.deepEqual([results[0].text, results[0].model, results[0].zeroRetention, results[0].corrections.length], ['Zwerchfellruptur', 'jar-hypo', true, 1]);
  assert.equal(results[1].status, 413);
  assert.deepEqual([results[2].noWords, results[2].status], [true, undefined]);
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.readFileSync(path.join(f.parentPath, f.name), 'utf8'));
  for (const secret of ['Zwerchfellruptur', 'RIFF-a-voice', 'Ibuprofen']) assert.equal(`${files.join()} ${JSON.stringify(engine.getStatus())}`.includes(secret), false, secret);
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
  engine.env = { ffmpegBin: null, hardware: { cpus: 2, gpuName: null } };
  engine.whisperBin = whisperBin;
  engine.modelPath = path.join(dir, 'model.bin');
  engine.transcription = { ready: true, modelId: 'test-model', accel: 'cpu' };

  const result = await engine._runTranscriptionJob({ filename: 'clip.wav' }, silentWav(1.5));
  assert.equal(result.duration, 1.5);
  assert.match(result.text, / -l auto/);
  const german = await engine._runTranscriptionJob({ filename: 'clip.wav', language: 'de' }, silentWav(1));
  assert.match(german.text, / -l de/);
  assert.equal(wavDurationSec(Buffer.from('not a wav file')), 0);
});

test('an interrupted download goes on where it stopped', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-dl-resume-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bytes = crypto.randomBytes(100_000);
  const asked = [];
  let ranges = true;
  const fetchImpl = async (_url, { headers }) => {
    asked.push(headers.Range || 'all');
    const from = ranges ? Number(/bytes=(\d+)-/.exec(headers.Range || '')?.[1] || 0) : 0;
    const rest = bytes.subarray(from);
    const stops = asked.length < 3;
    const body = new ReadableStream({
      start(c) { c.enqueue(new Uint8Array(rest.subarray(0, stops ? 30_000 : rest.length))); },
      pull(c) { if (stops) c.error(new Error('connection lost')); else c.close(); },
    });
    return new Response(body, from ? { status: 206, headers: { 'content-range': `bytes ${from}-${bytes.length - 1}/${bytes.length}` } }
      : { status: 200, headers: { 'content-length': String(bytes.length) } });
  };
  const get = (name, extra) => downloadVerifiedFile({ url: 'https://example.com/m.bin', destPath: path.join(dir, name), expectedSha256: sha256Hex(bytes), fetchImpl, retryDelayMs: 1, ...extra });

  await get('a.bin');
  assert.deepEqual(asked, ['all', 'bytes=30000-', 'bytes=60000-']);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'a.bin')), bytes);

  // A server that ignores the range sends everything again.
  asked.length = 0;
  ranges = false;
  await get('b.bin');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'b.bin')), bytes);

  // Stopping keeps the part. The next start uses it, and a file that isn't there isn't asked for again.
  fs.writeFileSync(path.join(dir, 'c.bin.part'), bytes.subarray(0, 50_000));
  await assert.rejects(get('c.bin', { signal: AbortSignal.abort() }), /aborted/);
  assert.equal(fs.statSync(path.join(dir, 'c.bin.part')).size >= 50_000, true);
  let tries = 0;
  await assert.rejects(get('d.bin', { fetchImpl: async () => { tries++; return new Response(null, { status: 404 }); } }), /HTTP 404/);
  assert.equal(tries, 1);
});

const RIGHT = 'And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.';
const posix = { skip: process.platform === 'win32' && 'uses shell scripts' };

/** An approved computer with made-up speech programs. */
function computer(t, { installed = null, bundled = null, fetchModel = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-host-selftest-'));
  const model = Buffer.from('model');
  const program = (name, script) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
    return file;
  };
  const engine = new HostEngine({
    access: {
      status: 'approved', session: { token: 'host-token', expiresAt: Date.now() + 60_000 },
      hostConfig: async () => ({ whisperModel: { id: 'test-model', url: 'https://models.example.com/m.bin', sha256: sha256Hex(model) } }),
    },
    userDataDir: dir,
    whisper: { bin: bundled ? program('whisper-cli-own', bundled) : path.join(dir, 'missing'), clip: path.join(dir, 'self-test.wav') },
    fetchImpl: async (url, opts) => {
      if (!String(url).includes('models.example.com')) return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
      return fetchModel ? fetchModel(opts, model) : new Response(model);
    },
    detectEnv: async () => ({
      hardware: { cpus: 2, totalMemMb: 8192, gpuName: null, hostname: 'test-pc' }, ubuntu: { available: false, runtime: null },
      whisperBin: installed && program('whisper-cli', installed), ffmpegBin: null, whisperAccel: 'cuda',
    }),
  });
  const alive = setInterval(() => {}, 1000);
  t.after(() => { clearInterval(alive); engine.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { engine, dir, program };
}

test('the self-test passes when the speech program understands the recording', posix, async (t) => {
  const { engine } = computer(t, { bundled: `echo "whisper_backend_init_gpu: using MTL0 backend" >&2; echo "${RIGHT}"` });
  const { selfTest, transcription, phase } = await engine.activate();
  assert.equal(selfTest.passed, true);
  assert.equal(selfTest.transcriptionOk, true);
  assert.match(selfTest.note, /^Transcription works \(\d+\.\d s for 11\.0 s of speech, metal\)$/);
  assert.deepEqual(transcription, { ready: true, modelId: 'test-model', accel: 'metal', status: 'Verified & ready' });
  assert.equal(phase, 'idle');
  assert.equal(engine._capabilitiesPayload().capabilities.transcription, true);
});

test('the self-test fails for wrong words, a crash and a program that does not start', posix, async (t) => {
  for (const [script, problem] of [['echo "Thank you."', /understood the recording wrong/], ['exit 3', /stopped with code 3/], [`echo "${RIGHT}"; kill -9 $$`, /stopped with code/]]) {
    const { engine } = computer(t, { bundled: script });
    const { selfTest, transcription, phase } = await engine.activate();
    assert.equal(selfTest.passed, false);
    assert.equal(selfTest.transcriptionOk, false);
    assert.match(selfTest.note, problem);
    assert.match(transcription.status, problem);
    assert.equal(transcription.ready, false);
    assert.equal(phase, 'idle', 'other jobs still run');
  }
});

test('the own speech program steps in when the installed one is broken, and the installed one goes first when it works', posix, async (t) => {
  const broken = computer(t, { installed: 'exit 1', bundled: `echo "${RIGHT}"` });
  assert.equal((await broken.engine.activate()).selfTest.passed, true);
  assert.equal(path.basename(broken.engine.whisperBin), 'whisper-cli-own');
  assert.equal(broken.engine.transcription.accel, 'cpu', 'what it really used, not what the computer has');

  const works = computer(t, { installed: `echo "whisper_backend_init_gpu: using CUDA0 backend" >&2; echo "${RIGHT}"`, bundled: 'exit 1' });
  assert.equal((await works.engine.activate()).selfTest.passed, true);
  assert.equal(path.basename(works.engine.whisperBin), 'whisper-cli');
  assert.equal(works.engine.transcription.accel, 'cuda');
});

test('a computer that is too slow passes, but gets no recordings', posix, async (t) => {
  const { engine } = computer(t, { bundled: `echo "${RIGHT}"` });
  engine._tryWhisper = async (bin) => ({ bin, ms: 24_000, accel: 'cpu' });
  const { selfTest, transcription } = await engine.activate();
  assert.equal(selfTest.passed, true);
  assert.equal(selfTest.transcriptionOk, false);
  assert.equal(transcription.status, 'Too slow on this computer (24.0 s for 11.0 s of speech)');
  assert.equal(engine._capabilitiesPayload().capabilities.transcription, false);
});

test('a computer without a model to test passes, also when it had one before', posix, async (t) => {
  const { engine } = computer(t, { bundled: `echo "${RIGHT}"` });
  assert.equal((await engine.activate()).transcription.ready, true);
  engine.stop();
  engine.access.hostConfig = async () => ({});
  const { selfTest, transcription } = await engine.activate();
  assert.deepEqual([selfTest.passed, selfTest.transcriptionOk, selfTest.note], [true, false, 'No speech model to test']);
  assert.deepEqual(transcription, { ready: false, modelId: null, accel: 'cpu', status: 'No model configured' });
});

test('"Run Self-Test" works again after a failure and never leaves the host stuck', posix, async (t) => {
  const { engine, program } = computer(t, { bundled: 'exit 1' });
  assert.equal((await engine.retest()).phase, 'stopped');
  assert.equal(engine.selfTest, null, 'nothing was tested');
  assert.equal((await engine.activate()).selfTest.passed, false);

  program('whisper-cli-own', `echo "${RIGHT}"`);
  const again = await engine.retest();
  assert.equal(again.selfTest.passed, true);
  assert.equal(again.transcription.ready, true);
  assert.equal(again.phase, 'idle');

  engine.phase = 'busy';
  assert.equal((await engine.retest()).phase, 'busy', 'a running job is left alone');
  engine.phase = 'idle';
  engine.pause();
  assert.equal((await engine.retest()).phase, 'paused');
  engine.resume();
  assert.equal(engine.phase, 'idle');

  // Pausing in the middle of a self-test keeps the last result.
  program('whisper-cli-own', 'sleep 30');
  const running = engine.retest();
  assert.equal(engine.phase, 'testing');
  await new Promise((r) => setTimeout(r, 100));
  engine.pause();
  await running;
  assert.equal(engine.phase, 'paused');
  engine.resume();
  assert.equal(engine.phase, 'idle');
  assert.equal(engine.transcription.ready, true);
});

test('a server that goes silent is asked again, before the answer and in the middle of it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-dl-stall-'));
  const bytes = crypto.randomBytes(100_000);
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.headers.range || 'all');
    if (asked.length === 1) return; // no answer at all
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range || '')?.[1] || 0);
    res.writeHead(from ? 206 : 200, { 'content-length': bytes.length - from, ...(from && { 'content-range': `bytes ${from}-${bytes.length - 1}/${bytes.length}` }) });
    if (asked.length === 2) res.write(bytes.subarray(0, 30_000));
    else res.end(bytes.subarray(from));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const get = (extra) => downloadVerifiedFile({
    url: 'https://example.com/m.bin', destPath: path.join(dir, 'm.bin'), expectedSha256: sha256Hex(bytes), retryDelayMs: 1, stallMs: 300,
    fetchImpl: (_url, options) => fetch(`http://127.0.0.1:${server.address().port}/`, options), ...extra,
  });
  await get();
  assert.deepEqual(asked, ['all', 'all', 'bytes=30000-']);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'm.bin')), bytes);
});

test('pausing during the download and resuming finishes the set-up, and an error can be repeated', posix, async (t) => {
  let mode = 'hang';
  const { engine } = computer(t, {
    bundled: `echo "${RIGHT}"`,
    fetchModel: (opts, model) => (mode === 'ok' ? new Response(model) : mode === 'gone' ? new Response(null, { status: 404 })
      : new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }))),
  });
  const until = async (phase) => { while (engine.phase !== phase) await new Promise((r) => setTimeout(r, 5)); };
  const first = engine.activate();
  await until('downloading');
  engine.pause();
  await first;
  assert.equal(engine.phase, 'paused');
  assert.equal(engine.running, true);
  mode = 'gone';
  engine.resume();
  await until('error');
  assert.match(engine.detail, /HTTP 404/);
  mode = 'ok';
  assert.equal((await engine.retest()).phase, 'idle');
  assert.equal(engine.transcription.ready, true);
});

test('activation removes recordings of jobs that were cut off, and options are kept', posix, async (t) => {
  const { engine, dir } = computer(t, { bundled: `echo "${RIGHT}"` });
  const left = path.join(dir, 'host-runtime', 'jobs', 'tx-old');
  fs.mkdirSync(left, { recursive: true });
  fs.writeFileSync(path.join(left, 'input.wav'), 'speech');
  engine.setOptions({ fullHostAccess: false });
  await engine.activate();
  assert.equal(fs.existsSync(left), false);
  assert.deepEqual(new HostEngine({ access: null, userDataDir: dir }).options, { fullHostAccess: false, preferUbuntu: true });
});

test('a container job cannot change which docker runs or pass it options', posix, async (t) => {
  const { engine, dir, program } = computer(t);
  const { PATH } = process.env;
  t.after(() => { process.env.PATH = PATH; });
  program('docker', 'echo "path=$PATH"; echo "args=$*"');
  process.env.PATH = `${dir}:${PATH}`;
  engine.env = { ubuntu: { available: true, runtime: 'docker' }, hardware: { gpuName: null } };
  const result = await engine._runComputeJob({ mode: 'ubuntu', env: { PATH: '/tmp/evil', NAME: 'x' } }, 'echo hi');
  assert.equal(result.runtime, 'ubuntu-docker');
  assert.ok(result.stdout.includes(`path=${dir}:`));
  assert.match(result.stdout, /-e PATH=\/tmp\/evil -e NAME=x ubuntu:24\.04 \/bin\/bash \/work\/run\.sh/);
  await assert.rejects(engine._runComputeJob({ mode: 'ubuntu', image: '--privileged' }, 'echo hi'), /Invalid container image/);
});

test('the speech program is found in the source folder and in the packaged app', () => {
  assert.deepEqual(bundledWhisper({ rootDir: '/src', platform: 'darwin', arch: 'arm64' }), {
    bin: path.join('/src', 'whisper', 'bin', 'whisper-cli-mac-arm64'), clip: path.join('/src', 'whisper', 'bin', 'self-test.wav'),
  });
  assert.equal(bundledWhisper({ resourcesPath: '/res', packaged: true, platform: 'win32', arch: 'x64' }).bin, path.join('/res', 'whisper', 'whisper-cli-win-x64.exe'));
});
