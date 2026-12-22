import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the sandbox assets directory both in development and inside a
 * packaged Electron app (where extraResources live under process.resourcesPath).
 */
export function resolveSandboxRoot() {
  if (process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'sandbox', 'wasi-worker.mjs'))) {
    return path.join(process.resourcesPath, 'sandbox');
  }
  return path.resolve(__dirname, '..', 'sandbox');
}

export function resolveNativeSandboxHelper(root = resolveSandboxRoot()) {
  if (process.platform === 'linux') {
    const candidates = [
      path.join(root, 'bin', `jar-sandbox-linux-${process.arch}`),
      path.join(root, 'bin', 'jar-sandbox-linux'),
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
  }
  if (process.platform === 'win32') {
    const candidates = [
      path.join(root, 'bin', `jar-sandbox-win-${process.arch}.exe`),
      path.join(root, 'bin', 'jar-sandbox-win.exe'),
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
  }
  return null;
}

/**
 * Reports which OS-level isolation layers are active on the current machine.
 */
export function detectSandboxCapabilities() {
  const root = resolveSandboxRoot();
  const platform = process.platform;

  if (platform === 'darwin') {
    const hasSeatbelt = fs.existsSync('/usr/bin/sandbox-exec');
    return {
      platform,
      osSandbox: hasSeatbelt ? 'macOS Seatbelt (deny-default, no network)' : 'WASI-only',
      osSandboxActive: hasSeatbelt,
      wasmSandbox: 'WebAssembly WASI preview1 (single preopen /work)',
      networkIsolated: hasSeatbelt,
      priority: 'Low (nice 19)',
    };
  }

  if (platform === 'linux') {
    const hasHelper = Boolean(resolveNativeSandboxHelper(root));
    return {
      platform,
      osSandbox: hasHelper
        ? 'Linux Landlock LSM + seccomp (no network)'
        : 'WASI capability sandbox (compile jar-sandbox-linux for Landlock)',
      osSandboxActive: hasHelper,
      wasmSandbox: 'WebAssembly WASI preview1 (single preopen /work)',
      networkIsolated: hasHelper,
      priority: 'Low (nice 19)',
    };
  }

  if (platform === 'win32') {
    const hasHelper = Boolean(resolveNativeSandboxHelper(root));
    return {
      platform,
      osSandbox: hasHelper
        ? 'Windows AppContainer (zero capabilities, no network) + Job Object'
        : 'WASI capability sandbox (compile jar-sandbox-win.exe for AppContainer)',
      osSandboxActive: hasHelper,
      wasmSandbox: 'WebAssembly WASI preview1 (single preopen /work)',
      networkIsolated: hasHelper,
      priority: 'Idle priority',
    };
  }

  return {
    platform,
    osSandbox: 'WASI-only',
    osSandboxActive: false,
    wasmSandbox: 'WebAssembly WASI preview1 (single preopen /work)',
    networkIsolated: false,
    priority: 'Default',
  };
}

function escapeSeatbeltPath(p) {
  return p.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function resolveMacRuntimeDir(realNodeBin) {
  // When running inside Electron (…/J.A.R. Compute.app/Contents/MacOS/J.A.R. Compute),
  // V8/Electron frameworks live under …/Contents/Frameworks.
  const appMarker = '.app/Contents/MacOS/';
  const idx = realNodeBin.indexOf(appMarker);
  if (idx !== -1) {
    return realNodeBin.slice(0, idx + '.app/Contents'.length);
  }
  return path.dirname(realNodeBin);
}

function buildSeatbeltProfile({ templatePath, nodeBin, workerScript, jobDir, jobOutDir }) {
  const realNodeBin = fs.realpathSync(nodeBin);
  const realRuntimeDir = resolveMacRuntimeDir(realNodeBin);
  const realWorkerScript = fs.realpathSync(workerScript);
  const realJobDir = fs.realpathSync(jobDir);
  const realJobOutDir = fs.realpathSync(jobOutDir);

  const tmpl = fs.readFileSync(templatePath, 'utf8');
  return tmpl
    .replaceAll('{{NODE_BIN}}', escapeSeatbeltPath(realNodeBin))
    .replaceAll('{{RUNTIME_DIR}}', escapeSeatbeltPath(realRuntimeDir))
    .replaceAll('{{WORKER_SCRIPT}}', escapeSeatbeltPath(realWorkerScript))
    .replaceAll('{{JOB_DIR}}', escapeSeatbeltPath(realJobDir))
    .replaceAll('{{JOB_OUT_DIR}}', escapeSeatbeltPath(realJobOutDir));
}

/**
 * Runs a verified WebAssembly compute job inside an ephemeral isolated folder
 * wrapped by both the OS kernel sandbox AND WASI capability sandboxing.
 *
 * - Creates `<sandboxBaseDir>/job-<uuid>/{in,out}`
 * - Writes `module.wasm` and `in/task.bin`
 * - Launches the sandboxed worker (killable immediately via AbortSignal)
 * - Reads `out/result.bin`
 * - Always deletes the ephemeral job folder in `finally`
 */
export async function runSandboxedWasiJob({
  sandboxBaseDir,
  wasmBytes,
  inputBytes,
  cpuPercent = 50,
  memLimitMb = 512,
  timeoutMs = 10 * 60 * 1000,
  signal,
  nodeExecutable = process.execPath,
  workerScriptOverride,
  onSpawn = null,
}) {
  if (signal?.aborted) {
    throw Object.assign(new Error('Job aborted before launch'), { code: 'ABORTED' });
  }

  const sandboxRoot = resolveSandboxRoot();
  const workerScript = workerScriptOverride || path.join(sandboxRoot, 'wasi-worker.mjs');

  const baseDir = path.resolve(sandboxBaseDir || path.join(os.tmpdir(), 'jar-compute-sandbox'));
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });

  const jobRunId = `job-${crypto.randomUUID()}`;
  const jobDir = path.join(baseDir, jobRunId);
  const jobInDir = path.join(jobDir, 'in');
  const jobOutDir = path.join(jobDir, 'out');
  fs.mkdirSync(jobInDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(jobOutDir, { recursive: true, mode: 0o700 });

  const wasmPath = path.join(jobDir, 'module.wasm');
  const inputPath = path.join(jobInDir, 'task.bin');
  const outputPath = path.join(jobOutDir, 'result.bin');
  const stagedWorkerPath = path.join(jobDir, 'worker.mjs');
  const stagedPkgPath = path.join(jobDir, 'package.json');
  let profilePath = null;

  const fileMode = process.platform === 'win32' ? 0o600 : 0o400;
  try {
    fs.writeFileSync(wasmPath, wasmBytes, { mode: fileMode });
    fs.writeFileSync(inputPath, inputBytes, { mode: fileMode });
    // Stage the worker script + minimal ESM package.json inside jobDir so the
    // OS-sandboxed runtime never needs read/stat access to parent directories.
    fs.copyFileSync(workerScript, stagedWorkerPath);
    fs.chmodSync(stagedWorkerPath, fileMode);
    fs.writeFileSync(stagedPkgPath, '{"type":"module"}\n', { mode: fileMode });

    const realNodeBin = fs.realpathSync(nodeExecutable);
    const workerArgs = [
      // AppContainer inherits stdin/out/err from jar-sandbox-win. Electron's
      // default Node bootstrap tries to reopen NUL, which the container denies.
      ...(process.platform === 'win32' && process.versions.electron &&
          realNodeBin === fs.realpathSync(process.execPath) ? ['--no-stdio-init'] : []),
      '--no-warnings',
      '--preserve-symlinks-main',
      '--preserve-symlinks',
      process.platform === 'win32' ? 'worker.mjs' : stagedWorkerPath,
      process.platform === 'win32' ? 'module.wasm' : wasmPath,
      process.platform === 'win32' ? '.' : jobDir,
    ];
    const cleanEnv = {
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: `--max-old-space-size=${Math.max(128, Math.min(memLimitMb, 1024))}`,
      ...(process.platform === 'linux' ? { OPENSSL_CONF: '/dev/null' } : {}),
      ...(process.platform === 'win32'
        ? {
            SystemRoot: process.env.SystemRoot || 'C:\\Windows',
            WINDIR: process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows',
            SystemDrive: process.env.SystemDrive || 'C:',
            COMSPEC: process.env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe',
            ProgramData: process.env.ProgramData || 'C:\\ProgramData',
            HOMEDRIVE: process.env.HOMEDRIVE || 'C:',
            HOMEPATH: process.env.HOMEPATH || '\\Users\\Default',
            USERPROFILE: process.env.USERPROFILE || jobDir,
            APPDATA: process.env.APPDATA || jobOutDir,
            LOCALAPPDATA: process.env.LOCALAPPDATA || jobOutDir,
            TEMP: jobOutDir,
            TMP: jobOutDir,
            PATH: `${process.env.SystemRoot || 'C:\\Windows'}\\System32`,
          }
        : {
            PATH: '/usr/bin:/bin',
            HOME: jobDir,
            TMPDIR: jobOutDir,
          }),
    };

    let cmd = realNodeBin;
    let args = workerArgs;
    let activeMode = 'wasi-only';

    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) {
      const tmplPath = path.join(sandboxRoot, 'macos', 'worker.sb.tmpl');
      const profileText = buildSeatbeltProfile({
        templatePath: tmplPath,
        nodeBin: realNodeBin,
        workerScript: stagedWorkerPath,
        jobDir,
        jobOutDir,
      });
      profilePath = path.join(baseDir, `${jobRunId}.sb`);
      fs.writeFileSync(profilePath, profileText, { mode: 0o600 });
      cmd = '/usr/bin/nice';
      args = ['-n', '19', '/usr/bin/sandbox-exec', '-f', profilePath, realNodeBin, ...workerArgs];
      activeMode = 'macos-seatbelt+wasi';
    } else if (process.platform === 'linux') {
      const helper = resolveNativeSandboxHelper(sandboxRoot);
      if (helper) {
        cmd = helper;
        args = [jobDir, jobOutDir, stagedWorkerPath, realNodeBin, ...workerArgs];
        activeMode = 'linux-landlock+seccomp+wasi';
      } else {
        cmd = '/usr/bin/nice';
        args = ['-n', '19', realNodeBin, ...workerArgs];
        activeMode = 'linux-nice+wasi';
      }
    } else if (process.platform === 'win32') {
      const helper = resolveNativeSandboxHelper(sandboxRoot);
      if (helper) {
        cmd = helper;
        args = [jobDir, jobOutDir, stagedWorkerPath, String(cpuPercent), realNodeBin, ...workerArgs];
        activeMode = 'windows-appcontainer+job+wasi';
      } else {
        activeMode = 'windows-wasi';
      }
    }

    const startedAt = Date.now();
    const { exitCode, stderr, stdout, aborted } = await new Promise((resolve, reject) => {
      const child = spawn(cmd, args, {
        cwd: jobDir,
        env: cleanEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
      if (onSpawn && child.pid) {
        try {
          onSpawn(child.pid);
        } catch {}
      }

      let out = '';
      let err = '';
      let wasAborted = false;
      child.stdout?.on('data', (d) => {
        if (out.length < 32768) out += d.toString('utf8');
      });
      child.stderr?.on('data', (d) => {
        if (err.length < 32768) err += d.toString('utf8');
      });

      const killTree = () => {
        if (!child.pid) return;
        try {
          if (process.platform === 'win32') {
            child.kill('SIGKILL');
          } else {
            // Kill the entire process group immediately
            process.kill(-child.pid, 'SIGKILL');
          }
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {}
        }
      };

      const onAbort = () => {
        wasAborted = true;
        killTree();
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      const timer = setTimeout(() => {
        wasAborted = true;
        err += '\nSandbox watchdog timeout exceeded';
        killTree();
      }, timeoutMs);

      child.on('error', (spawnErr) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(spawnErr);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ exitCode: code ?? 1, stderr: err, stdout: out, aborted: wasAborted });
      });
    });

    const durationMs = Date.now() - startedAt;

    if (aborted) {
      throw Object.assign(new Error('Compute process stopped'), {
        code: 'ABORTED',
        durationMs,
        sandboxMode: activeMode,
      });
    }

    if (exitCode !== 0) {
      throw Object.assign(
        new Error(`Sandboxed worker exited with code ${exitCode}: ${stderr.trim()}`),
        { code: 'WORKER_FAILED', exitCode, stderr, stdout, durationMs, sandboxMode: activeMode }
      );
    }

    if (!fs.existsSync(outputPath)) {
      throw Object.assign(new Error('Sandboxed worker produced no /work/out/result.bin'), {
        code: 'NO_OUTPUT',
        durationMs,
        sandboxMode: activeMode,
      });
    }

    const resultBytes = fs.readFileSync(outputPath);
    return {
      resultBytes,
      durationMs,
      sandboxMode: activeMode,
      stdout,
      stderr,
    };
  } finally {
    // Always wipe ephemeral job files & generated Seatbelt profile
    if (profilePath) {
      try {
        fs.rmSync(profilePath, { force: true });
      } catch {}
    }
    try {
      fs.rmSync(jobDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 60 });
    } catch {}
  }
}

