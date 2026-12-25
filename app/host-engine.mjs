import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { LocalModels, readLocalModels } from '../shared/local-speech.mjs';
import { PINNED_PUBLIC_KEY_PEM } from '../shared/trusted-public-key.mjs';
import { PRODUCTION_COORDINATOR } from './access.mjs';

const execFileAsync = promisify(execFile);
const BINARY_JOB_MIME = 'application/vnd.jar-job+bin';
const OS_NAMES = { darwin: 'mac', win32: 'win', linux: 'linux' };

/** The speech program that comes with the app, and the recording it is tested with. Built by whisper/build.mjs. */
export function bundledWhisper({ rootDir, resourcesPath = '', packaged = false, platform = process.platform, arch = process.arch }) {
  const dir = packaged ? path.join(resourcesPath, 'whisper') : path.join(rootDir, 'whisper', 'bin');
  return {
    bin: path.join(dir, `whisper-cli-${OS_NAMES[platform]}-${arch}${platform === 'win32' ? '.exe' : ''}`),
    clip: path.join(dir, 'self-test.wav'),
  };
}

/** The clip has to be done sooner than it takes to listen to it. Slower computers would keep people waiting. */
const SELF_TEST_CLIP_MS = 11_000;
const SELF_TEST_TIMEOUT_MS = 120_000;
const heardClip = (text) => text.toLowerCase().replace(/[^a-z]+/g, ' ').includes('ask not what your country can do for you');
const HEARTBEAT_MS = 5000; // the coordinator gives a clip for a local model to somebody else after 16 s without one
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function verifySignedManifest(manifest, signatureBase64, publicKeyPem = PINNED_PUBLIC_KEY_PEM) {
  if (!manifest || typeof signatureBase64 !== 'string' || !publicKeyPem) return false;
  try {
    return crypto.verify(
      null,
      Buffer.from(canonicalJson(manifest), 'utf8'),
      publicKeyPem,
      Buffer.from(signatureBase64, 'base64')
    );
  } catch {
    return false;
  }
}

export function decodeBinaryLease(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 4) throw new Error('Truncated binary lease');
  const headerLen = buf.readUInt32BE(0);
  if (headerLen <= 0 || headerLen > 2 * 1024 * 1024 || 4 + headerLen > buf.length) {
    throw new Error('Invalid binary lease header');
  }
  const header = JSON.parse(buf.subarray(4, 4 + headerLen).toString('utf8'));
  return { manifest: header.manifest, signature: header.signature, audioBytes: buf.subarray(4 + headerLen) };
}

export function verifyLeasedJob(bundle, publicKeyPem = PINNED_PUBLIC_KEY_PEM) {
  if (!bundle || typeof bundle !== 'object') return { ok: false, reason: 'Missing job bundle' };
  const { manifest, signature } = bundle;
  if (!manifest || !signature || !verifySignedManifest(manifest, signature, publicKeyPem)) {
    return { ok: false, reason: 'Invalid Ed25519 manifest signature' };
  }
  if (manifest.jobType === 'transcribe') {
    const audioBytes = Buffer.isBuffer(bundle.audioBytes)
      ? bundle.audioBytes
      : typeof bundle.audioBase64 === 'string'
        ? Buffer.from(bundle.audioBase64, 'base64')
        : null;
    if (!audioBytes || audioBytes.length > 32 * 1024 * 1024) {
      return { ok: false, reason: 'Invalid audio payload' };
    }
    if (sha256Hex(audioBytes) !== manifest.audioSha256) {
      return { ok: false, reason: 'Audio SHA-256 mismatch' };
    }
    return { ok: true, jobType: 'transcribe', manifest, audioBytes };
  }
  if (manifest.jobType === 'compute' || manifest.jobType === 'ubuntu-exec') {
    if (typeof bundle.scriptBase64 !== 'string') return { ok: false, reason: 'Missing script payload' };
    const scriptBytes = Buffer.from(bundle.scriptBase64, 'base64');
    if (scriptBytes.length === 0 || scriptBytes.length > 256 * 1024) {
      return { ok: false, reason: 'Invalid script size' };
    }
    if (sha256Hex(scriptBytes) !== manifest.scriptSha256) {
      return { ok: false, reason: 'Script SHA-256 mismatch' };
    }
    return { ok: true, jobType: manifest.jobType, manifest, script: scriptBytes.toString('utf8') };
  }
  if (manifest.jobType === 'training') {
    if (typeof bundle.wasmBase64 !== 'string' || typeof bundle.inputBase64 !== 'string') {
      return { ok: false, reason: 'Incomplete training bundle' };
    }
    const wasmBytes = Buffer.from(bundle.wasmBase64, 'base64');
    const inputBytes = Buffer.from(bundle.inputBase64, 'base64');
    if (wasmBytes.length > 8 * 1024 * 1024 || inputBytes.length > 32 * 1024 * 1024) {
      return { ok: false, reason: 'Training payload exceeds cap' };
    }
    if (sha256Hex(wasmBytes) !== manifest.wasmSha256 || sha256Hex(inputBytes) !== manifest.inputSha256) {
      return { ok: false, reason: 'Training payload SHA-256 mismatch' };
    }
    return { ok: true, jobType: 'training', manifest, wasmBytes, inputBytes };
  }
  return { ok: false, reason: `Unsupported jobType: ${manifest.jobType}` };
}

/** Length of a PCM WAV file in seconds, 0 for anything else. */
export function wavDurationSec(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return 0;
  let byteRate = 0;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ' && at + 20 <= buf.length) byteRate = buf.readUInt32LE(at + 16);
    if (id === 'data') return byteRate ? Number((Math.min(size, buf.length - at - 8) / byteRate).toFixed(3)) : 0;
    at += 8 + size + (size % 2);
  }
  return 0;
}

