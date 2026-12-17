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
