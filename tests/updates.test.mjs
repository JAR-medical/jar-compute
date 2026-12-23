import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { legacyName, releases, readUpdate, targets, updateKey } from '../shared/update-feed.mjs';

test('Linux release targets match electron-builder architecture names', async () => {
  const { Arch, getArtifactArchName } = await import('builder-util/out/arch.js');
  for (const arch of ['x64', 'arm64']) {
    for (const [platform, ext] of [['linux', 'AppImage'], ['deb', 'deb']]) {
      const suffix = getArtifactArchName(Arch[arch], ext);
      assert.equal(targets[platform + '-' + arch], 'JAR-Auris-Linux-' + suffix + '.' + ext);
    }
  }
});

test('release signer and client agree on all seven targets and reject altered or misdirected metadata', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-release-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const key = updateKey(der);
  const artifacts = path.join(cwd, 'artifacts');
  fs.mkdirSync(artifacts);
  fs.writeFileSync(path.join(cwd, 'package.json'), '{"version":"1.5.0"}');
  for (const name of [...Object.values(targets), 'JAR-Auris-macOS-arm64.dmg', 'JAR-Auris-macOS-x64.dmg']) {
    fs.writeFileSync(path.join(artifacts, name), name);
  }
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/sign-updates.mjs', import.meta.url))], {
    cwd,
    env: { ...process.env, RELEASE_TARGETS: 'all', GITHUB_REF_NAME: 'v1.5.0', UPDATE_PUBLIC_KEY: der,
      UPDATE_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) },
  });
  const manifest = JSON.parse(fs.readFileSync(path.join(artifacts, 'updates.json')));
  for (const [target, name] of Object.entries(targets)) {
    const info = readUpdate(manifest, key, target);
    assert.equal(info.path, releases + '/download/v1.5.0/' + name);
    assert.equal(info.sha512, createHash('sha512').update(name).digest('base64'));
  }
  for (const arch of ['arm64', 'x64']) {
    const info = readUpdate(manifest, key, 'darwin-' + arch, true);
    assert.equal(info.path, releases + '/download/v1.5.0/JAR-Auris-macOS-' + arch + '.dmg');
  }
  assert.throws(() => readUpdate(manifest, key, 'win32-x64', true));
  const { files } = JSON.parse(manifest.payload);
  for (const name of [...Object.values(targets), 'JAR-Auris-macOS-arm64.dmg']) { // for installed versions before 1.8.1
    assert.match(legacyName(name), /^JAR-Compute-/);
    assert.deepEqual(files[legacyName(name)], files[name]);
    assert.equal(fs.readFileSync(path.join(artifacts, legacyName(name)), 'utf8'), name);
  }
  const linuxDir = path.join(cwd, 'linux');
  fs.mkdirSync(path.join(linuxDir, 'artifacts'), { recursive: true });
  fs.copyFileSync(path.join(cwd, 'package.json'), path.join(linuxDir, 'package.json'));
  for (const name of Object.values(targets).filter(name => name.includes('-Linux-'))) {
    fs.copyFileSync(path.join(artifacts, name), path.join(linuxDir, 'artifacts', name));
  }
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/sign-updates.mjs', import.meta.url))], {
    cwd: linuxDir,
    env: { ...process.env, RELEASE_TARGETS: 'linux', GITHUB_REF_NAME: 'v1.5.0', UPDATE_PUBLIC_KEY: der,
      UPDATE_SIGNING_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) },
  });
  const partial = JSON.parse(fs.readFileSync(path.join(linuxDir, 'artifacts/updates.json')));
  assert.equal(readUpdate(partial, key, 'linux-x64').version, '1.5.0');
  assert.throws(() => readUpdate(partial, key, 'win32-x64'));
  assert.throws(() => readUpdate({ ...manifest, payload: manifest.payload + ' ' }, key, 'win32-x64'));
  assert.throws(() => readUpdate(manifest, key, 'win32-arm64'));
  for (const change of [{ repository: 'https://example.org' }, { version: '../bad' }, { files: {} }]) {
    const payload = JSON.stringify({ ...JSON.parse(manifest.payload), ...change });
    const signature = sign(null, Buffer.from(payload), privateKey).toString('base64');
    assert.throws(() => readUpdate({ payload, signature }, key, 'linux-x64'));
  }
});