export async function hashFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

const DOWNLOAD_ATTEMPTS = 5;
const DOWNLOAD_STALL_MS = 30_000; // without this, a silent server would hold the download for five minutes

export async function downloadVerifiedFile({ url, destPath, expectedSha256, fetchImpl = globalThis.fetch, signal, onProgress, retryDelayMs = 3000, stallMs = DOWNLOAD_STALL_MS }) {
  if (!url || !url.startsWith('https://')) {
    throw new Error('Only HTTPS URLs are permitted for verified downloads');
  }
  const cleanExpected = String(expectedSha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanExpected)) {
    throw new Error('Expected SHA-256 digest is required for verified downloads');
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true, mode: 0o700 });

  if (fs.existsSync(destPath)) {
    try {
      const existingHash = await hashFileSha256(destPath);
      if (existingHash === cleanExpected) {
        onProgress?.(100);
        return { path: destPath, cached: true, sha256: existingHash };
      }
      fs.rmSync(destPath, { force: true });
    } catch {
      try { fs.rmSync(destPath, { force: true }); } catch {}
    }
  }

  // An unfinished download stays on disk, so the next attempt goes on where it stopped.
  const partPath = `${destPath}.part`;
  for (let attempt = 1; ; attempt++) {
    try {
      await downloadRest({ url, partPath, fetchImpl, signal, onProgress, stallMs });
      break;
    } catch (err) {
      if (signal?.aborted) throw new Error('Download aborted');
      if (err.final || attempt === DOWNLOAD_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      if (signal?.aborted) throw new Error('Download aborted');
    }
  }
  const actualHash = await hashFileSha256(partPath);
  if (actualHash !== cleanExpected) {
    fs.rmSync(partPath, { force: true });
    throw new Error(`SHA-256 mismatch (expected ${cleanExpected.slice(0, 12)}…, got ${actualHash.slice(0, 12)}…)`);
  }
  fs.renameSync(partPath, destPath);
  onProgress?.(100);
  return { path: destPath, cached: false, sha256: actualHash };
}

async function downloadRest({ url, partPath, fetchImpl, signal, onProgress, stallMs }) {
  const stall = new AbortController();
  const timer = setTimeout(() => stall.abort(new Error('The server stopped sending')), stallMs);
  try {
    await receive({ url, partPath, fetchImpl, onProgress, signal: signal ? AbortSignal.any([signal, stall.signal]) : stall.signal, alive: () => timer.refresh() });
  } finally {
    clearTimeout(timer);
  }
}

async function receive({ url, partPath, fetchImpl, signal, onProgress, alive }) {
  let done = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
  const res = await fetchImpl(url, {
    method: 'GET', redirect: 'follow', credentials: 'omit', signal, headers: done ? { Range: `bytes=${done}-` } : {},
  });
  if (signal?.aborted) throw new Error('Download aborted'); // keeps the part
  const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get('content-range') || '');
  if (done && (res.status !== 206 || Number(range?.[1]) !== done)) {
    if (res.status !== 200) fs.rmSync(partPath, { force: true }); // 416: the part doesn't fit the file, so start again
    done = 0;
  }
  if (!res.ok || !res.body || (res.status === 206 && !done)) {
    throw Object.assign(new Error(`Download failed (HTTP ${res.status})`), { final: [401, 403, 404, 410].includes(res.status) });
  }
  const totalBytes = done ? Number(range[2]) : Number(res.headers.get('content-length')) || 0;
  const out = await fs.promises.open(partPath, done ? 'a' : 'w', 0o600);
  try {
    for await (const chunk of res.body) {
      alive();
      if (signal?.aborted) throw new Error('Download aborted');
      await out.writeFile(chunk);
      done += chunk.length;
      if (totalBytes > 0) onProgress?.(Math.min(99, Math.round((done / totalBytes) * 100)));
    }
  } finally {
    await out.close();
  }
  if (totalBytes && done < totalBytes) throw new Error('The connection broke off');
}

function findBinary(names, extraDirs = []) {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const defaults = process.platform === 'win32'
    ? []
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const dirs = [...extraDirs, ...pathDirs, ...defaults];
  for (const dir of dirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch {}
    }
  }
  return null;
}

async function probeCommand(cmd, args, timeout = 3000) {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout, windowsHide: true });
    return String(stdout || '').trim();
  } catch {
    return null;
  }
}

