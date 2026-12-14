import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyJobBundle } from '../shared/crypto.mjs';
import { WORKER_STATES, decodeTrainingResult } from '../shared/protocol.mjs';
import { detectSandboxCapabilities, runSandboxedWasiJob } from '../sandbox/runner.mjs';

export function computeUntilTomorrowMs(now = new Date()) {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  return Math.max(60 * 60 * 1000, tomorrow.getTime() - now.getTime());
}

/**
 * ComputeSupervisor orchestrates:
 *   - Consent enforcement (zero network / zero compute prior to consent)
 *   - Outbound-only HTTPS polling to J.A.R. Coordinator
 *   - Ed25519 signature verification before touching disk
 *   - Ephemeral single-folder OS-sandboxed WASI execution
 *   - Instant Stop Current Process & Postpone (with auto-resume timer)
 *   - Battery pause guardrails
 */
export class ComputeSupervisor extends EventEmitter {
  constructor({
    store,
    sandboxBaseDir,
    nodeExecutable = process.execPath,
    pollIntervalMs = 5000,
    onAutostartChange = null,
    fetchImpl = globalThis.fetch,
  }) {
    super();
    this.store = store;
    this.sandboxBaseDir = path.resolve(sandboxBaseDir);
    this.nodeExecutable = nodeExecutable;
    this.pollIntervalMs = pollIntervalMs;
    this.onAutostartChange = onAutostartChange;
    this.fetch = fetchImpl;
    this.sandboxInfo = detectSandboxCapabilities();

    fs.mkdirSync(this.sandboxBaseDir, { recursive: true, mode: 0o700 });

    this.state = WORKER_STATES.AWAITING_CONSENT;
    this.currentJob = null;
    this.activeAbort = null;
    this.lastError = null;
    this.onBattery = false;
    this.activityLog = [];
    this._loopTimer = null;
    this._postponeTimer = null;
    this._destroyed = false;
    this._inTick = false;

    this._restoreInitialState();
  }

  _log(level, message) {
    const entry = { ts: new Date().toISOString(), level, message };
    this.activityLog.unshift(entry);
    if (this.activityLog.length > 60) this.activityLog.length = 60;
    this.emit('state', this.getSnapshot());
  }

  _restoreInitialState() {
    const cfg = this.store.get();
    if (!cfg.consentAccepted) {
      this.state = WORKER_STATES.AWAITING_CONSENT;
      return;
    }
    if (cfg.stoppedByUser) {
      this.state = WORKER_STATES.STOPPED;
      return;
    }
    if (cfg.postponeUntil && cfg.postponeUntil > Date.now()) {
      this.state = WORKER_STATES.POSTPONED;
      this._schedulePostponeWakeup(cfg.postponeUntil);
      return;
    }
    if (cfg.postponeUntil && cfg.postponeUntil <= Date.now()) {
      this.store.update({ postponeUntil: null, postponeLabel: null });
    }
    this.state = WORKER_STATES.IDLE;
  }

  start() {
    const cfg = this.store.get();
    if (!cfg.consentAccepted) {
      this.state = WORKER_STATES.AWAITING_CONSENT;
      this.emit('state', this.getSnapshot());
      return;
    }
    if (this.state === WORKER_STATES.IDLE) {
      this._scheduleNextPoll(250);
    }
    this.emit('state', this.getSnapshot());
  }

  getSnapshot() {
    const cfg = this.store.get();
    return {
      state: this.state,
      consentAccepted: cfg.consentAccepted,
      consentAcceptedAt: cfg.consentAcceptedAt,
      autostartEnabled: cfg.autostartEnabled,
      coordinatorUrl: cfg.coordinatorUrl,
      trustedKeyFingerprint: cfg.trustedKeyFingerprint,
      workerId: cfg.workerId,
      cpuLimitPercent: cfg.cpuLimitPercent,
      pauseOnBattery: cfg.pauseOnBattery,
      onBattery: this.onBattery,
      postponeUntil: cfg.postponeUntil,
      postponeLabel: cfg.postponeLabel,
      completedJobs: cfg.completedJobs,
      totalComputeMs: cfg.totalComputeMs,
      sandboxBaseDir: this.sandboxBaseDir,
      sandboxInfo: this.sandboxInfo,
      currentJob: this.currentJob,
      lastError: this.lastError,
      activityLog: this.activityLog.slice(0, 25),
    };
  }