test('bundled updater checks the public feed without credentials and rejects unsigned changes', async t => {
  const { build } = await import('esbuild');
  const { EventEmitter } = await import('node:events');
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-feed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const bundle = await build({
    entryPoints: ['app/updates.mjs'], bundle: true, platform: 'node', format: 'cjs',
    write: false, external: ['electron'], define: { JAR_UPDATE_KEY: JSON.stringify(der) },
  });
  const app = Object.assign(new EventEmitter(), {
    getVersion: () => '1.5.0', getName: () => 'Fixture', getPath: () => dir,
    isPackaged: true, whenReady: async () => {},
  });
  const electron = { app, autoUpdater: new EventEmitter() };
  const mod = { exports: {} };
  const files = Object.fromEntries([...Object.values(targets),
    'JAR-Auris-macOS-x64.dmg', 'JAR-Auris-macOS-arm64.dmg'].map(name => [name, {
    size: 1, sha512: createHash('sha512').update('x').digest('base64'),
  }]));
  const payload = JSON.stringify({ repository: releases, version: '1.4.0', files });
  const manifest = { payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') };
  const mockFetch = async (url, opts) => {
    assert.equal(url, releases + '/latest/download/updates.json');
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.headers, undefined);
    return Response.json(manifest);
  };
  const load = new Function('module', 'require', 'fetch', bundle.outputFiles[0].text);
  load(mod, name => name === 'electron' ? electron : require(name), mockFetch);
  const statuses = [];
  const original = process.env.APPIMAGE;
  if (process.platform === 'linux') process.env.APPIMAGE = '/fixture.AppImage';
  t.after(() => {
    if (original === undefined) delete process.env.APPIMAGE;
    else process.env.APPIMAGE = original;
  });
  const updater = mod.exports.startUpdates(status => statuses.push(status));
  t.after(() => updater.stop());
  for (let i = 0; i < 100 && statuses.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(statuses.at(-1), 'Up to date');
  manifest.payload = payload.replace('1.4.0', '2.0.0');
  await updater.check();
  assert.match(statuses.at(-1), /Update failed/);
});

test('Mac app that can’t replace itself verifies an upgrade before offering it, reuses it and rejects corrupted downloads', async t => {
  const { EventEmitter } = await import('node:events');
  const { startMacUpdates } = await import('../app/mac-update.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-mac-preview-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const file = {url: releases + '/download/v1.7.0/JAR-Auris-macOS-arm64.dmg',
    size: 2, sha512: createHash('sha512').update('ok').digest('base64')};
  let version = '1.6.0', body = 'ok', prompts = 0, downloads = 0, revealed = '', quit = false;
  const session = { fromPartition() {
    const ses = new EventEmitter();
    ses.downloadURL = url => {
      downloads++;
      const item = Object.assign(new EventEmitter(), {
        getURLChain: () => [url], getTotalBytes: () => 2,
        setSavePath: path => fs.writeFileSync(path, body),
      });
      ses.emit('will-download', {}, item);
      item.emit('done', {}, 'completed');
    };
    return ses;
  }};
  const statuses = [];
  const updater = startMacUpdates(s => statuses.push(s), async () => ({version,files:[file]}), {
    app: { getVersion: () => '1.6.0', getPath: () => dir, quit: () => { quit=true; }, once() {} },
    bundle: path.join(dir, 'missing', 'JAR Auris.app'), session, shell: { showItemInFolder: path => { revealed=path; } },
    dialog: { showMessageBox: async () => ({response: ++prompts === 1 ? 1 : 0}) },
  });
  t.after(() => updater.stop());
  for (let i = 0; i < 100 && statuses.at(-1) !== 'Up to date'; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(statuses.at(-1),'Up to date');
  version = '1.5.0';
  await updater.check();
  assert.equal(downloads,0);
  version = '1.7.0';
  body = 'no';
  await updater.check();
  assert.match(statuses.at(-1), /failed/);
  assert.equal(prompts,0);
  body = 'ok';
  await updater.check();
  assert.equal(prompts,1);
  assert.equal(quit,false);
  await updater.install();
  assert.equal(downloads,2);
  assert.equal(quit,true);
  assert.equal(fs.readFileSync(revealed,'utf8'),'ok');
});

/** A stand-in for the app and a folder it may change. */
async function macFixture(t, options = {}) {
  const { EventEmitter } = await import('node:events');
  const { startMacUpdates } = await import('../app/mac-update.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-mac-replace-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bundle = path.join(dir, 'Applications', 'JAR Auris.app');
  fs.mkdirSync(bundle, { recursive: true });
  const app = Object.assign(new EventEmitter(), {
    getVersion: () => '1.6.0', getPath: () => path.join(dir, 'data'), quit() { this.emit('quit'); },
  });
  const seen = { statuses: [], swaps: [], downloads: 0, prompts: 0, staged: [], body: 'ok', version: '1.7.0' };
  const original = globalThis.fetch;
  globalThis.fetch = async () => { seen.downloads++; return new Response(seen.body); };
  t.after(() => { globalThis.fetch = original; });
  const updater = startMacUpdates((s) => seen.statuses.push(s), async (diskImage) => {
    if (diskImage) throw new Error('no disk image here');
    return { version: seen.version, files: [{ url: 'https://example.invalid/x.zip', size: 2, sha512: createHash('sha512').update('ok').digest('base64') }] };
  }, {
    app, bundle, session: {}, shell: {}, dialog: { showMessageBox: async () => { seen.prompts++; return { response: 1 }; } },
    stage: async (_archive, _bundle, version) => {
      const stage = path.join(dir, 'Applications', 'stage-' + version);
      fs.mkdirSync(stage);
      seen.staged.push(version);
      return stage;
    },
    swap: (request) => seen.swaps.push(request), ...options,
  });
  t.after(() => updater.stop());
  for (let i = 0; i < 100 && !/^(Up to|Update)/.test(seen.statuses.at(-1)); i++) await new Promise((r) => setTimeout(r, 20));
  return { app, bundle, updater, seen, dir };
}

test('Mac app downloads and installs an update without asking', async (t) => {
  const { app, bundle, updater, seen, dir } = await macFixture(t);
  assert.match(seen.statuses.at(-1), /installs by itself/);
  assert.equal(updater.ready(), '1.7.0');
  await updater.check();
  assert.deepEqual([seen.downloads, seen.prompts, seen.staged], [1, 0, ['1.7.0']]);
  seen.version = '1.8.0'; // a newer one replaces the one that waits
  await updater.check();
  assert.equal(updater.ready(), '1.8.0');
  assert.equal(fs.existsSync(path.join(dir, 'Applications', 'stage-1.7.0')), false);
  updater.install();
  assert.deepEqual(seen.swaps, [{ bundle, dir: path.join(dir, 'Applications', 'stage-1.8.0'), relaunch: true }]);
  assert.equal(app.listenerCount('quit'), 0);
});

test('Mac app installs on a normal quit without opening again, and not after it was uninstalled', async (t) => {
  const first = await macFixture(t);
  first.app.emit('quit');
  assert.equal(first.seen.swaps[0].relaunch, false);
  const second = await macFixture(t);
  second.updater.stop();
  second.app.emit('quit');
  assert.equal(second.seen.swaps.length, 0);
  assert.equal(fs.existsSync(path.join(second.dir, 'Applications', 'stage-1.7.0')), false);
});

test('Mac app never prepares a corrupted download or a version that already failed', async (t) => {
  const { updater, seen } = await macFixture(t, { failedVersion: '1.7.0' });
  assert.equal(updater.ready(), null);
  assert.equal(seen.downloads, 0);
  seen.version = '1.8.0';
  for (const body of ['no', 'too long', '']) {
    seen.body = body;
    await updater.check();
    assert.match(seen.statuses.at(-1), /failed/);
  }
  assert.deepEqual([updater.ready(), seen.staged], [null, []]);
});

test('swapping waits for the app to quit, opens the new one and keeps the old one if there is no new one', { skip: process.platform === 'win32' }, async (t) => {
  const { spawn } = await import('node:child_process');
  const { swapApp } = await import('../app/mac-update.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jar swap '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bundle = path.join(root, 'JAR Auris.app'), dir = path.join(root, 'stage'), opened = path.join(root, 'opened');
  const opener = path.join(root, 'open.sh');
  fs.writeFileSync(opener, `#!/bin/sh\nprintf '%s' "$2" > '${opened}'\n`, { mode: 0o755 });
  const put = (folder, text) => { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'version'), text); };
  const version = () => fs.readFileSync(path.join(bundle, 'version'), 'utf8');
  const done = (child) => new Promise((resolve) => { child.ref(); child.once('exit', resolve); }); // the app itself doesn't wait for it
  put(bundle, 'old');
  put(path.join(dir, 'new.app'), 'new');
  const running = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  t.after(() => running.kill());
  const swapped = done(swapApp({ pid: running.pid, bundle, dir, relaunch: true, opener }));
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(version(), 'old');
  running.kill();
  await swapped;
  assert.equal(version(), 'new');
  assert.equal(fs.readFileSync(opened, 'utf8'), bundle);
  assert.equal(fs.existsSync(dir), false);
  fs.mkdirSync(dir);
  await done(swapApp({ pid: running.pid, bundle, dir, relaunch: false, opener }));
  assert.equal(version(), 'new');
});

test('the app restarts for an update only while nothing would be interrupted', async () => {
  const { mayRestart, IDLE_HIDDEN, IDLE_VISIBLE } = await import('../app/update-restart.mjs');
  const idle = { onboarded: true, busy: false, computing: false, otherWindows: false, visible: false, idleSeconds: IDLE_HIDDEN };
  assert.equal(mayRestart(idle), true);
  assert.equal(mayRestart({ ...idle, visible: true, idleSeconds: IDLE_VISIBLE }), true);
  for (const change of [{ onboarded: false }, { busy: true }, { computing: true }, { otherWindows: true }, { visible: true }, { idleSeconds: IDLE_HIDDEN - 1 }]) {
    assert.equal(mayRestart({ ...idle, ...change }), false, JSON.stringify(change));
  }
});

test('an update that comes back as the old version isn’t tried again by itself', async (t) => {
  const { readRestart, writeRestart } = await import('../app/update-restart.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-restart-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'restart.json');
  assert.deepEqual(readRestart(file, '1.6.0'), { restarted: null, failedVersion: null });
  const saved = { version: '1.7.0', show: false, background: true };
  writeRestart(file, saved);
  assert.deepEqual(readRestart(file, '1.6.0'), { restarted: saved, failedVersion: '1.7.0' });
  assert.deepEqual(readRestart(file, '1.6.0'), { restarted: null, failedVersion: '1.7.0' });
  assert.deepEqual(readRestart(file, '1.7.0'), { restarted: null, failedVersion: null });
  writeRestart(file, saved);
  assert.deepEqual(readRestart(file, '1.7.0'), { restarted: saved, failedVersion: null });
  assert.equal(fs.existsSync(file), false);
});
