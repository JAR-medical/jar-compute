import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseCoordinatorUrl } from '../shared/coordinator-url.mjs';
import { PINNED_KEY_FINGERPRINT, PINNED_PUBLIC_KEY_PEM } from '../shared/trusted-public-key.mjs';
import {
  BINARY_JOB_MIME,
  decodeBinaryJobBundle,
  verifyJobBundle,
} from '../shared/crypto.mjs';
import { WORKER_STATES, decodeTrainingResult } from '../shared/protocol.mjs';
import {
  DEFAULT_SUPABASE_PUBLISHABLE_KEY,
  DEFAULT_SUPABASE_URL,
  signInWithSupabasePassword,
  signOutSupabaseSession,
} from '../shared/supabase-auth.mjs';
import {
  detectSandboxCapabilities,
  detectTranscriptionCapabilities,
  runSandboxedTranscriptionJob,
  runSandboxedWasiJob,
} from '../shared/sandbox-runner.mjs';

export function computeUntilTomorrowMs(now = new Date()) {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(8, 0, 0, 0);
  return Math.max(60 * 60 * 1000, tomorrow.getTime() - now.getTime());
}

/**
 * ComputeSupervisor orchestrates:
 *   - Consent enforcement (zero network / zero compute prior to consent)
 *   - Outbound-only HTTPS polling to J.A.R. Coordinator with ultra-low-power
 *     adaptive standby backoff when no research project is currently running
 *   - Ed25519 signature verification before touching disk
 *   - Ephemeral single-folder OS-sandboxed WASI execution with live PID tracking
 *   - Instant Stop Current Process & Pause (4h / 12h / custom hours / auto-resume)
 *   - Battery pause guardrails
 */