  acceptConsent({ autostart = true } = {}) {
    this.store.update({
      consentAccepted: true,
      consentAcceptedAt: new Date().toISOString(),
      autostartEnabled: Boolean(autostart),
      stoppedByUser: false,
      postponeUntil: null,
      postponeLabel: null,
    });
    if (this.onAutostartChange) {
      this.onAutostartChange(Boolean(autostart));
    }
    this.state = this.onBattery && this.store.get().pauseOnBattery
      ? WORKER_STATES.PAUSED_BATTERY
      : WORKER_STATES.IDLE;
    this.lastError = null;
    this._log('info', 'Consent accepted. Isolated compute worker enabled.');
    if (this.state === WORKER_STATES.IDLE) {
      this._scheduleNextPoll(150);
    }
    return this.getSnapshot();
  }

  async revokeConsent() {
    await this._abortActiveJob('consent_revoked');
    this._clearTimers();
    this.store.update({
      consentAccepted: false,
      consentAcceptedAt: null,
      autostartEnabled: false,
      stoppedByUser: false,
      postponeUntil: null,
      postponeLabel: null,
      workerToken: null,
    });
    if (this.onAutostartChange) {
      this.onAutostartChange(false);
    }
    this.state = WORKER_STATES.AWAITING_CONSENT;
    this._log('warn', 'Consent revoked. Autostart disabled and all compute halted.');
    return this.getSnapshot();
  }

  /**
   * Immediately terminates the running sandboxed compute process, wipes its
   * isolated folder, notifies the coordinator to re-queue the shard, and halts
   * work until the user clicks Resume.
   */
  async stopCurrentProcess() {
    const hadJob = Boolean(this.currentJob);
    this._clearTimers();
    await this._abortActiveJob('user_stopped');
    this.store.update({
      stoppedByUser: true,
      postponeUntil: null,
      postponeLabel: null,
    });
    this.state = WORKER_STATES.STOPPED;
    this._log(
      'warn',
      hadJob
        ? 'Stopped active compute process immediately and wiped sandbox.'
        : 'Compute paused by user.'
    );
    return this.getSnapshot();
  }

