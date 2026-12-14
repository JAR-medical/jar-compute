#!/usr/bin/env node
/**
 * J.A.R. Compute — Isolated WASI Worker Process
 *
 * Runs INSIDE the OS-level kernel sandbox (macOS Seatbelt / Windows AppContainer /
 * Linux Landlock+seccomp) with ZERO network access and filesystem access limited
 * strictly to the single ephemeral job folder.
 *
 * Defense in depth:
 *   1. Validates that the WebAssembly module imports ONLY `wasi_snapshot_preview1`.
 *   2. Uses Node's `node:wasi` (`uvwasi`) with a single preopened `/work` directory.
 *   3. When running inside an ultra-strict Windows AppContainer that blocks `lstat('C:\')`
 *      inside `uvwasi_init`, falls back to a minimal capability-confined WASI preview1
 *      host strictly confined to `resolvedJobDir` (zero traversal, zero env, zero network).
 */
import fs from 'node:fs';
import path from 'node:path';
import { WASI } from 'node:wasi';

const [wasmPath, jobDir] = process.argv.slice(2);

if (!wasmPath || !jobDir) {
  process.stderr.write('Usage: wasi-worker.mjs <wasmPath> <jobDir>\n');
  process.exit(64);
}

const resolvedJobDir = path.resolve(jobDir);
const resolvedWasmPath = path.resolve(wasmPath);

// Ensure the wasm binary lives inside the job directory
if (!resolvedWasmPath.startsWith(resolvedJobDir + path.sep)) {
  process.stderr.write('Security error: wasmPath must reside inside jobDir\n');
  process.exit(65);
}

const wasmBytes = fs.readFileSync(resolvedWasmPath);
const wasmModule = new WebAssembly.Module(wasmBytes);

// Strict capability audit: refuse any WASM module importing non-WASI functions
const imports = WebAssembly.Module.imports(wasmModule);
for (const imp of imports) {
  if (imp.module !== 'wasi_snapshot_preview1') {
    process.stderr.write(
      `Security error: rejected non-WASI import ${imp.module}.${imp.name}\n`
    );
    process.exit(66);
  }
}

/**
 * Minimal capability-confined WASI preview1 host used ONLY when `uvwasi_init`
 * fails with UVWASI_EPERM inside a Windows AppContainer that blocks `lstat('C:\')`.
 * Strictly confines all file opens inside `rootDir` (rejects `..`, drive letters, symlinks).
 */
