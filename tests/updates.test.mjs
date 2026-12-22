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

test('Mac preview verifies an upgrade before offering it, reuses it and rejects corrupted downloads', async t => {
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
    app: { getVersion: () => '1.6.0', getPath: () => dir, quit: () => { quit=true; } },
    session, shell: { showItemInFolder: path => { revealed=path; } },
    dialog: { showMessageBox: async () => ({response: ++prompts === 1 ? 1 : 0}) },
  });
  t.after(() => updater.stop());
  await new Promise(resolve => setImmediate(resolve));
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