export async function detectHostEnvironment(runtimeDir) {
  const cpus = Math.max(1, os.cpus()?.length || 1);
  const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
  let gpuName = null;
  let whisperAccel = 'cpu';

  if (process.platform === 'darwin' && process.arch === 'arm64') {
    gpuName = 'Apple Silicon Metal';
    whisperAccel = 'metal';
  } else {
    const nv = await probeCommand('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], 2500);
    if (nv) {
      gpuName = nv.split('\n')[0].trim().slice(0, 96);
      whisperAccel = 'cuda';
    }
  }

  let ubuntu = { available: false, runtime: null };
  if (process.platform === 'linux') {
    const dockerOk = (await probeCommand('docker', ['info', '--format', '{{.ServerVersion}}'], 2500)) !== null;
    ubuntu = { available: true, runtime: dockerOk ? 'docker' : 'native-linux' };
  } else if (process.platform === 'darwin') {
    if ((await probeCommand('docker', ['info', '--format', '{{.ServerVersion}}'], 2500)) !== null) {
      ubuntu = { available: true, runtime: 'docker' };
    } else if (findBinary(['limactl'])) {
      ubuntu = { available: true, runtime: 'lima' };
    }
  } else if (process.platform === 'win32') {
    if ((await probeCommand('docker', ['info', '--format', '{{.ServerVersion}}'], 2500)) !== null) {
      ubuntu = { available: true, runtime: 'docker' };
    } else if ((await probeCommand('wsl.exe', ['-l', '-q'], 2500)) !== null) {
      ubuntu = { available: true, runtime: 'wsl' };
    }
  }

  const binDir = runtimeDir ? path.join(runtimeDir, 'bin') : '';
  const whisperCandidates = process.platform === 'win32'
    ? ['whisper-cli.exe']
    : ['whisper-cli', 'whisper-cpp'];
  const envBin = process.env.JAR_WHISPER_BIN && fs.existsSync(process.env.JAR_WHISPER_BIN)
    ? process.env.JAR_WHISPER_BIN
    : null;
  const whisperBin = envBin || findBinary(whisperCandidates, binDir ? [binDir] : []);
  const ffmpegBin = findBinary(process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg'], binDir ? [binDir] : []);

  return {
    hardware: {
      platform: process.platform,
      arch: process.arch,
      cpus,
      totalMemMb,
      gpuName,
      hostname: os.hostname().slice(0, 48),
    },
    ubuntu,
    whisperBin,
    ffmpegBin,
    whisperAccel,
  };
}

function spawnManaged(cmd, args, { cwd, env, timeoutMs, signal, lowPriority = false }) {
  return new Promise((resolve, reject) => {
    let actualCmd = cmd;
    let actualArgs = args;
    if (lowPriority && process.platform !== 'win32' && fs.existsSync('/usr/bin/nice')) {
      actualCmd = '/usr/bin/nice';
      actualArgs = ['-n', '10', cmd, ...args];
    }
    const child = spawn(actualCmd, actualArgs, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    let stdout = '';
    let stderr = '';
    let killed = false;
    let timedOut = false;
    const cap = 512 * 1024;
    child.stdout?.on('data', (d) => { if (stdout.length < cap) stdout += d.toString('utf8'); });
    child.stderr?.on('data', (d) => { if (stderr.length < cap) stderr += d.toString('utf8'); });

    const killTree = () => {
      killed = true;
      if (!child.pid) return;
      try {
        if (process.platform === 'win32') child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch {
        try { child.kill('SIGKILL'); } catch {}
      }
    };

    const onAbort = () => killTree();
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      stderr += '\nJob timed out';
      killTree();
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode: code ?? (killed ? 137 : 1), stdout, stderr, killed, timedOut });
    });
  });
}

/** What whisper-cli really used, from its messages. */
function acceleration(messages) {
  const device = /whisper_backend_init_gpu: using (\S+) backend/.exec(messages)?.[1] || '';
  return /^(MTL|Metal)/i.test(device) ? 'metal' : device.replace(/\d+$/, '').toLowerCase() || 'cpu';
}

async function runTrainingWasm(wasmBytes, inputBytes) {
  let offset = 0;
  let output = null;
  let memory = null;
  const view = () => new DataView(memory.buffer);
  const bytes = (p, n) => new Uint8Array(memory.buffer, p, n);
  const read = (p) => view().getUint32(p, true);
  const write = (p, v) => view().setUint32(p, v, true);
  const wasi = {
    fd_prestat_get: (fd) => (fd === 3 ? 0 : 8),
    fd_prestat_dir_name: (fd, ptr, len) => {
      if (fd !== 3) return 8;
      const name = Buffer.from('/work');
      bytes(ptr, Math.min(len, name.length)).set(name.subarray(0, len));
      return 0;
    },
    fd_close: () => 0,
    path_open(fd, _df, p, n, _of, _rb, _ri, _ff, out) {
      const name = new TextDecoder().decode(bytes(p, n));
      if (fd !== 3 || !['in/task.bin', 'out/result.bin'].includes(name)) return 8;
      write(out, name === 'in/task.bin' ? 4 : 5);
      return 0;
    },
    fd_read(fd, iov, count, out) {
      if (fd !== 4 || count !== 1) return 8;
      const n = Math.min(inputBytes.byteLength - offset, read(iov + 4));
      bytes(read(iov), n).set(inputBytes.subarray(offset, offset + n));
      offset += n;
      write(out, n);
      return 0;
    },
    fd_write(fd, iov, count, out) {
      if (fd !== 5 || count !== 1) return 8;
      const n = read(iov + 4);
      const chunk = Buffer.from(bytes(read(iov), n));
      output = output ? Buffer.concat([output, chunk]) : chunk;
      write(out, n);
      return 0;
    },
    proc_exit(code) { if (code) throw new Error(`WASI exited with code ${code}`); },
  };
  const { instance } = await WebAssembly.instantiate(wasmBytes, { wasi_snapshot_preview1: wasi });
  memory = instance.exports.memory;
  instance.exports._start();
  if (!output) throw new Error('WASI training module produced no output');
  return output;
}

/**
 * Approved JAR Compute Host Engine.
 *
 * Activates ONLY after Nextcloud admin approval + explicit user activation:
 *  1. Fetches Ed25519-signed host configuration from the coordinator.
 *  2. Cryptographically downloads & verifies the transcription stack (SHA-256).
 *  3. Runs a self-test: the speech program has to understand a recording, and fast enough.
 *  4. Enters ultra-low-resource long-poll standby (0 resident models, 0 idle VMs)
 *     and executes signed transcription, training, and remote Ubuntu/host jobs
 *     delegated via jar-medical.tech.
 */