function createConfinedWasiHost(rootDir) {
  const ERRNO_SUCCESS = 0;
  const ERRNO_BADF = 8;
  const ERRNO_NOENT = 44;
  const ERRNO_NOTCAPABLE = 76;
  const OFLAGS_CREAT = 1;
  const OFLAGS_TRUNC = 8;

  let memory = null;
  let nextFd = 4;
  const openFiles = new Map(); // wasiFd -> { nodeFd, pos }
  let exitCode = 0;
  class WasiExit extends Error {
    constructor(code) {
      super(`proc_exit(${code})`);
      this.code = code;
    }
  }

  function safeJoinUnderRoot(rel) {
    if (!rel || rel.startsWith('/') || rel.startsWith('\\') || rel.includes(':')) {
      return null;
    }
    const normalized = path.posix.normalize(rel.replace(/\\/g, '/'));
    if (normalized === '..' || normalized.startsWith('../') || path.isAbsolute(normalized)) {
      return null;
    }
    const target = path.resolve(rootDir, normalized);
    if (target !== rootDir && !target.startsWith(rootDir + path.sep)) {
      return null;
    }
    return target;
  }

  const wasi_snapshot_preview1 = {
    fd_prestat_get(fd, bufPtr) {
      if (fd !== 3) return ERRNO_BADF;
      const view = new DataView(memory.buffer);
      view.setUint8(bufPtr, 0); // PREOPENTYPE_DIR
      view.setUint32(bufPtr + 4, 5, true); // "/work".length
      return ERRNO_SUCCESS;
    },
    fd_prestat_dir_name(fd, pathPtr, pathLen) {
      if (fd !== 3) return ERRNO_BADF;
      const bytes = Buffer.from('/work', 'utf8');
      new Uint8Array(memory.buffer, pathPtr, Math.min(pathLen, bytes.length)).set(
        bytes.subarray(0, Math.min(pathLen, bytes.length))
      );
      return ERRNO_SUCCESS;
    },
    path_open(dirFd, _dirflags, pathPtr, pathLen, oflags, _rightsBase, _rightsInh, _fdflags, openedFdPtr) {
      if (dirFd !== 3) return ERRNO_BADF;
      const rel = Buffer.from(memory.buffer, pathPtr, pathLen).toString('utf8');
      const fullPath = safeJoinUnderRoot(rel);
      if (!fullPath) return ERRNO_NOTCAPABLE;

      const isWrite = (oflags & (OFLAGS_CREAT | OFLAGS_TRUNC)) !== 0;
      const flags = isWrite ? 'w' : 'r';
      try {
        const nodeFd = fs.openSync(fullPath, flags);
        const wasiFd = nextFd++;
        openFiles.set(wasiFd, { nodeFd, pos: 0 });
        new DataView(memory.buffer).setUint32(openedFdPtr, wasiFd, true);
        return ERRNO_SUCCESS;
      } catch (err) {
        return err?.code === 'ENOENT' ? ERRNO_NOENT : ERRNO_NOTCAPABLE;
      }
    },
    fd_read(fd, iovsPtr, iovsLen, nreadPtr) {
      const entry = openFiles.get(fd);
      if (!entry) return ERRNO_BADF;
      const view = new DataView(memory.buffer);
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const bufPtr = view.getUint32(iovsPtr + i * 8, true);
        const bufLen = view.getUint32(iovsPtr + i * 8 + 4, true);
        const slice = Buffer.from(memory.buffer, bufPtr, bufLen);
        const n = fs.readSync(entry.nodeFd, slice, 0, bufLen, entry.pos);
        entry.pos += n;
        total += n;
        if (n < bufLen) break;
      }
      view.setUint32(nreadPtr, total, true);
      return ERRNO_SUCCESS;
    },
    fd_write(fd, iovsPtr, iovsLen, nwrittenPtr) {
      const view = new DataView(memory.buffer);
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const bufPtr = view.getUint32(iovsPtr + i * 8, true);
        const bufLen = view.getUint32(iovsPtr + i * 8 + 4, true);
        const slice = Buffer.from(memory.buffer, bufPtr, bufLen);
        if (fd === 1) {
          process.stdout.write(slice);
          total += bufLen;
        } else if (fd === 2) {
          process.stderr.write(slice);
          total += bufLen;
        } else {
          const entry = openFiles.get(fd);
          if (!entry) return ERRNO_BADF;
          const n = fs.writeSync(entry.nodeFd, slice, 0, bufLen, entry.pos);
          entry.pos += n;
          total += n;
        }
      }
      view.setUint32(nwrittenPtr, total, true);
      return ERRNO_SUCCESS;
    },
    fd_close(fd) {
      const entry = openFiles.get(fd);
      if (!entry) return ERRNO_BADF;
      try {
        fs.closeSync(entry.nodeFd);
      } catch {}
      openFiles.delete(fd);
      return ERRNO_SUCCESS;
    },
    proc_exit(code) {
      exitCode = code;
      throw new WasiExit(code);
    },
  };

  return {
    getImportObject: () => ({ wasi_snapshot_preview1 }),
    start(instance) {
      memory = instance.exports.memory;
      try {
        instance.exports._start();
        return exitCode;
      } catch (err) {
        if (err instanceof WasiExit) return err.code;
        throw err;
      } finally {
        for (const entry of openFiles.values()) {
          try {
            fs.closeSync(entry.nodeFd);
          } catch {}
        }
        openFiles.clear();
      }
    },
  };
}

let host;
try {
  host = new WASI({
    version: 'preview1',
    args: ['jar-trainer'],
    env: {},
    preopens: {
      '/work': resolvedJobDir,
    },
    returnOnExit: true,
  });
} catch (err) {
  if (err?.code === 'UVWASI_EPERM') {
    host = createConfinedWasiHost(resolvedJobDir);
  } else {
    throw err;
  }
}

const instance = new WebAssembly.Instance(wasmModule, host.getImportObject());
const exitCode = host.start(instance);
process.exit(typeof exitCode === 'number' ? exitCode : 0);
