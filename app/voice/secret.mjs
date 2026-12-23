import fs from 'node:fs';
import path from 'node:path';

const PLAIN_PREFIX = 'plain:';

/** Keeps a secret, such as the API key, on disk (encrypted via DPAPI/libsecret on Windows/Linux, user-private file on macOS). */
export class SecretFile {
  constructor(dir, safeStorage, platform = process.platform, name = 'api-key.bin') {
    this.file = path.join(dir, name);
    this.safeStorage = safeStorage;
    this.platform = platform;
    this.value = '';
    this.persistent = false; // without persistent storage the key only lasts until the app quits
  }

  async load() {
    try {
      if (this.platform === 'darwin') {
        this.persistent = true;
        if (!fs.existsSync(this.file)) return;
        const raw = fs.readFileSync(this.file, 'utf8');
        this.value = raw.startsWith(PLAIN_PREFIX) ? raw.slice(PLAIN_PREFIX.length) : '';
        return;
      }
      // "basic_text" is Chromium's fallback with a publicly known password, so it protects nothing.
      this.persistent = await this.safeStorage.isAsyncEncryptionAvailable()
        && !(this.platform === 'linux' && this.safeStorage.getSelectedStorageBackend() === 'basic_text');
      if (!this.persistent || !fs.existsSync(this.file)) return;
      const { result, shouldReEncrypt } = await this.safeStorage.decryptStringAsync(fs.readFileSync(this.file));
      this.value = result;
      if (shouldReEncrypt) await this.set(result);
    } catch {
      this.value = ''; // keychain access denied or replaced: the user signs in again
    }
  }

  get() { return this.value; }

  async set(value) {
    this.value = value;
    if (!value) return fs.rmSync(this.file, { force: true });
    if (!this.persistent) return undefined;
    if (this.platform === 'darwin') {
      fs.writeFileSync(this.file, `${PLAIN_PREFIX}${value}`, { mode: 0o600 });
      return undefined;
    }
    const encrypted = await this.safeStorage.encryptStringAsync(value);
    if (this.value === value) fs.writeFileSync(this.file, encrypted, { mode: 0o600 });
    return undefined;
  }
}
