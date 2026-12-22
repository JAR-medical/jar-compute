import fs from 'node:fs';
import path from 'node:path';

/** Keeps the API key encrypted with the system keychain (Keychain, DPAPI, libsecret or KWallet). */
export class SecretFile {
  constructor(dir, safeStorage, platform = process.platform) {
    this.file = path.join(dir, 'api-key.bin');
    this.safeStorage = safeStorage;
    this.platform = platform;
    this.value = '';
    this.persistent = false; // without a keychain the key only lasts until the app quits
  }

  async load() {
    try {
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
    const encrypted = await this.safeStorage.encryptStringAsync(value);
    if (this.value === value) fs.writeFileSync(this.file, encrypted, { mode: 0o600 });
    return undefined;
  }
}
