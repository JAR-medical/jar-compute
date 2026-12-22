import fs from 'node:fs';
import path from 'node:path';
import { PINNED_KEY_FINGERPRINT, PINNED_PUBLIC_KEY_PEM } from '../shared/trusted-public-key.mjs';

export const PRODUCTION_COORDINATOR = 'https://jar-compute.34.185.152.115.sslip.io';

export const DEFAULT_COORDINATOR_URL = process.env.JAR_COMPUTE_URL || PRODUCTION_COORDINATOR;

export function createDefaultConfig() {
  return {
    consentAccepted: false,
    consentVersion: '1.0',
    consentAcceptedAt: null,
    autostartEnabled: true,
    coordinatorUrl: DEFAULT_COORDINATOR_URL,
    trustedPublicKeyPem: PINNED_PUBLIC_KEY_PEM,
    trustedKeyFingerprint: PINNED_KEY_FINGERPRINT,
    workerId: null,
    workerToken: null,
    workerExpiresAt: null,
    accountEmail: null,
    authProvider: null,
    cpuLimitPercent: 50,
    pauseOnBattery: true,
    allowTraining: true,
    allowTranscription: false,
    stoppedByUser: false,
    postponeUntil: null,
    postponeLabel: null,
    completedJobs: 0,
    completedTranscriptions: 0,
    totalComputeMs: 0,
    totalTranscribedSeconds: 0,
  };
}

export class ConfigStore {
  constructor(userDataDir, { desktop = false } = {}) {
    this.desktop = desktop;
    this.dir = path.resolve(userDataDir);
    this.filePath = path.join(this.dir, 'config.json');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.data = this._load();
    if (desktop) {
      this.sessionDefaults = {
        workerToken: null, workerId: null, workerExpiresAt: null, accountEmail: null, authProvider: null,
      };
      this.update({
        ...this.sessionDefaults,
        coordinatorUrl: PRODUCTION_COORDINATOR,
        allowCustomKey: false,
        trustedPublicKeyPem: PINNED_PUBLIC_KEY_PEM,
        trustedKeyFingerprint: PINNED_KEY_FINGERPRINT,
      });
    }
  }

  _load() {
    const defaults = createDefaultConfig();
    if (!fs.existsSync(this.filePath)) return defaults;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return {
        ...defaults,
        ...parsed,
        // Always keep pinned public key up to date unless explicitly overridden in dev
        trustedPublicKeyPem: parsed.allowCustomKey ? parsed.trustedPublicKeyPem : defaults.trustedPublicKeyPem,
        trustedKeyFingerprint: parsed.allowCustomKey ? parsed.trustedKeyFingerprint : defaults.trustedKeyFingerprint,
      };
    } catch {
      return defaults;
    }
  }

  get() {
    return { ...this.data };
  }

  update(patch) {
    this.data = { ...this.data, ...patch };
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...this.data, ...this.sessionDefaults }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
    return this.get();
  }
}
