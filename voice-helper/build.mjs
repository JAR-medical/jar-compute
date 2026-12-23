// Compiles the native voice helper for the machine it runs on.
// macOS builds both architectures; Windows needs a Visual Studio developer prompt;
// Linux needs the libx11, libxi, libxtst and glib2.0 development packages.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(dir, 'bin');
fs.mkdirSync(bin, { recursive: true });

function run(cmd, args) {
  console.log(`[voice-helper] ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd: dir, stdio: 'inherit' });
}

if (process.platform === 'darwin') {
  for (const [arch, clangArch] of [['arm64', 'arm64'], ['x64', 'x86_64']]) {
    run('clang', [
      '-arch', clangArch, '-mmacosx-version-min=12.0', '-O2', '-Wall', '-Wextra', '-fobjc-arc',
      '-framework', 'Cocoa', '-framework', 'ApplicationServices', '-framework', 'Carbon',
      '-o', path.join(bin, `jar-auris-mac-${arch}`), 'mac.m',
    ]);
    run('clang', [
      '-arch', clangArch, '-mmacosx-version-min=12.0', '-O2', '-Wall', '-Wextra', '-fobjc-arc', '-bundle',
      '-undefined', 'dynamic_lookup', '-framework', 'Cocoa', '-o', path.join(bin, `panel-mac-${arch}.node`), 'panel.m',
    ]);
  }
} else if (process.platform === 'win32') {
  run('cl', [
    '/nologo', '/O2', '/W3', '/utf-8', `/Fe:${path.join(bin, `jar-auris-win-${process.arch}.exe`)}`,
    `/Fo:${path.join(bin, 'win.obj')}`, 'win.c', 'user32.lib', 'ole32.lib',
  ]);
  fs.rmSync(path.join(bin, 'win.obj'), { force: true });
} else {
  const gio = execFileSync('pkg-config', ['--cflags', '--libs', 'gio-2.0'], { encoding: 'utf8' }).trim().split(/\s+/);
  run('gcc', ['-O2', '-Wall', '-Wextra', '-o', path.join(bin, `jar-auris-linux-${process.arch}`), 'linux.c', ...gio, '-lX11', '-lXi', '-lXtst']);
}
