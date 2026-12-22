import { createPublicKey, verify } from 'node:crypto';

export const releasePublicKey = 'MCowBQYDK2VwAyEANILtDwGYMbuYvctfSyjwkhCF9I6zJAHhA1vtGdfJIPo=';
export const updateIntervalMs = 30 * 60 * 1000;
export const releases = 'https://github.com/JAR-medical/jar-compute/releases';
export const targets = {
  'darwin-arm64': 'JAR-Auris-macOS-arm64.zip',
  'darwin-x64': 'JAR-Auris-macOS-x64.zip',
  'win32-x64': 'JAR-Auris-Windows-x64.exe',
  'linux-arm64': 'JAR-Auris-Linux-arm64.AppImage',
  'linux-x64': 'JAR-Auris-Linux-x86_64.AppImage',
  'deb-arm64': 'JAR-Auris-Linux-arm64.deb',
  'deb-x64': 'JAR-Auris-Linux-amd64.deb',
};

/** Installed versions before 1.8.1 only accept files with the old name, so each release offers both. */
export const legacyName = (name) => name.replace(/^JAR-Auris-/, 'JAR-Compute-');

export function updateKey(base64) {
  const key = createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 update key');
  return key;
}

export function readUpdate({ payload, signature }, key, target, diskImage = false) {
  if (typeof payload !== 'string' || typeof signature !== 'string' ||
      !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))) {
    throw new Error('Untrusted release manifest');
  }
  const { repository, version, files } = JSON.parse(payload);
  if (repository !== releases || !Object.hasOwn(targets, target) ||
      typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Invalid release target');
  }
  if (diskImage && !target.startsWith('darwin-')) throw new Error('Invalid disk image target');
  const name = diskImage ? targets[target].replace(/\.zip$/, '.dmg') : targets[target];
  const { sha512, size } = files[name];
  if (typeof sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(sha512) ||
      !Number.isSafeInteger(size) || size <= 0) throw new Error('Invalid release file');
  const url = releases + '/download/v' + version + '/' + name;
  return { version, path: url, sha512, files: [{ url, sha512, size }] };
}