function isPrivateModel(file) {
  try {
    const stat = fs.lstatSync(file);
    fs.accessSync(file, fs.constants.R_OK);
    return stat.isFile() && stat.size > 0 && (stat.mode & 0o027) === 0;
  } catch {
    return false;
  }
}

export function detectTranscriptionCapabilities(modelsDir) {
  const whisperBin = process.env.JAR_WHISPER_BIN || '/usr/local/bin/whisper-cli';
  let cachedModels = [];
  if (process.platform === 'linux' && modelsDir) {
    try {
      cachedModels = fs.readdirSync(modelsDir)
        .filter((name) => /^[a-zA-Z0-9_-]+\.bin$/.test(name) && isPrivateModel(path.join(modelsDir, name)))
        .map((name) => name.slice(0, -4));
    } catch {}
  }
  return {
    whisperBin,
    whisperAccel: 'cpu',
    cachedModels,
    ready: cachedModels.length > 0 &&
      Boolean(resolveNativeSandboxHelper()) &&
      fs.existsSync(whisperBin) &&
      fs.existsSync('/usr/bin/ffmpeg'),
  };
}

function estimateWavDurationSeconds(buf) {
  try {
    if (!buf || buf.length < 44) return 0;
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return 0;
    let offset = 12;
    let byteRate = 0;
    let dataSize = 0;
    while (offset + 8 <= buf.length) {
      const id = buf.toString('ascii', offset, offset + 4);
      const sz = buf.readUInt32LE(offset + 4);
      if (id === 'fmt ' && offset + 20 <= buf.length) {
        byteRate = buf.readUInt32LE(offset + 16);
      } else if (id === 'data') {
        dataSize = sz;
        break;
      }
      offset += 8 + sz + (sz % 2);
    }
    if (byteRate > 0 && dataSize > 0) {
      return Number((dataSize / byteRate).toFixed(3));
    }
  } catch {}
  return 0;
}