export class ComputeSupervisor extends EventEmitter {
  constructor({
    store,
    sandboxBaseDir,
    nodeExecutable = process.execPath,
    pollIntervalMs = 5000,
    maxStandbyPollMs = 60000,
    longPollWaitMs = 20000,
    onAutostartChange = null,
    fetchImpl = globalThis.fetch,
    managedWorkerKey = '',
    modelsDir = null,
    openSignInUrl = null,
    supabaseUrl = process.env.JAR_SUPABASE_URL || DEFAULT_SUPABASE_URL,
    supabasePublishableKey = process.env.JAR_SUPABASE_PUBLISHABLE_KEY || DEFAULT_SUPABASE_PUBLISHABLE_KEY,
    deviceLabel = process.env.JAR_DEVICE_LABEL || null,
  }) {
    super();
    this.store = store;
    this.sandboxBaseDir = path.resolve(sandboxBaseDir);
    this.modelsDir = modelsDir;
    this.nodeExecutable = nodeExecutable;
    this.pollIntervalMs = pollIntervalMs;
    this.maxStandbyPollMs = Math.max(pollIntervalMs, maxStandbyPollMs);
    this.longPollWaitMs = longPollWaitMs;
    this.onAutostartChange = onAutostartChange;
    this.fetch = fetchImpl;
    this.managedWorkerKey = managedWorkerKey;
    this.openSignInUrl = openSignInUrl;
    this.supabaseUrl = supabaseUrl;
    this.supabasePublishableKey = supabasePublishableKey;
    this.signInAttempt = null;
    this.signInProvider = null;
    this.signInError = null;
    this.deviceLabel = deviceLabel;
    this.sandboxInfo = detectSandboxCapabilities();
    this.transcriptionInfo = managedWorkerKey && modelsDir
      ? detectTranscriptionCapabilities(modelsDir)
      : null;
    if (openSignInUrl && store.get().workerToken && !(store.get().workerExpiresAt > Date.now())) {
      store.update({
        workerId: null,
        workerToken: null,
        workerExpiresAt: null,
        accountEmail: null,
        authProvider: null,
      });
    }

    fs.mkdirSync(this.sandboxBaseDir, { recursive: true, mode: 0o700 });

    this.state = WORKER_STATES.AWAITING_CONSENT;
    this.standbyReason = 'no_active_project'; // 'no_active_project' | 'coordinator_offline' | null
    this.currentJob = null;
    this.lastJobSummary = null;
    this.activeWorkerPid = null;
    this.activeAbort = null;
    this.lastError = null;
    this.onBattery = false;
    this.activityLog = [];
    this._idleBackoffSteps = 0;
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
    if (this.store.desktop && !(cfg.workerToken && cfg.workerExpiresAt > Date.now())) {
      return {
        state: this.state, consentAccepted: cfg.consentAccepted, signedIn: false,
        sandboxInfo: this.sandboxInfo, signingIn: Boolean(this.signInAttempt),
        signInProvider: this.signInProvider, signInError: this.signInError,
      };
    }
    return {
      state: this.state,
      standbyReason: this.standbyReason,
      consentAccepted: cfg.consentAccepted,
      consentAcceptedAt: cfg.consentAcceptedAt,
      autostartEnabled: cfg.autostartEnabled,
      coordinatorUrl: cfg.coordinatorUrl,
      trustedKeyFingerprint: cfg.trustedKeyFingerprint,
      workerId: cfg.workerId,
      accountEmail: cfg.accountEmail || null,
      authProvider: cfg.authProvider || null,
      signedIn: Boolean(cfg.workerToken && cfg.workerExpiresAt > Date.now()),
      signingIn: Boolean(this.signInAttempt),
      signInProvider: this.signInProvider,
      signInError: this.signInError,
      cpuLimitPercent: cfg.cpuLimitPercent,
      pauseOnBattery: cfg.pauseOnBattery,
      allowTraining: cfg.allowTraining !== false,
      allowTranscription: Boolean(this.transcriptionInfo?.ready),
      transcriptionInfo: this.transcriptionInfo,
      onBattery: this.onBattery,
      postponeUntil: cfg.postponeUntil,
      postponeLabel: cfg.postponeLabel,
      completedJobs: cfg.completedJobs,
      completedTranscriptions: cfg.completedTranscriptions || 0,
      totalComputeMs: cfg.totalComputeMs,
      totalTranscribedSeconds: cfg.totalTranscribedSeconds || 0,
      sandboxBaseDir: this.sandboxBaseDir,
      sandboxInfo: this.sandboxInfo,
      currentJob: this.currentJob,
      lastJobSummary: this.lastJobSummary,
      activeWorkerPid: this.activeWorkerPid,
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
    this._idleBackoffSteps = 0;
    this.state =
      this.onBattery && this.store.get().pauseOnBattery
        ? WORKER_STATES.PAUSED_BATTERY
        : WORKER_STATES.IDLE;
    this.lastError = null;
    this._log('info', 'Consent accepted. Isolated compute worker enabled (low-power standby until a project starts).');
    if (this.state === WORKER_STATES.IDLE) {
      this._scheduleNextPoll(150);
    }
    return this.getSnapshot();
  }

  async revokeConsent() {
    this._clearTimers();
    this.state = WORKER_STATES.AWAITING_CONSENT;
    await this.signOut();
    this.store.update({
      consentAccepted: false,
      consentAcceptedAt: null,
      autostartEnabled: false,
      stoppedByUser: false,
      postponeUntil: null,
      postponeLabel: null,
      workerId: null,
      workerToken: null,
      workerExpiresAt: null,
      accountEmail: null,
      authProvider: null,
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
        : 'Compute stopped by user.'
    );
    return this.getSnapshot();
  }

  /**
   * Immediately stops any active compute process and pauses new jobs until
   * `durationMs` elapses, then automatically resumes.
   */
  async postpone(durationMs, label = null) {
    const ms = Math.max(60 * 1000, Math.min(7 * 24 * 60 * 60 * 1000, Number(durationMs) || 4 * 60 * 60 * 1000));
    const until = Date.now() + ms;
    this._clearTimers();
    await this._abortActiveJob('user_postponed');
    const hoursRounded = Math.round((ms / (60 * 60 * 1000)) * 10) / 10;
    const prettyLabel = label || (ms >= 60 * 60 * 1000 ? `${hoursRounded}h` : `${Math.round(ms / 60000)}m`);
    this.store.update({
      stoppedByUser: false,
      postponeUntil: until,
      postponeLabel: prettyLabel,
    });
    this.state = WORKER_STATES.POSTPONED;
    this._schedulePostponeWakeup(until);
    this._log(
      'info',
      `Paused compute for ${prettyLabel} (resumes automatically at ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}).`
    );
    return this.getSnapshot();
  }

  async postponeHours(hours) {
    const clamped = Math.max(0.25, Math.min(168, Number(hours) || 4));
    const label = Number.isInteger(clamped) ? `${clamped}h` : `${clamped.toFixed(1)}h`;
    return this.postpone(clamped * 60 * 60 * 1000, label);
  }

  resume() {
    const cfg = this.store.get();
    if (!cfg.consentAccepted) return this.getSnapshot();
    this._clearTimers();
    this._idleBackoffSteps = 0;
    this.store.update({
      stoppedByUser: false,
      postponeUntil: null,
      postponeLabel: null,
    });
    this.lastError = null;
    this.state =
      this.onBattery && cfg.pauseOnBattery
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
        this._log('info', 'Paused automatically because device switched to battery power.');
      }
    } else if (!this.onBattery && this.state === WORKER_STATES.PAUSED_BATTERY) {
      this._idleBackoffSteps = 0;
      this.state = WORKER_STATES.IDLE;
      this._log('info', 'AC power restored. Resuming compute.');
      this._scheduleNextPoll(250);
    }
  }