export class HostEngine {
  constructor({
    access,
    userDataDir,
    appVersion = '0.0.0',
    baseUrl = PRODUCTION_COORDINATOR,
    publicKeyPem = PINNED_PUBLIC_KEY_PEM,
    fetchImpl = globalThis.fetch,
    detectEnv = detectHostEnvironment,
    whisper = null, // { bin, clip } from bundledWhisper
    onChange = () => {},
  }) {
    this.access = access;
    this.runtimeDir = path.join(userDataDir, 'host-runtime');
    this.modelsDir = path.join(this.runtimeDir, 'models');
    this.jobsDir = path.join(this.runtimeDir, 'jobs');
    this.optionsFile = path.join(this.runtimeDir, 'options.json');
    this.localModelsFile = path.join(this.runtimeDir, 'local-models.json'); // settings.json of the model servers on this computer
    this.appVersion = appVersion;
    this.baseUrl = String(baseUrl || PRODUCTION_COORDINATOR).replace(/\/+$/, '');
    this.publicKeyPem = publicKeyPem;
    this.fetch = fetchImpl;
    this.detectEnv = detectEnv;
    this.whisper = whisper;
    this.onChange = onChange;

    this.phase = 'stopped'; // stopped | provisioning | downloading | testing | idle | busy | paused | error
    this.detail = 'Not started';
    this.downloadProgress = null;
    this.running = false;
    this.paused = false;
    this.ready = false; // set up completely, so it can take jobs
    this.generation = 0;
    this.options = { fullHostAccess: true, preferUbuntu: true, ...this._savedOptions() };
    this.env = null;
    this.hostConfig = null;
    this.modelPath = null;
    this.whisperBin = null; // the speech program that passed the self-test
    this.transcription = { ready: false, modelId: null, accel: 'cpu', status: 'Not provisioned' };
    this.selfTest = null;
    this.localModels = null;
    this.stats = { transcriptions: 0, compute: 0, training: 0 };
    this.logs = [];
    this._abort = null;
    this._pollTimer = null;
    this._idleBackoff = 0;
  }

  _log(msg) {
    this.logs.unshift({ ts: new Date().toISOString(), msg: String(msg) });
    if (this.logs.length > 50) this.logs.length = 50;
    this._emit();
  }

  _emit() {
    this.onChange(this.getStatus());
  }

  getStatus() {
    return {
      phase: this.phase,
      detail: this.detail,
      running: this.running,
      paused: this.paused,
      downloadProgress: this.downloadProgress,
      hardware: this.env?.hardware || null,
      ubuntu: this.env?.ubuntu || { available: false, runtime: null },
      transcription: { ...this.transcription },
      selfTest: this.selfTest ? { ...this.selfTest } : null,
      stats: { ...this.stats },
      options: { ...this.options },
      logs: this.logs.slice(0, 25),
    };
  }

  _savedOptions() {
    try {
      const { fullHostAccess, preferUbuntu } = JSON.parse(fs.readFileSync(this.optionsFile, 'utf8'));
      return { ...(typeof fullHostAccess === 'boolean' && { fullHostAccess }), ...(typeof preferUbuntu === 'boolean' && { preferUbuntu }) };
    } catch { return {}; }
  }

  setOptions(patch = {}) {
    if (typeof patch.fullHostAccess === 'boolean') this.options.fullHostAccess = patch.fullHostAccess;
    if (typeof patch.preferUbuntu === 'boolean') this.options.preferUbuntu = patch.preferUbuntu;
    try {
      fs.mkdirSync(this.runtimeDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.optionsFile, JSON.stringify(this.options), { mode: 0o600 });
    } catch (err) {
      this._log(`Could not save the host options: ${err.message}`);
    }
    this._log(`Updated host options: fullHostAccess=${this.options.fullHostAccess}, preferUbuntu=${this.options.preferUbuntu}`);
    return this.getStatus();
  }

  async activate() {
    if (this.running && this.phase !== 'error') {
      if (this.paused) this.resume();
      return this.getStatus();
    }
    if (!this.access?.session || this.access.status !== 'approved') {
      throw new Error('Admin approval required');
    }

    this._log('Activating JAR Compute Host…');
    return this._setUp();
  }

  async _setUp() {
    const gen = ++this.generation;
    this.running = true;
    this.paused = false;
    this.ready = false;
    this._idleBackoff = 0;
    this.phase = 'provisioning';
    this.detail = 'Verifying signed host configuration…';
    this._abort = new AbortController();
    this._emit();

    try {
      fs.mkdirSync(this.modelsDir, { recursive: true, mode: 0o700 });
      for (const name of fs.readdirSync(this.modelsDir)) { // unfinished downloads of versions before 1.9.1
        if (name.endsWith('.tmp')) fs.rmSync(path.join(this.modelsDir, name), { force: true });
      }
      fs.rmSync(this.jobsDir, { recursive: true, force: true }); // jobs that were running when the app was killed
      fs.mkdirSync(this.jobsDir, { recursive: true, mode: 0o700 });

      this.hostConfig = await this.access.hostConfig();
      if (gen !== this.generation) return this.getStatus();

      this.env = await this.detectEnv(this.runtimeDir);
      if (gen !== this.generation) return this.getStatus();
      this._log(`Detected ${this.env.hardware.cpus} cores, ${Math.round(this.env.hardware.totalMemMb / 1024)} GB RAM` +
        (this.env.hardware.gpuName ? `, GPU: ${this.env.hardware.gpuName}` : '') +
        (this.env.ubuntu.available ? `, Ubuntu: ${this.env.ubuntu.runtime}` : ''));

      await this._provisionTranscription(gen);
      if (gen !== this.generation) return this.getStatus();

      await this.runSelfTest(gen);
      if (gen !== this.generation) return this.getStatus();

      this.localModels = this._findLocalModels();
      await this.localModels?.refresh(this._abort.signal);
      if (gen !== this.generation) return this.getStatus();

      this.ready = true;
      this._log('Host ready. Entering ultra-low-resource standby.');
      this._standBy(gen);
      return this.getStatus();
    } catch (err) {
      if (gen !== this.generation) return this.getStatus();
      this.phase = 'error';
      this.detail = err?.message || 'Host activation failed';
      this.running = false;
      this.downloadProgress = null;
      this._log(`Activation error: ${this.detail}`);
      return this.getStatus();
    }
  }

