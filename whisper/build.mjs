// Builds whisper-cli, the program that transcribes on computers that share their power through JAR Compute.
// Needs git, CMake and a C++ compiler. The commit ID pins the source: git refuses anything else.
// usage: node whisper/build.mjs [arm64] [x64]   (macOS builds both by default, other systems their own)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const COMMIT = '96ec4d9823e9d0211944172da35f9f29134af990'; // whisper.cpp 1.9.6
const dir = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(dir, 'bin');
const work = path.join(dir, '..', 'build', 'whisper');
const source = path.join(work, 'source');
const mac = process.platform === 'darwin';
const windows = process.platform === 'win32';
const system = mac ? 'mac' : windows ? 'win' : 'linux';

function run(cmd, args) {
  console.log(`[whisper] ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit' });
}

const asked = process.argv.slice(2);
const archs = asked.length ? asked : mac ? ['arm64', 'x64'] : [process.arch];
for (const arch of archs) {
  if (!['arm64', 'x64'].includes(arch) || (!mac && arch !== process.arch)) throw new Error(`Can't build for ${arch} here`);
}

fs.mkdirSync(source, { recursive: true });
fs.mkdirSync(bin, { recursive: true });
if (!fs.existsSync(path.join(source, '.git'))) run('git', ['init', '--quiet', source]);
for (let attempt = 1; ; attempt++) {
  try {
    run('git', ['-C', source, 'fetch', '--quiet', '--depth', '1', 'https://github.com/ggml-org/whisper.cpp', COMMIT]);
    break;
  } catch (err) {
    if (attempt === 4) throw err;
    await new Promise((resolve) => setTimeout(resolve, 5000 * attempt)); // the connection broke off
  }
}
run('git', ['-C', source, 'checkout', '--quiet', '--force', COMMIT]);

for (const arch of archs) {
  const out = path.join(work, arch);
  run('cmake', ['-S', source, '-B', out,
    '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF', '-DGGML_CCACHE=OFF',
    '-DGGML_NATIVE=OFF', // it has to run on other processors than the one that builds it
    '-DGGML_OPENMP=OFF', // not installed everywhere
    '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=OFF',
    ...(mac ? [
      '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0', `-DCMAKE_OSX_ARCHITECTURES=${arch === 'x64' ? 'x86_64' : 'arm64'}`,
      ...(arch === 'arm64' ? ['-DGGML_METAL=ON', '-DGGML_METAL_EMBED_LIBRARY=ON'] : ['-DGGML_METAL=OFF']),
    ] : windows ? ['-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded'] : ['-DCMAKE_EXE_LINKER_FLAGS=-static-libstdc++ -static-libgcc']),
  ]);
  run('cmake', ['--build', out, '--config', 'Release', '--target', 'whisper-cli', '--parallel', '4']);
  const name = windows ? 'whisper-cli.exe' : 'whisper-cli';
  const built = [path.join(out, 'bin', 'Release', name), path.join(out, 'bin', name)].find((file) => fs.existsSync(file));
  if (!built) throw new Error('whisper-cli was not built');
  const target = path.join(bin, `whisper-cli-${system}-${arch}${windows ? '.exe' : ''}`);
  fs.copyFileSync(built, target);
  if (!windows) fs.chmodSync(target, 0o755);
}
// The self-test transcribes this recording: 11 seconds of John F. Kennedy, in the public domain.
fs.copyFileSync(path.join(source, 'samples', 'jfk.wav'), path.join(bin, 'self-test.wav'));
fs.copyFileSync(path.join(source, 'LICENSE'), path.join(bin, 'LICENSE.txt'));
console.log(`[whisper] Ready: ${fs.readdirSync(bin).join(', ')}`);
