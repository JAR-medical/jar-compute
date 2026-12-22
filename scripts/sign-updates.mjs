import fs from 'node:fs';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { legacyName, releases, readUpdate, targets, updateKey } from '../shared/update-feed.mjs';

const { version } = JSON.parse(fs.readFileSync('package.json'));
if (process.env.GITHUB_REF_NAME !== 'v' + version) throw new Error('Tag and app version must match');
const key = createPrivateKey(process.env.UPDATE_SIGNING_KEY);
const publicKey = updateKey(process.env.UPDATE_PUBLIC_KEY);
const files = {};
const linuxOnly = process.env.RELEASE_TARGETS === 'linux';
const selected = linuxOnly
  ? Object.keys(targets).filter(target => /^(linux|deb)-/.test(target))
  : Object.keys(targets);
const names = linuxOnly ? selected.map(target => targets[target]) : [...Object.values(targets), 'JAR-Auris-macOS-arm64.dmg', 'JAR-Auris-macOS-x64.dmg'];
if (fs.readdirSync('artifacts').length !== names.length) throw new Error('Unexpected artifact count');
for (const name of names) {
  const file = 'artifacts/' + name;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || !stat.size) throw new Error('Invalid release asset');
  const hash = createHash('sha512');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  files[name] = { sha512: hash.digest('base64'), size: stat.size };
  fs.copyFileSync(file, 'artifacts/' + legacyName(name), fs.constants.COPYFILE_EXCL);
  files[legacyName(name)] = files[name];
}
const payload = JSON.stringify({ repository: releases, version, files });
const signature = sign(null, Buffer.from(payload), key).toString('base64');
const manifest = { payload, signature };
for (const target of selected) readUpdate(manifest, publicKey, target);
fs.writeFileSync('artifacts/updates.json', JSON.stringify(manifest), { flag: 'wx' });