  /** Model servers on this computer that the owner set up. Null without them, which is the normal case. */
  _findLocalModels() {
    if (!fs.existsSync(this.localModelsFile)) return null;
    try {
      const servers = readLocalModels({ env: {}, settingsFile: this.localModelsFile });
      return servers.length ? new LocalModels({
        servers, fetchImpl: this.fetch, onChange: (id, ready, problem, words) => this._log(ready ? `${id} on this computer is ready${words ? '' : ', but without its word list'}.` : `${id} on this computer gets no recordings: ${problem}.`),
      }) : null;
    } catch (err) {
      this._log(`Local models: ${err.message}`);
      return null;
    }
  }

  _standBy(gen) {
    this.phase = 'idle';
    this.detail = 'Ready · Low-power standby waiting for signed jobs.';
    this._emit();
    this._schedulePoll(100, gen);
  }

  /** Speech programs to try: one the user has installed can use a graphics card that ours can't. */
  _whisperPrograms() {
    return [this.env?.whisperBin, this.whisper?.bin].filter((bin, i, all) => bin && all.indexOf(bin) === i && fs.existsSync(bin));
  }

  async _provisionTranscription(gen) {
    const model = this.hostConfig?.whisperModel;
    this.modelPath = null;
    if (!model) {
      this.transcription = { ready: false, modelId: null, accel: 'cpu', status: 'No model configured' };
      return;
    }
    if (!this._whisperPrograms().length) { // the model would be of no use
      this.transcription = { ready: false, modelId: null, accel: 'cpu', status: 'Speech program missing' };
      this._log('The speech program is missing, so this computer can’t transcribe. Install JAR Auris again.');
      return;
    }

    this.phase = 'downloading';
    this.downloadProgress = 0;
    this.detail = `Downloading & verifying ${model.id} (SHA-256)…`;
    this.transcription = { ready: false, modelId: model.id, accel: this.env.whisperAccel, status: 'Downloading…' };
    this._log(`Downloading verified Whisper model ${model.id}…`);

    const destPath = path.join(this.modelsDir, `${model.id}.bin`);
    const dl = await downloadVerifiedFile({
      url: model.url,
      destPath,
      expectedSha256: model.sha256,
      fetchImpl: this.fetch,
      signal: this._abort?.signal,
      onProgress: (pct) => {
        if (gen !== this.generation) return;
        this.downloadProgress = pct;
        this.detail = `Downloading & verifying ${model.id} (${pct}%)…`;
        this._emit();
      },
    });
    if (gen !== this.generation) return;

    this.modelPath = dl.path;
    this.downloadProgress = null;
    this._log(`Verified ${model.id} (SHA-256 ${dl.sha256.slice(0, 12)}…, ${dl.cached ? 'cached' : 'fresh download'}).`);

    this.transcription.status = 'Verified, not tested yet';
  }

  /** Lets the speech programs transcribe a recording. The first one that understands it fast enough does the jobs. */
  async runSelfTest(gen = this.generation) {
    this.phase = 'testing';
    this.detail = 'Running the self-test…';
    this._log('Starting the self-test…');
    const t0 = Date.now();
    const programs = this.modelPath ? this._whisperPrograms() : [];
    let works = null;
    let slow = null;
    let problem = this.hostConfig?.whisperModel && !programs.length ? 'Speech program missing' : null;

    for (const bin of programs) {
      const result = await this._tryWhisper(bin);
      if (gen !== this.generation) return this.selfTest;
      if (result.problem) {
        problem = result.problem;
        this._log(`Self-test of ${path.basename(bin)}: ${problem}.`);
      } else if (result.ms > SELF_TEST_CLIP_MS) {
        if (!slow || result.ms < slow.ms) slow = result;
      } else {
        works = result;
        break;
      }
    }

    const tested = works || slow;
    const speed = tested && `${seconds(tested.ms)} for ${seconds(SELF_TEST_CLIP_MS)} of speech`;
    this.whisperBin = works?.bin || null;
    this.transcription.ready = Boolean(works);
    if (tested) this.transcription.accel = tested.accel;
    if (this.modelPath || problem) {
      this.transcription.status = works ? 'Verified & ready' : slow ? `Too slow on this computer (${speed})` : problem;
    }
    // A slow computer is not a broken one: it only gets no recordings.
    const note = works ? `Transcription works (${speed}, ${works.accel})`
      : slow ? `This computer is too slow for transcription (${speed})` : problem || 'No speech model to test';
    this.selfTest = {
      passed: Boolean(tested) || !problem,
      transcriptionOk: Boolean(works),
      durationMs: Date.now() - t0,
      note,
      testedAt: new Date().toISOString(),
    };
    this._log(`Self-test finished: ${note}.`);
    return this.selfTest;
  }