  updateSettings(patch) {
    const allowed = {};
    let endpointChanged = false;
    if (typeof patch.autostartEnabled === 'boolean') {
      allowed.autostartEnabled = patch.autostartEnabled;
      if (this.store.get().consentAccepted && this.onAutostartChange) {
        this.onAutostartChange(patch.autostartEnabled);
      }
    }
    if (typeof patch.pauseOnBattery === 'boolean') {
      allowed.pauseOnBattery = patch.pauseOnBattery;
    }
    if (typeof patch.allowTraining === 'boolean') {
      allowed.allowTraining = patch.allowTraining;
    }
    if (typeof patch.cpuLimitPercent === 'number') {
      allowed.cpuLimitPercent = Math.max(10, Math.min(100, Math.round(patch.cpuLimitPercent)));
    }
    if (!this.store.desktop && typeof patch.coordinatorUrl === 'string') {
      const cleaned = parseCoordinatorUrl(patch.coordinatorUrl.trim());
      if (cleaned !== this.store.get().coordinatorUrl) {
        this.signInAttempt?.abort();
        this.signInError = null;
        const oldConfig = this.store.get();
        void this._abortActiveJob('coordinator_changed').then(() => this._endWorkerSession(oldConfig));
        allowed.coordinatorUrl = cleaned;
        allowed.workerId = null;
        allowed.workerToken = null;
        allowed.workerExpiresAt = null;
        allowed.accountEmail = null;
        allowed.authProvider = null;
        allowed.allowCustomKey = false;
        allowed.trustedPublicKeyPem = PINNED_PUBLIC_KEY_PEM;
        allowed.trustedKeyFingerprint = PINNED_KEY_FINGERPRINT;
        endpointChanged = true;
      }
    }
    this.store.update(allowed);
    if (endpointChanged && this.state === WORKER_STATES.COMPUTING) this.state = WORKER_STATES.IDLE;
    if (endpointChanged && this.state === WORKER_STATES.IDLE) {
      this._idleBackoffSteps = 0;
      this._scheduleNextPoll(150);
    }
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
    this.activeWorkerPid = null;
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
        } catch {}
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

  _nextStandbyDelayMs() {
    // Smooth low-power backoff when no research project is active:
    // pollInterval -> 2x -> 4x -> capped at maxStandbyPollMs (default 60s)
    const factor = Math.min(12, Math.pow(2, this._idleBackoffSteps));
    this._idleBackoffSteps = Math.min(4, this._idleBackoffSteps + 1);
    return Math.min(this.maxStandbyPollMs, this.pollIntervalMs * factor);
  }