  /**
   * Immediately stops any active compute process and snoozes new jobs until
   * `durationMs` elapses, then automatically resumes.
   */
  async postpone(durationMs, label = null) {
    const ms = Math.max(60 * 1000, Number(durationMs) || 2 * 60 * 60 * 1000);
    const until = Date.now() + ms;
    this._clearTimers();
    await this._abortActiveJob('user_postponed');
    this.store.update({
      stoppedByUser: false,
      postponeUntil: until,
      postponeLabel: label || `${Math.round(ms / 60000)}m`,
    });
    this.state = WORKER_STATES.POSTPONED;
    this._schedulePostponeWakeup(until);
    this._log(
      'info',
      `Postponed compute until ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
    );
    return this.getSnapshot();
  }

  resume() {
    const cfg = this.store.get();
    if (!cfg.consentAccepted) return this.getSnapshot();
    this._clearTimers();
    this.store.update({
      stoppedByUser: false,
      postponeUntil: null,
      postponeLabel: null,
    });
    this.lastError = null;
    this.state = this.onBattery && cfg.pauseOnBattery
      ? WORKER_STATES.PAUSED_BATTERY
      : WORKER_STATES.IDLE;
    this._log('info', 'Resumed scientific compute.');
    if (this.state === WORKER_STATES.IDLE) {
      this._scheduleNextPoll(100);
    }
    return this.getSnapshot();
  }

  async setBatteryState(onBattery) {
    this.onBattery = Boolean(onBattery);
    const cfg = this.store.get();
    if (!cfg.consentAccepted) return;

    if (this.onBattery && cfg.pauseOnBattery) {
      if (this.state === WORKER_STATES.COMPUTING || this.state === WORKER_STATES.IDLE) {
        this._clearLoopTimer();
        await this._abortActiveJob('battery_power');
        this.state = WORKER_STATES.PAUSED_BATTERY;
        this._log('info', 'Paused automatically because laptop switched to battery power.');
      }
    } else if (!this.onBattery && this.state === WORKER_STATES.PAUSED_BATTERY) {
      this.state = WORKER_STATES.IDLE;
      this._log('info', 'AC power restored. Resuming compute.');
      this._scheduleNextPoll(250);
    }
  }

  updateSettings(patch) {
    const allowed = {};
    if (typeof patch.autostartEnabled === 'boolean') {
      allowed.autostartEnabled = patch.autostartEnabled;
      if (this.store.get().consentAccepted && this.onAutostartChange) {
        this.onAutostartChange(patch.autostartEnabled);
      }
    }
    if (typeof patch.pauseOnBattery === 'boolean') {
      allowed.pauseOnBattery = patch.pauseOnBattery;
    }
    if (typeof patch.cpuLimitPercent === 'number') {
      allowed.cpuLimitPercent = Math.max(10, Math.min(100, Math.round(patch.cpuLimitPercent)));
    }
    if (typeof patch.coordinatorUrl === 'string' && /^https?:\/\//i.test(patch.coordinatorUrl.trim())) {
      const cleaned = patch.coordinatorUrl.trim().replace(/\/+$/, '');
      if (cleaned !== this.store.get().coordinatorUrl) {
        allowed.coordinatorUrl = cleaned;
        allowed.workerId = null;
        allowed.workerToken = null;
      }
    }
    this.store.update(allowed);
    if (this.onBattery && allowed.pauseOnBattery === false && this.state === WORKER_STATES.PAUSED_BATTERY) {
      this.resume();
    } else if (this.onBattery && allowed.pauseOnBattery === true) {
      this.setBatteryState(true);
    } else {
      this.emit('state', this.getSnapshot());
    }
    return this.getSnapshot();
  }

  async _abortActiveJob(reason) {
    const jobToCancel = this.currentJob;
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.currentJob = null;

    if (jobToCancel) {
      const cfg = this.store.get();
      if (cfg.workerToken && cfg.coordinatorUrl) {
        try {
          await this.fetch(`${cfg.coordinatorUrl}/v1/jobs/${encodeURIComponent(jobToCancel.jobId)}/cancel`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.workerToken}`,
            },
            body: JSON.stringify({ reason }),
            signal: AbortSignal.timeout(4000),
          });
        } catch {
          // Best effort; coordinator lease TTL will also reclaim it automatically.
        }
      }
    }
  }

  _clearLoopTimer() {
    if (this._loopTimer) {
      clearTimeout(this._loopTimer);
      this._loopTimer = null;
    }
  }

  _clearTimers() {
    this._clearLoopTimer();
    if (this._postponeTimer) {
      clearTimeout(this._postponeTimer);
      this._postponeTimer = null;
    }
  }

  _schedulePostponeWakeup(untilMs) {
    if (this._postponeTimer) clearTimeout(this._postponeTimer);
    const delay = Math.max(250, untilMs - Date.now());
    this._postponeTimer = setTimeout(() => {
      if (this._destroyed) return;
      this.store.update({ postponeUntil: null, postponeLabel: null });
      if (this.state === WORKER_STATES.POSTPONED) {
        this._log('info', 'Postpone timer expired. Resuming compute.');
        this.resume();
      }
    }, delay);
  }

  _scheduleNextPoll(delayMs = this.pollIntervalMs) {
    this._clearLoopTimer();
    if (this._destroyed) return;
    if (this.state !== WORKER_STATES.IDLE && this.state !== WORKER_STATES.ERROR) return;
    this._loopTimer = setTimeout(() => this._tick(), delayMs);
  }

  async _ensureRegistered() {
    const cfg = this.store.get();
    if (cfg.workerToken && cfg.workerId) return cfg;

    const res = await this.fetch(`${cfg.coordinatorUrl}/v1/workers/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
        sandboxMode: this.sandboxInfo.osSandbox,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      throw new Error(`Registration failed (HTTP ${res.status})`);
    }
    const data = await res.json();
    // Enforce key pinning: warn/reject if coordinator key does not match pinned key unless local dev
    const isLocalDev = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(cfg.coordinatorUrl);
    const patch = {
      workerId: data.workerId,
      workerToken: data.token,
    };
    if (isLocalDev && data.publicKeyPem) {
      patch.trustedPublicKeyPem = data.publicKeyPem;
      patch.trustedKeyFingerprint = data.keyFingerprint;
      patch.allowCustomKey = true;
    }
    return this.store.update(patch);
  }

  async _tick() {
    if (this._destroyed || this._inTick) return;
    if (this.state !== WORKER_STATES.IDLE && this.state !== WORKER_STATES.ERROR) return;
    this._inTick = true;

    try {
      const cfg = await this._ensureRegistered();

      const leaseRes = await this.fetch(`${cfg.coordinatorUrl}/v1/jobs/lease`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.workerToken}`,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(15000),
      });

      if (leaseRes.status === 401) {
        // Coordinator restarted; re-register cleanly next tick
        this.store.update({ workerId: null, workerToken: null });
        this._scheduleNextPoll(500);
        return;
      }

      if (leaseRes.status === 204) {
        this.lastError = null;
        this.state = WORKER_STATES.IDLE;
        this.emit('state', this.getSnapshot());
        this._scheduleNextPoll(this.pollIntervalMs);
        return;
      }

      if (!leaseRes.ok) {
        throw new Error(`Lease failed (HTTP ${leaseRes.status})`);
      }

      const bundle = await leaseRes.json();
      const verified = verifyJobBundle(bundle, cfg.trustedPublicKeyPem);
      if (!verified.ok) {
        this._log('error', `Rejected unverified compute payload: ${verified.reason}`);
        this._scheduleNextPoll(this.pollIntervalMs * 2);
        return;
      }

      const { manifest, wasmBytes, inputBytes } = verified;
      this.currentJob = {
        jobId: manifest.jobId,
        campaignName: manifest.campaignName,
        round: manifest.round,
        chunkIndex: manifest.chunkIndex,
        totalChunksInRound: manifest.totalChunksInRound,
        startedAt: Date.now(),
      };
      this.state = WORKER_STATES.COMPUTING;
      this.lastError = null;
      this.activeAbort = new AbortController();
      this._log(
        'info',
        `Verified Ed25519 job ${manifest.jobId.slice(0, 12)} (Round ${manifest.round}, shard ${manifest.chunkIndex + 1}/${manifest.totalChunksInRound}).`
      );

      // Periodic heartbeat while job is running
      const hbInterval = setInterval(() => {
        this.fetch(`${cfg.coordinatorUrl}/v1/jobs/${encodeURIComponent(manifest.jobId)}/heartbeat`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${cfg.workerToken}` },
          signal: AbortSignal.timeout(4000),
        }).catch(() => {});
      }, 30000);

      let run;
      try {
        run = await runSandboxedWasiJob({
          sandboxBaseDir: this.sandboxBaseDir,
          wasmBytes,
          inputBytes,
          cpuPercent: cfg.cpuLimitPercent,
          memLimitMb: manifest.maxMemMb || 512,
          timeoutMs: manifest.timeoutMs || 180000,
          signal: this.activeAbort.signal,
          nodeExecutable: this.nodeExecutable,
        });
      } finally {
        clearInterval(hbInterval);
        this.activeAbort = null;
      }

      const metrics = decodeTrainingResult(run.resultBytes);

      const submitRes = await this.fetch(
        `${cfg.coordinatorUrl}/v1/jobs/${encodeURIComponent(manifest.jobId)}/result`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.workerToken}`,
          },
          body: JSON.stringify({
            resultBase64: run.resultBytes.toString('base64'),
            durationMs: run.durationMs,
            sandboxMode: run.sandboxMode,
          }),
          signal: AbortSignal.timeout(15000),
        }
      );

      if (!submitRes.ok) {
        throw new Error(`Result upload rejected (HTTP ${submitRes.status})`);
      }

      this.currentJob = null;
      this.store.update({
        completedJobs: cfg.completedJobs + 1,
        totalComputeMs: cfg.totalComputeMs + run.durationMs,
      });
      this.state = WORKER_STATES.IDLE;
      this._log(
        'success',
        `Completed shard in ${(run.durationMs / 1000).toFixed(2)}s (${run.sandboxMode}): loss ${metrics.initialLoss.toFixed(3)} → ${metrics.finalLoss.toFixed(3)}, acc ${(metrics.finalAccuracy * 100).toFixed(0)}%.`
      );
      this._scheduleNextPoll(800);
    } catch (err) {
      this.currentJob = null;
      if (err?.code === 'ABORTED') {
        // User stopped / postponed / battery paused — state already transitioned
        return;
      }
      this.lastError = err.message || String(err);
      if (this.state === WORKER_STATES.COMPUTING || this.state === WORKER_STATES.IDLE) {
        this.state = WORKER_STATES.ERROR;
        this._log('warn', `Coordinator unreachable or job error: ${this.lastError}`);
        this._scheduleNextPoll(Math.min(30000, this.pollIntervalMs * 2));
      }
    } finally {
      this._inTick = false;
    }
  }

  async destroy() {
    this._destroyed = true;
    this._clearTimers();
    await this._abortActiveJob('app_quit');
  }
}