  async _tryWhisper(bin) {
    const testDir = path.join(this.jobsDir, `selftest-${crypto.randomUUID()}`);
    let best = null;
    try {
      fs.mkdirSync(testDir, { recursive: true, mode: 0o700 });
      // The first run can take much longer, because the system prepares the graphics chip. Then the second one counts.
      for (let run = 0; run < 2 && (!best || best.ms > SELF_TEST_CLIP_MS / 4); run++) {
        const t0 = Date.now();
        const res = await spawnManaged(
          bin,
          ['-m', this.modelPath, '-f', this.whisper?.clip || '', '-nt', '-t', String(Math.max(1, this.env.hardware.cpus)), '-l', 'en'],
          { cwd: testDir, env: process.env, timeoutMs: SELF_TEST_TIMEOUT_MS, signal: this._abort?.signal }
        );
        const ms = Date.now() - t0;
        if (res.timedOut) return best || { bin, ms, accel: acceleration(res.stderr) }; // far too slow
        if (res.exitCode !== 0) return { bin, problem: `The speech program stopped with code ${res.exitCode}` };
        if (!heardClip(res.stdout)) return { bin, problem: 'The speech program understood the recording wrong' };
        if (!best || ms < best.ms) best = { bin, ms, accel: acceleration(res.stderr) };
      }
      return best;
    } catch (err) {
      return { bin, problem: `The speech program doesn’t start (${err?.code || err?.message})` };
    } finally {
      try { fs.rmSync(testDir, { recursive: true, force: true }); } catch {}
    }
  }

  /** "Run Self-Test" in the dashboard. Takes no jobs meanwhile. After an error it sets everything up again. */
  async retest() {
    if (this.phase === 'error') return this.activate();
    if (this.phase !== 'idle') {
      this._log(this.phase === 'busy' ? 'The self-test can run when the current job is done.'
        : this.phase === 'paused' ? 'Resume hosting to run the self-test.'
          : this.phase === 'stopped' ? 'Activate JAR Compute to run the self-test.' : 'The self-test is already on its way.');
      return this.getStatus();
    }
    const gen = ++this.generation;
    clearTimeout(this._pollTimer);
    this._abort?.abort();
    this._abort = new AbortController();
    await this.runSelfTest(gen);
    if (gen === this.generation) this._standBy(gen);
    return this.getStatus();
  }

  pause() {
    if (!this.running || this.paused) return this.getStatus();
    this.paused = true;
    if (['provisioning', 'downloading', 'testing'].includes(this.phase)) this.generation++; // Resume does this step again
    this.downloadProgress = null;
    clearTimeout(this._pollTimer);
    this._pollTimer = null;
    this._abort?.abort();
    this._abort = new AbortController();
    this.phase = 'paused';
    this.detail = 'Paused by user (0% compute usage).';
    this._log('Hosting paused.');
    return this.getStatus();
  }

  resume() {
    if (!this.running || !this.paused) return this.getStatus();
    this.paused = false;
    this._idleBackoff = 0;
    this._log('Hosting resumed.');
    if (this.ready) this._standBy(this.generation);
    else void this._setUp();
    return this.getStatus();
  }

  togglePause() {
    return this.paused ? this.resume() : this.pause();
  }

  stop() {
    this.generation++;
    this.running = false;
    this.paused = false;
    this.ready = false;
    clearTimeout(this._pollTimer);
    this._pollTimer = null;
    try { this._abort?.abort(); } catch {}
    this._abort = null;
    this.phase = 'stopped';
    this.detail = 'Stopped (0% compute usage).';
    this.downloadProgress = null;
    this._emit();
    return this.getStatus();
  }

  _capabilitiesPayload() {
    return {
      capabilities: {
        training: this.hostConfig?.allowTraining !== false,
        transcription: Boolean(this.transcription.ready),
        whisperModel: this.transcription.ready ? this.transcription.modelId : '',
        whisperAccel: this.transcription.accel || 'cpu',
        models: this.localModels?.ready() || [],
        wordLists: this.localModels?.readyForWords() || [], // those of them that use a word list
        keepsNothing: true, // every answer for one of them names the model and confirms that nothing was kept
        remoteCompute: true,
        ubuntuVm: Boolean(this.env?.ubuntu?.available),
        ubuntuRuntime: this.env?.ubuntu?.runtime || null,
        fullHostAccess: Boolean(this.options.fullHostAccess),
        selfTest: this.selfTest,
        binaryLease: true,
      },
      cpus: this.env?.hardware?.cpus || os.cpus().length,
      totalMemMb: this.env?.hardware?.totalMemMb || Math.round(os.totalmem() / 1048576),
      gpuName: this.env?.hardware?.gpuName || null,
      deviceLabel: this.env?.hardware?.hostname || null,
      appVersion: this.appVersion,
    };
  }

  _schedulePoll(delayMs, gen) {
    clearTimeout(this._pollTimer);
    this._pollTimer = setTimeout(() => void this._pollOnce(gen), delayMs);
    this._pollTimer.unref?.();
  }

  async _pollOnce(gen) {
    if (gen !== this.generation || !this.running || this.paused) return;
    const session = this.access?.session;
    if (!session || this.access.status !== 'approved' || session.expiresAt <= Date.now()) {
      this.stop();
      return;
    }

    const waitMs = Number(this.hostConfig?.pollWaitMs) || 25000;
    const maxBackoff = Number(this.hostConfig?.idleBackoffMaxMs) || 60000;

    void this.localModels?.refresh(this._abort.signal);
    const pollStarted = Date.now();
    try {
      const res = await this.fetch(`${this.baseUrl}/v1/jobs/lease?waitMs=${waitMs}`, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        signal: AbortSignal.any([this._abort.signal, AbortSignal.timeout(waitMs + 10000)]),
        headers: {
          'Content-Type': 'application/json',
          Accept: `${BINARY_JOB_MIME}, application/json`,
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ ...this._capabilitiesPayload(), waitMs }),
      });

