#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from '../shared/crypto.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcFile = path.join(__dirname, 'assembly', 'trainer.ts');
const distDir = path.join(__dirname, 'dist');
const outFile = path.join(distDir, 'jar-trainer.wasm');

fs.mkdirSync(distDir, { recursive: true });

const ascBin = path.join(
  rootDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'asc.cmd' : 'asc'
);

if (!fs.existsSync(ascBin)) {
  console.error('AssemblyScript compiler not found. Run `npm install` first.');
  process.exit(1);
}

console.log('Compiling WASI neural-network trainer ->', path.relative(rootDir, outFile));
execFileSync(
  ascBin,
  [
    srcFile,
    '--outFile',
    outFile,
    '--optimize',
    '--runtime',
    'stub',
    '--exportStart',
    '_start',
    '--use',
    'abort=',
  ],
  { stdio: 'inherit' }
);

const wasmBytes = fs.readFileSync(outFile);
const mod = new WebAssembly.Module(wasmBytes);
const imports = WebAssembly.Module.imports(mod);
const exports = WebAssembly.Module.exports(mod);

const badImports = imports.filter((i) => i.module !== 'wasi_snapshot_preview1');
if (badImports.length > 0) {
  console.error('Security check FAILED: unexpected non-WASI imports:', badImports);
  process.exit(1);
}
if (!exports.some((e) => e.name === '_start' && e.kind === 'function')) {
  console.error('Missing required WASI _start export');
  process.exit(1);
}
if (!exports.some((e) => e.name === 'memory' && e.kind === 'memory')) {
  // Note: WASI requires exported memory! Re-compile with exported memory if stripped.
  console.error('Missing required WASI memory export');
  process.exit(1);
}

console.log(`Built ${path.basename(outFile)} (${wasmBytes.length} bytes)`);
console.log(`SHA-256: ${sha256Hex(wasmBytes)}`);
console.log(`Imports (WASI-only verified): ${imports.map((i) => `${i.module}.${i.name}`).join(', ')}`);