  _schedulePostponeWakeup(untilMs) {
    if (this._postponeTimer) clearTimeout(this._postponeTimer);
    const delay = Math.max(250, untilMs - Date.now());
    this._postponeTimer = setTimeout(() => {
      if (this._destroyed) return;
      this.store.update({ postponeUntil: null, postponeLabel: null });
      if (this.state === WORKER_STATES.POSTPONED) {
        this._log('info', 'Pause timer finished. Resuming compute.');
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

  _getCapabilities(cfg) {
    return {
      training: cfg.allowTraining !== false,
      transcription: cfg.allowTranscription !== false && Boolean(this.transcriptionInfo?.ready),
      whisperModel: this.transcriptionInfo?.cachedModels?.[0] || '',
      whisperAccel: this.transcriptionInfo?.whisperAccel || '',
      binaryLease: true,
    };
  }

  async signIn() {
    const cfg = this.store.get();
    if (!this.openSignInUrl || !cfg.consentAccepted || this.signInAttempt || this.getSnapshot().signedIn) {
      return this.getSnapshot();
    }
    const attempt = new AbortController();
    this.signInAttempt = attempt;
    this.signInProvider = 'office.jar-medical.tech';
    this.signInError = null;
    this.emit('state', this.getSnapshot());
    try {
      const coordinatorUrl = parseCoordinatorUrl(cfg.coordinatorUrl);
      const res = await this.fetch(`${coordinatorUrl}/v1/workers/login`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([attempt.signal, AbortSignal.timeout(12000)]),
      });
      if (!res.ok) throw new Error(`Could not start JAR Medical sign-in (HTTP ${res.status}).`);
      const { loginUrl, flowId, expiresAt } = await res.json();
      if (typeof flowId !== 'string' || !Number.isFinite(expiresAt)) {
        throw new Error('Invalid sign-in response from the coordinator.');
      }
      attempt.signal.throwIfAborted();
      await this.openSignInUrl(loginUrl);
      const deadline = Math.min(expiresAt, Date.now() + 10 * 60_000);
      while (Date.now() < deadline) {
        const registered = await this._registerWorker(coordinatorUrl, { loginFlowId: flowId }, attempt.signal);
        if (registered) {
          this.standbyReason = 'no_active_project';
          this.lastError = null;
          this._log('info', `Signed in with office.jar-medical.tech${registered.accountEmail ? ` (${registered.accountEmail})` : ''}.`);
          this._scheduleNextPoll(100);
          return this.getSnapshot();
        }
        await delay(3500, null, { signal: attempt.signal });
      }
      throw new Error('JAR Medical sign-in expired. Start again.');
    } catch (error) {
      if (!attempt.signal.aborted) this.signInError = error.message;
    } finally {
      this.signInAttempt = null;
      this.signInProvider = null;
      this.emit('state', this.getSnapshot());
    }
    return this.getSnapshot();
  }

  async signInWithSupabase({ email, password } = {}) {
    const cfg = this.store.get();
    if (!cfg.consentAccepted || this.signInAttempt || this.getSnapshot().signedIn) {
      return this.getSnapshot();
    }
    const attempt = new AbortController();
    this.signInAttempt = attempt;
    this.signInProvider = 'jar-medical.tech';
    this.signInError = null;
    this.emit('state', this.getSnapshot());
    let supabaseAccessToken = '';
    try {
      const coordinatorUrl = parseCoordinatorUrl(cfg.coordinatorUrl);
      const session = await signInWithSupabasePassword({
        email,
        password,
        supabaseUrl: this.supabaseUrl,
        publishableKey: this.supabasePublishableKey,
        fetchImpl: this.fetch,
        signal: attempt.signal,
      });
      supabaseAccessToken = session.accessToken;
      attempt.signal.throwIfAborted();

      const registered = await this._registerWorker(
        coordinatorUrl,
        { supabaseAccessToken },
        attempt.signal
      );
      if (registered) {
        this.standbyReason = 'no_active_project';
        this.lastError = null;
        this._log('info', `Signed in with jar-medical.tech${registered.accountEmail ? ` (${registered.accountEmail})` : ''}.`);
        this._scheduleNextPoll(100);
      }
    } catch (error) {
      if (!attempt.signal.aborted) this.signInError = error.message;
    } finally {
      if (supabaseAccessToken) {
        await signOutSupabaseSession({
          accessToken: supabaseAccessToken,
          supabaseUrl: this.supabaseUrl,
          publishableKey: this.supabasePublishableKey,
          fetchImpl: this.fetch,
        });
      }
      this.signInAttempt = null;
      this.signInProvider = null;
      this.emit('state', this.getSnapshot());
    }
    return this.getSnapshot();
  }

  async _endWorkerSession(cfg) {
    if (!cfg.workerToken) return;
    try {
      await this.fetch(`${parseCoordinatorUrl(cfg.coordinatorUrl)}/v1/workers/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.workerToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });
    } catch {}
  }

  async signOut() {
    this.signInAttempt?.abort();
    this.signInProvider = null;
    this.signInError = null;
    const cfg = this.store.get();
    const cancelled = this._abortActiveJob('signed_out');
    if (this.store.desktop) {
      this.activityLog = [];
      this.lastJobSummary = null;
      this.lastError = null;
    }
    this.store.update({
      workerId: null,
      workerToken: null,
      workerExpiresAt: null,
      accountEmail: null,
      authProvider: null,
    });
    if (this.state === WORKER_STATES.COMPUTING) this.state = WORKER_STATES.IDLE;
    this.emit('state', this.getSnapshot());
    await cancelled;
    await this._endWorkerSession(cfg);
    return this.getSnapshot();
  }

  async _registerWorker(coordinatorUrl, auth = {}, signal) {
    const cfg = this.store.get();
    const authOpts = typeof auth === 'string' ? { loginFlowId: auth } : (auth || {});
    const response = await this.fetch(`${coordinatorUrl}/v1/workers/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.managedWorkerKey ? { Authorization: `Bearer ${this.managedWorkerKey}` } : {}),
      },
      body: JSON.stringify({
        ...(authOpts.loginFlowId ? { loginFlowId: authOpts.loginFlowId } : {}),
        ...(authOpts.supabaseAccessToken ? { supabaseAccessToken: authOpts.supabaseAccessToken } : {}),
        deviceLabel: this.deviceLabel,
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
        totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
        sandboxMode: this.sandboxInfo.osSandbox,
        appVersion: '1.5.0',
        capabilities: this._getCapabilities(cfg),
      }),
      redirect: 'error',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
        : AbortSignal.timeout(10000),
    });
    if (response.status === 202) return null;
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || `Registration failed (HTTP ${response.status})`);
    }
    const data = await response.json();
    if (!data.workerId || !data.token || !Number.isFinite(data.expiresAt)) {
      throw new Error('Invalid worker session response from the coordinator.');
    }
    const current = this.store.get();
    if (signal?.aborted || this._destroyed || !current.consentAccepted ||
        current.coordinatorUrl !== cfg.coordinatorUrl) {
      void this._endWorkerSession({ coordinatorUrl, workerToken: data.token });
      return null;
    }
    const patch = {
      workerId: data.workerId,
      workerToken: data.token,
      workerExpiresAt: data.expiresAt,
      accountEmail: data.accountEmail || null,
      authProvider: data.authProvider || null,
      allowCustomKey: false,
      trustedPublicKeyPem: PINNED_PUBLIC_KEY_PEM,
      trustedKeyFingerprint: PINNED_KEY_FINGERPRINT,
    };
    if (!this.managedWorkerKey && coordinatorUrl.startsWith('http:') && data.publicKeyPem) {
      patch.trustedPublicKeyPem = data.publicKeyPem;
      patch.trustedKeyFingerprint = data.keyFingerprint;
      patch.allowCustomKey = true;
    }
    return this.store.update(patch);
  }

  async _ensureRegistered() {
    const cfg = this.store.get();
    const coordinatorUrl = parseCoordinatorUrl(cfg.coordinatorUrl);
    if (cfg.workerToken && cfg.workerId && cfg.workerExpiresAt > Date.now()) return cfg;
    if (cfg.workerId || cfg.workerToken) {
      this.store.update({
        workerId: null,
        workerToken: null,
        workerExpiresAt: null,
        accountEmail: null,
        authProvider: null,
      });
      this.emit('state', this.getSnapshot());
    }
    if (this.openSignInUrl) return null;
    return this._registerWorker(coordinatorUrl);
  }

  async _tick() {
    if (this._destroyed || this._inTick) return;
    if (this.state !== WORKER_STATES.IDLE && this.state !== WORKER_STATES.ERROR) return;
    this._inTick = true;
    const startingToken = this.store.get().workerToken;

    try {
      const cfg = await this._ensureRegistered();
      if (!cfg || this._destroyed || ![WORKER_STATES.IDLE, WORKER_STATES.ERROR].includes(this.state)) return;
      const capabilities = this._getCapabilities(cfg);
      const waitMs = capabilities.transcription ? this.longPollWaitMs : 0;

      const leaseRes = await this.fetch(`${cfg.coordinatorUrl}/v1/jobs/lease`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: `${BINARY_JOB_MIME}, application/json`,
          Authorization: `Bearer ${cfg.workerToken}`,
        },
        body: JSON.stringify({ capabilities, gpuName: this.transcriptionInfo?.gpuName || null, waitMs }),
        redirect: 'error',
        signal: AbortSignal.timeout(waitMs + 15000),
      });

      if (this.store.get().workerToken !== cfg.workerToken || this._destroyed) return;
      if (leaseRes.status === 401) {
        this.store.update({
          workerId: null,
          workerToken: null,
          workerExpiresAt: null,
          accountEmail: null,
          authProvider: null,
        });
        this.emit('state', this.getSnapshot());
        if (!this.openSignInUrl) this._scheduleNextPoll(500);
        return;
      }
      if (this.state !== WORKER_STATES.IDLE) return;

      if (leaseRes.status === 204) {
        // Long-polling transcription workers already slept on the server for `waitMs`;
        // re-enter immediately so there is zero blind gap where requests stall or fall back.
        const wasComputing = this.standbyReason !== 'no_active_project';
        this.lastError = null;
        this.standbyReason = 'no_active_project';
        this.state = WORKER_STATES.IDLE;
        if (wasComputing) {
          this._log('info', 'No active research project right now. Entering low-power standby.');
        } else {
          this.emit('state', this.getSnapshot());
        }
        this._scheduleNextPoll(waitMs > 0 ? 25 : this._nextStandbyDelayMs());
        return;
      }

      if (!leaseRes.ok) {
        throw new Error(`Lease failed (HTTP ${leaseRes.status})`);
      }

      const contentType = String(leaseRes.headers.get('content-type') || '');
      const bundle = contentType.startsWith(BINARY_JOB_MIME)
        ? decodeBinaryJobBundle(Buffer.from(await leaseRes.arrayBuffer()))
        : await leaseRes.json();
      if (this._destroyed || this.state !== WORKER_STATES.IDLE ||
          this.store.get().workerToken !== cfg.workerToken) return;
      const trustedKey = !this.managedWorkerKey && parseCoordinatorUrl(cfg.coordinatorUrl).startsWith('http:')
        ? cfg.trustedPublicKeyPem
        : PINNED_PUBLIC_KEY_PEM;
      const verified = verifyJobBundle(bundle, trustedKey);
      if (!verified.ok) {
        this._log('error', `Rejected unverified compute payload: ${verified.reason}`);
        this._scheduleNextPoll(this._nextStandbyDelayMs());
        return;
      }

      this._idleBackoffSteps = 0;
      this.standbyReason = null;

      if (verified.jobType === 'transcribe') {
        if (!this.managedWorkerKey || !capabilities.transcription) {
          throw new Error('Transcription jobs require an enrolled Ubuntu VM with a provisioned model.');
        }
        const { manifest, audioBytes } = verified;
        this.currentJob = {
          jobId: manifest.jobId,
          jobType: 'transcribe',
          campaignId: 'live-transcription',
          campaignName: manifest.campaignName || 'Live Medical Transcription',
          campaignDescription: `${manifest.filename || 'audio'} (${manifest.whisperModel || 'whisper'})`,
          round: 1,
          totalRounds: 1,
          chunkIndex: 0,
          totalChunksInRound: 1,
          maxMemMb: manifest.maxMemMb || 2048,
          startedAt: Date.now(),
        };
        this.state = WORKER_STATES.COMPUTING;
        this.lastError = null;
        this.activeAbort = new AbortController();
        this._log('info', `Verified Ed25519 transcription job ${manifest.jobId.slice(0, 12)}.`);

        const hbInterval = setInterval(() => {
          this.fetch(`${cfg.coordinatorUrl}/v1/jobs/${encodeURIComponent(manifest.jobId)}/heartbeat`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${cfg.workerToken}` },
            signal: AbortSignal.timeout(4000),
          }).catch(() => {});
        }, 15000);

        let txOut;
        try {
          txOut = await runSandboxedTranscriptionJob({
            sandboxBaseDir: this.sandboxBaseDir,
            modelsDir: this.modelsDir,
            audioBytes,
            language: manifest.language,
            prompt: manifest.prompt,
            temperature: manifest.temperature,
            whisperModel: manifest.whisperModel,
            cpuPercent: cfg.cpuLimitPercent,
            timeoutMs: manifest.timeoutMs || 60000,
            signal: this.activeAbort.signal,
            onSpawn: (pid) => {
              this.activeWorkerPid = pid;
              this.emit('state', this.getSnapshot());
            },
          });
        } catch (error) {
          if (error.code !== 'ABORTED') await this._abortActiveJob('transcription_failed');
          throw error;
        } finally {
          clearInterval(hbInterval);
          this.activeAbort = null;
          this.activeWorkerPid = null;
        }

        const submitRes = await this.fetch(
          `${cfg.coordinatorUrl}/v1/jobs/${encodeURIComponent(manifest.jobId)}/result`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.workerToken}`,
            },
            body: JSON.stringify(txOut),
            signal: AbortSignal.timeout(15000),
          }
        );
        if (!submitRes.ok) {
          throw new Error(`Transcription result rejected (HTTP ${submitRes.status})`);
        }

        this.currentJob = null;
        this.store.update({
          completedJobs: cfg.completedJobs + 1,
          completedTranscriptions: (cfg.completedTranscriptions || 0) + 1,
          totalComputeMs: cfg.totalComputeMs + (txOut.durationMs || 0),
          totalTranscribedSeconds: Number(((cfg.totalTranscribedSeconds || 0) + (txOut.duration || 0)).toFixed(2)),
        });
        this.state = WORKER_STATES.IDLE;
        this._log(
          'success',
          `Transcribed ${Number(txOut.duration || 0).toFixed(1)}s audio (${txOut.language}) in ${((txOut.durationMs || 0) / 1000).toFixed(2)}s.`
        );
        this._scheduleNextPoll(10);
        return;
      }

      const { manifest, wasmBytes, inputBytes } = verified;
      this.currentJob = {
        jobId: manifest.jobId,
        campaignId: manifest.campaignId,
        campaignName: manifest.campaignName,
        campaignDescription: manifest.campaignDescription || 'Medical AI research training shard',
        round: manifest.round,
        totalRounds: manifest.totalRounds || 1,
        chunkIndex: manifest.chunkIndex,
        totalChunksInRound: manifest.totalChunksInRound,
        maxMemMb: manifest.maxMemMb || 512,
        startedAt: Date.now(),
      };
      this.state = WORKER_STATES.COMPUTING;
      this.lastError = null;
      this.activeAbort = new AbortController();
      this._log(
        'info',
        `Verified Ed25519 job ${manifest.jobId.slice(0, 12)} (${manifest.campaignName} · Round ${manifest.round}/${this.currentJob.totalRounds}, shard ${manifest.chunkIndex + 1}/${manifest.totalChunksInRound}).`
      );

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
          onSpawn: (pid) => {
            this.activeWorkerPid = pid;
            this.emit('state', this.getSnapshot());
          },
        });
      } finally {
        clearInterval(hbInterval);
        this.activeAbort = null;
        this.activeWorkerPid = null;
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

      this.lastJobSummary = {
        campaignName: manifest.campaignName,
        round: manifest.round,
        durationMs: run.durationMs,
        sandboxMode: run.sandboxMode,
        initialLoss: Number(metrics.initialLoss.toFixed(4)),
        finalLoss: Number(metrics.finalLoss.toFixed(4)),
        finalAccuracy: Number((metrics.finalAccuracy * 100).toFixed(1)),
        completedAt: Date.now(),
      };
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
      this.activeWorkerPid = null;
      if (err?.code === 'ABORTED') {
        return;
      }
      const prevReason = this.standbyReason;
      this.lastError = err.message || String(err);
      this.standbyReason = 'coordinator_offline';
      if (this.state === WORKER_STATES.COMPUTING || this.state === WORKER_STATES.IDLE || this.state === WORKER_STATES.ERROR) {
        this.state = WORKER_STATES.IDLE;
        if (prevReason !== 'coordinator_offline') {
          this._log('info', `Standby — J.A.R. coordinator offline (${this.lastError}). Checking quietly in background.`);
        } else {
          this.emit('state', this.getSnapshot());
        }
        this._scheduleNextPoll(this._nextStandbyDelayMs());
      }
    } finally {
      this._inTick = false;
      const currentToken = this.store.get().workerToken;
      if (this.openSignInUrl && currentToken && currentToken !== startingToken) {
        this._scheduleNextPoll(100);
      }
    }
  }

  async destroy() {
    this._destroyed = true;
    this.signInAttempt?.abort();
    this._clearTimers();
    if (this.store.desktop) await this.signOut();
    else await this._abortActiveJob('app_quit');
  }
}