// Both native tools run with the guest's Landlock and seccomp restrictions.
function runGuestProcess({ helper, jobDir, jobOutDir, readPath, command, args, signal, onSpawn }) {
  return new Promise((resolve, reject) => {
    const child = spawn(helper, [jobDir, jobOutDir, readPath, command, ...args], {
      cwd: jobDir,
      env: { PATH: '/usr/bin:/bin', HOME: jobDir, TMPDIR: jobOutDir },
      stdio: 'ignore',
      detached: true,
    });
    function abort() {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    }
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    try { if (child.pid) onSpawn?.(child.pid); } catch {}
    child.once('error', (error) => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) {
        const timedOut = signal.reason?.name === 'TimeoutError';
        return reject(Object.assign(new Error(timedOut ? 'Transcription timed out' : 'Transcription stopped'), {
          code: timedOut ? 'TRANSCRIPTION_TIMEOUT' : 'ABORTED',
        }));
      }
      if (code !== 0) return reject(new Error(`${path.basename(command)} exited with code ${code}`));
      resolve();
    });
  });
}

export async function runSandboxedTranscriptionJob({
  sandboxBaseDir,
  modelsDir,
  audioBytes,
  language = '',
  prompt = '',
  temperature = 0,
  whisperModel,
  cpuPercent = 50,
  timeoutMs = 120000,
  signal,
  onSpawn = null,
}) {
  const helper = resolveNativeSandboxHelper();
  const { whisperBin } = detectTranscriptionCapabilities(modelsDir);
  if (process.platform !== 'linux' || !helper || !modelsDir) {
    throw new Error('Transcription requires the Linux sandbox and a private model directory');
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(whisperModel || '')) throw new Error('Invalid Whisper model ID');
  const modelPath = path.join(modelsDir, `${whisperModel}.bin`);
  if (!isPrivateModel(modelPath)) throw new Error('Requested Whisper model is not provisioned in this VM');

  const deadline = AbortSignal.timeout(timeoutMs);
  const jobSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  jobSignal.throwIfAborted();
  const startedAt = Date.now();
  const jobDir = fs.mkdtempSync(path.join(sandboxBaseDir, 'tx-'));
  const jobOutDir = path.join(jobDir, 'out');
  const rawInputPath = path.join(jobDir, 'input');
  const wavPath = path.join(jobOutDir, 'audio_16k.wav');
  const outPrefix = path.join(jobOutDir, 'transcript');
  const run = { helper, jobDir, jobOutDir, signal: jobSignal, onSpawn };

  try {
    fs.mkdirSync(jobOutDir, { mode: 0o700 });
    fs.writeFileSync(rawInputPath, audioBytes, { mode: 0o600 });
    await runGuestProcess({
      ...run,
      readPath: rawInputPath,
      command: '/usr/bin/ffmpeg',
      args: ['-nostdin', '-protocol_whitelist', 'file', '-i', rawInputPath, '-map', '0:a:0',
        '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath],
    });

    jobSignal.throwIfAborted();
    const threads = Math.max(1, Math.round(os.availableParallelism() * Math.max(10, Math.min(100, cpuPercent)) / 100));
    const args = ['-m', modelPath, '-f', wavPath, '-t', String(threads), '-ojf', '-of', outPrefix,
      '--no-gpu', '--temperature', String(Number.isFinite(Number(temperature)) ? Number(temperature) : 0),
      '-l', language || 'auto'];
    if (prompt) args.push('--prompt', prompt);
    await runGuestProcess({ ...run, readPath: modelPath, command: whisperBin, args });

    const output = fs.openSync(`${outPrefix}.json`, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let parsed;
    try {
      const stats = fs.fstatSync(output);
      if (!stats.isFile() || stats.nlink !== 1 || stats.size > 2 * 1024 * 1024) {
        throw new Error('Unexpected transcription output file');
      }
      const bytes = Buffer.alloc(stats.size);
      const size = fs.readSync(output, bytes, 0, stats.size);
      parsed = JSON.parse(bytes.toString('utf8', 0, size));
    } finally {
      fs.closeSync(output);
    }
    const rawSegs = Array.isArray(parsed.transcription) ? parsed.transcription : [];
    const segments = rawSegs.map((segment, id) => ({
      id,
      start: Number(((segment.offsets?.from ?? 0) / 1000).toFixed(3)),
      end: Number(((segment.offsets?.to ?? 0) / 1000).toFixed(3)),
      text: String(segment.text || '').trim(),
    }));
    const duration = estimateWavDurationSeconds(fs.readFileSync(wavPath));
    return {
      text: segments.map((segment) => segment.text).filter(Boolean).join(' ').trim(),
      segments,
      language: parsed.result?.language || language || 'unknown',
      language_probability: 1.0,
      duration: duration || segments.at(-1)?.end || 0,
      model: whisperModel,
      whisperAccel: 'cpu',
      durationMs: Date.now() - startedAt,
      sandboxMode: 'linux-landlock+seccomp-whisper',
    };
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}