      if (gen !== this.generation || !this.running || this.paused) return;

      if (res.status === 401 || res.status === 403) {
        this._log('Session revoked or approval ended — stopping host.');
        this.stop();
        return;
      }

      if (res.status === 204) {
        // A free host that isn't asking for work makes clips wait or use the paid GPU, so only slow down
        // when the coordinator answers at once instead of holding the request.
        const held = Date.now() - pollStarted >= waitMs / 2;
        this._idleBackoff = held ? 0 : Math.min(4, this._idleBackoff + 1);
        const nextDelay = held ? 150 : Math.min(maxBackoff, 500 * Math.pow(2, this._idleBackoff));
        this._schedulePoll(nextDelay, gen);
        return;
      }

      if (!res.ok) {
        this._idleBackoff = Math.min(5, this._idleBackoff + 1);
        this._schedulePoll(Math.min(maxBackoff, 3000 * Math.pow(2, this._idleBackoff)), gen);
        return;
      }

      this._idleBackoff = 0;
      const ctype = String(res.headers.get('content-type') || '');
      const rawBundle = ctype.includes(BINARY_JOB_MIME)
        ? decodeBinaryLease(Buffer.from(await res.arrayBuffer()))
        : await res.json();

      await this._executeLeasedBundle(rawBundle, session.token, gen);
      if (gen === this.generation && this.running && !this.paused) {
        this.phase = 'idle';
        this.detail = 'Ready · Low-power standby waiting for signed jobs.';
        this._emit();
        this._schedulePoll(150, gen);
      }
    } catch {
      if (gen !== this.generation || !this.running || this.paused) return;
      this._idleBackoff = Math.min(5, this._idleBackoff + 1);
      this._schedulePoll(Math.min(maxBackoff, 3000 * Math.pow(2, this._idleBackoff)), gen);
    }
  }

  async _postResult(jobId, token, payload) {
    await this.fetch(`${this.baseUrl}/v1/jobs/${encodeURIComponent(jobId)}/result`, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(30000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
  }

  async _executeLeasedBundle(rawBundle, token, gen) {
    const verified = verifyLeasedJob(rawBundle, this.publicKeyPem);
    if (!verified.ok) {
      this._log(`Rejected untrusted job: ${verified.reason}`);
      if (rawBundle?.manifest?.jobId) {
        await this._postResult(rawBundle.manifest.jobId, token, { error: verified.reason }).catch(() => {});
      }
      return;
    }

    const { manifest, jobType } = verified;
    this.phase = 'busy';
    this.detail = `Running signed ${jobType} job (${manifest.jobId.slice(0, 12)})…`;
    this._log(`Accepted signed ${jobType} job ${manifest.jobId.slice(0, 12)}`);

    const t0 = Date.now();
    try {
      if (jobType === 'transcribe') {
        const result = await (manifest.jarModel ? this._runModelJob(manifest, verified.audioBytes, token) : this._runTranscriptionJob(manifest, verified.audioBytes));
        this.stats.transcriptions++;
        await this._postResult(manifest.jobId, token, { ...result, durationMs: Date.now() - t0 });
        this._log(`Completed transcription ${manifest.jobId.slice(0, 12)} in ${Date.now() - t0} ms.`);
      } else if (jobType === 'compute' || jobType === 'ubuntu-exec') {
        const result = await this._runComputeJob(manifest, verified.script);
        this.stats.compute++;
        await this._postResult(manifest.jobId, token, { ...result, durationMs: Date.now() - t0 });
        this._log(`Completed ${result.runtime} job ${manifest.jobId.slice(0, 12)} (exit ${result.exitCode}) in ${Date.now() - t0} ms.`);
      } else if (jobType === 'training') {
        const resultBytes = await runTrainingWasm(verified.wasmBytes, verified.inputBytes);
        this.stats.training++;
        await this._postResult(manifest.jobId, token, {
          resultBase64: resultBytes.toString('base64'),
          durationMs: Date.now() - t0,
        });
        this._log(`Completed training shard ${manifest.jobId.slice(0, 12)} in ${Date.now() - t0} ms.`);
      }
    } catch (err) {
      if (gen !== this.generation) return;
      this._log(`Job ${manifest.jobId.slice(0, 12)} failed: ${err?.message || err}`);
      await this._postResult(manifest.jobId, token, { error: err?.message || 'Execution failed', ...(err?.status ? { status: err.status } : {}), ...(err?.noWords ? { noWords: true } : {}) }).catch(() => {});
    }
  }

  /** For the model server on this computer. The recording stays in memory. */
  async _runModelJob(manifest, audioBytes, token) {
    if (!this.localModels) throw new Error('This computer has no model server');
    const unwanted = new AbortController();
    const alive = setInterval(() => {
      this.fetch(`${this.baseUrl}/v1/jobs/${encodeURIComponent(manifest.jobId)}/heartbeat`, {
        method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(4000), headers: { Authorization: `Bearer ${token}` },
      }).then((res) => { if (res.status === 404) unwanted.abort(); }, () => {}); // nobody waits for it any more
    }, HEARTBEAT_MS);
    try {
      return await this.localModels.transcribe({
        model: manifest.jarModel, audioBytes, filename: manifest.filename, contentType: manifest.contentType, words: manifest.words,
        signal: AbortSignal.any([this._abort.signal, unwanted.signal, AbortSignal.timeout(Math.max(1000, Number(manifest.timeoutMs) || 45000))]),
      });
    } finally {
      clearInterval(alive);
    }
  }

  async _runTranscriptionJob(manifest, audioBytes) {
    if (!this.transcription.ready || !this.modelPath || !this.whisperBin) {
      throw new Error('Local transcription runtime not ready');
    }
    const jobDir = path.join(this.jobsDir, `tx-${crypto.randomUUID()}`);
    fs.mkdirSync(jobDir, { recursive: true, mode: 0o700 });
    try {
      const ext = path.extname(manifest.filename || '.wav').replace(/[^a-zA-Z0-9.]/g, '') || '.wav';
      const inPath = path.join(jobDir, `input${ext}`);
      const wavPath = path.join(jobDir, 'audio16k.wav');
      fs.writeFileSync(inPath, audioBytes, { mode: 0o600 });

      let targetWav = inPath;
      if (this.env.ffmpegBin) {
        const conv = await spawnManaged(
          this.env.ffmpegBin,
          ['-y', '-i', inPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath],
          { cwd: jobDir, env: process.env, timeoutMs: 20000, signal: this._abort?.signal }
        );
        if (conv.exitCode === 0 && fs.existsSync(wavPath)) targetWav = wavPath;
      }

      const threads = String(Math.max(1, this.env.hardware.cpus));
      const args = ['-m', this.modelPath, '-f', targetWav, '-nt', '-t', threads];
      args.push('-l', String(manifest.language || 'auto').slice(0, 16)); // whisper-cli assumes English otherwise
      if (manifest.prompt) args.push('--prompt', String(manifest.prompt).slice(0, 512));

      const run = await spawnManaged(this.whisperBin, args, {
        cwd: jobDir,
        env: process.env,
        timeoutMs: Math.max(10000, Number(manifest.timeoutMs) || 45000),
        signal: this._abort?.signal,
      });
      if (run.exitCode !== 0) {
        throw new Error(`whisper-cli failed (exit ${run.exitCode}): ${run.stderr.slice(0, 200)}`);
      }
      return {
        text: run.stdout.trim(),
        segments: [],
        language: manifest.language || 'auto',
        duration: wavDurationSec(fs.readFileSync(targetWav)),
        model: this.transcription.modelId,
        gpuName: this.env.hardware.gpuName,
        whisperAccel: this.transcription.accel,
        sandboxMode: 'host-verified',
      };
    } finally {
      try { fs.rmSync(jobDir, { recursive: true, force: true }); } catch {}
    }
  }

  async _runComputeJob(manifest, script) {
    const jobDir = path.join(this.jobsDir, `cmp-${crypto.randomUUID()}`);
    fs.mkdirSync(jobDir, { recursive: true, mode: 0o700 });
    const scriptFile = path.join(jobDir, process.platform === 'win32' && manifest.mode === 'host' ? 'run.ps1' : 'run.sh');
    fs.writeFileSync(scriptFile, script, { mode: 0o700 });

    const timeoutMs = Math.max(2000, Math.min(30 * 60 * 1000, Number(manifest.timeoutMs) || 120000));
    const useUbuntu = manifest.mode === 'ubuntu' && this.options.preferUbuntu && this.env?.ubuntu?.available;

    try {
      let cmd;
      let args;
      let runtime = 'host';
      let env = process.env; // docker, wsl and limactl run on this computer: a job must not set their PATH

      if (useUbuntu && this.env.ubuntu.runtime === 'docker') {
        const image = manifest.image || 'ubuntu:24.04';
        if (typeof image !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,255}$/.test(image)) throw new Error('Invalid container image'); // "-…" would be an option
        runtime = 'ubuntu-docker';
        cmd = 'docker';
        args = ['run', '--rm', '-i', '-v', `${jobDir}:/work`, '-w', '/work'];
        if (manifest.useGpu && this.env.hardware.gpuName && this.env.whisperAccel === 'cuda') {
          args.push('--gpus', 'all');
        }
        if (manifest.maxMemMb > 0) args.push('--memory', `${manifest.maxMemMb}m`);
        for (const [k, v] of Object.entries(manifest.env || {})) {
          args.push('-e', `${k}=${v}`);
        }
        args.push(image, '/bin/bash', '/work/run.sh');
      } else if (useUbuntu && this.env.ubuntu.runtime === 'wsl') {
        runtime = 'ubuntu-wsl';
        cmd = 'wsl.exe';
        args = ['--', 'bash', '-c', script];
      } else if (useUbuntu && this.env.ubuntu.runtime === 'lima') {
        runtime = 'ubuntu-lima';
        cmd = 'limactl';
        args = ['shell', 'default', '--', 'bash', '-c', script];
      } else if (useUbuntu && this.env.ubuntu.runtime === 'native-linux') {
        runtime = 'ubuntu-native';
        env = { ...process.env, ...(manifest.env || {}) };
        cmd = '/bin/bash';
        args = [scriptFile];
      } else {
        if (!this.options.fullHostAccess && manifest.fullHostAccess) {
          throw new Error('Full host compute access is disabled by user');
        }
        runtime = 'host';
        env = { ...process.env, ...(manifest.env || {}) };
        if (process.platform === 'win32') {
          cmd = 'powershell.exe';
          args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptFile];
        } else {
          cmd = '/bin/bash';
          args = [scriptFile];
        }
      }

      const res = await spawnManaged(cmd, args, {
        cwd: jobDir,
        env,
        timeoutMs,
        signal: this._abort?.signal,
        lowPriority: !manifest.fullHostAccess,
      });
      return {
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        runtime,
        gpuName: this.env?.hardware?.gpuName || null,
        platform: process.platform,
        arch: process.arch,
      };
    } finally {
      try { fs.rmSync(jobDir, { recursive: true, force: true }); } catch {}
    }
  }
}
