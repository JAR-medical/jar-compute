#!/usr/bin/env node
/**
 * J.A.R. Compute — Isolated WASI Worker Process
 *
 * This file runs INSIDE the OS-level kernel sandbox (macOS Seatbelt /
 * Windows AppContainer / Linux Landlock+seccomp) with ZERO network access
 * and filesystem access limited strictly to the single ephemeral job folder.
 *
 * Defense in depth: even before the OS sandbox, the WebAssembly module itself
 * is instantiated with WASI preview1 and ONLY one preopened directory ("/work"),
 * zero environment variables, and zero host JS imports.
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

const wasi = new WASI({
  version: 'preview1',
  args: ['jar-trainer'],
  env: {},
  preopens: {
    '/work': resolvedJobDir,
  },
  returnOnExit: true,
});

const instance = new WebAssembly.Instance(wasmModule, wasi.getImportObject());
const exitCode = wasi.start(instance);
process.exit(typeof exitCode === 'number' ? exitCode : 0);
