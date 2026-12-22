/** Optional tab: lend spare compute to research. Nothing runs before consent and sign-in. */
import { $, confirmDialog } from './ui.js';

const listeners = new Set();
/** Tells the sidebar whether compute is off, waiting for sign-in or running. */
export function onComputeStatus(cb) {
  listeners.add(cb);
  if (latestSnapshot) cb(latestSnapshot);
}

let latestSnapshot = null;
let latestTelemetry = null;

function formatDuration(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

function formatCountdown(untilMs) {
  const rem = Math.max(0, untilMs - Date.now());
  const totalSec = Math.ceil(rem / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function renderTelemetry(t) {
  if (!t) return;
  latestTelemetry = t;

  const workerCpu = t.workerActive ? Math.min(100, Math.max(0, t.workerCpuPercent || 0)) : 0;
  const workerRam = t.workerActive ? Math.max(0, t.workerMemoryMb || 0) : 0;
  const ramCap = Math.max(128, t.memLimitMb || 512);
  const ramPct = t.workerActive ? Math.min(100, Math.max(2, Math.round((workerRam / ramCap) * 100))) : 0;
  const cpuBarPct = t.workerActive ? Math.max(2, workerCpu) : 0;

  $('usageCpuVal').textContent = `${workerCpu.toFixed(1)}%`;
  $('usageCpuFill').style.width = `${cpuBarPct}%`;
  $('usageCpuFill').className = t.workerActive ? 'meter-fill meter-fill--accent' : 'meter-fill';
  $('usageCpuSub').textContent = t.workerActive
    ? `Active worker · Ceiling: ${t.cpuLimitPercent}% (${t.cpuCores} cores)`
    : `Standby · Tray app: ${t.appCpuPercent.toFixed(1)}% · Ceiling: ${t.cpuLimitPercent}%`;

  $('usageRamVal').textContent = `${Math.round(workerRam)} MB`;
  $('usageRamFill').style.width = `${ramPct}%`;
  $('usageRamFill').className = t.workerActive ? 'meter-fill meter-fill--accent' : 'meter-fill';
  $('usageRamSub').textContent = t.workerActive
    ? `Isolated sandbox · Cap: ${ramCap} MB`
    : `Standby · Tray app: ~${Math.round(t.appMemoryMb)} MB · Cap: ${ramCap} MB`;
}

function render(snap) {
  latestSnapshot = snap;
  for (const cb of listeners) cb(snap);

  // Status pill
  const pill = $('statusPill');
  pill.className = 'status-pill';
  if (snap.state === 'COMPUTING') {
    pill.textContent = 'Research Active';
    pill.classList.add('status-pill--active');
  } else if (snap.consentAccepted && !snap.signedIn) {
    pill.textContent = 'Sign-in Required';
  } else if (snap.state === 'IDLE') {
    pill.textContent = 'Standby · Low CPU';
    pill.classList.add('status-pill--standby');
  } else if (snap.state === 'STOPPED') {
    pill.textContent = 'Stopped';
    pill.classList.add('status-pill--danger');
  } else if (snap.state === 'POSTPONED') {
    pill.textContent = `Paused (${snap.postponeLabel || ''})`;
    pill.classList.add('status-pill--warn');
  } else if (snap.state === 'PAUSED_BATTERY') {
    pill.textContent = 'Paused (Battery)';
    pill.classList.add('status-pill--warn');
  } else if (snap.state === 'AWAITING_CONSENT') {
    pill.textContent = 'Off';
  } else {
    pill.textContent = 'Standby';
    pill.classList.add('status-pill--standby');
  }

  // Consent view vs Dashboard view
  const consentView = $('consentView');
  const dashboardView = $('dashboardView');
  if (!snap.consentAccepted) {
    consentView.hidden = false;
    dashboardView.hidden = true;
    $('consentSandboxName').textContent = snap.sandboxInfo?.osSandbox || 'OS Sandbox';
    return;
  }

  consentView.hidden = true;
  dashboardView.hidden = false;
  $('accountSignInBox').hidden = snap.signedIn;
  $('btnSignIn').disabled = snap.signingIn;
  $('btnSupabaseSignIn').disabled = snap.signingIn;
  $('sbEmail').disabled = snap.signingIn;
  $('sbPassword').disabled = snap.signingIn;
  $('btnSignOut').hidden = !snap.signedIn && !snap.signingIn;
  $('btnSignOut').textContent = snap.signingIn ? 'Cancel' : 'Sign out';
  if (snap.signedIn) {
    $('sbPassword').value = '';
    $('sbEmail').value = '';
  }
  const statusEl = $('accountStatus');
  statusEl.classList.toggle('account-status--error', Boolean(snap.signInError));
  if (snap.signInError) {
    statusEl.textContent = snap.signInError;
  } else if (snap.signingIn) {
    statusEl.textContent = snap.signInProvider === 'jar-medical.tech'
      ? 'Signing in with jar-medical.tech…'
      : 'Complete sign-in in your browser (office.jar-medical.tech).';
  } else if (snap.signedIn) {
    const who = snap.accountEmail ? ` as ${snap.accountEmail}` : '';
    const via = snap.authProvider ? ` (${snap.authProvider})` : '';
    statusEl.textContent = `Signed in${who}${via}`;
  } else {
    statusEl.textContent = 'Sign in with your jar-medical.tech or J.A.R. Office account to connect this app.';
  }

  for (const section of dashboardView.children) {
    if (section.id !== 'accountPanel') section.hidden = !snap.signedIn;
  }
  if (!snap.signedIn) {
    $('logList').replaceChildren();
    $('lastShardBadge').textContent = '';
    return;
  }

  // Active project banner + headline
  const projectBar = $('projectBar');
  if (snap.state === 'COMPUTING' && snap.currentJob) {
    projectBar.hidden = false;
    const j = snap.currentJob;
    const totalRounds = Math.max(1, j.totalRounds || 1);
    const pct = Math.min(100, Math.round((((j.round - 1) + (j.chunkIndex + 0.5) / Math.max(1, j.totalChunksInRound)) / totalRounds) * 100));
    $('jobEyebrow').textContent = 'Research Project Running';
    $('stateHeadline').textContent = j.campaignName || 'Running isolated research shard';
    $('stateDetail').textContent = `Shard ${j.chunkIndex + 1}/${j.totalChunksInRound} · Zero-network sandbox · Lowest OS priority.`;
    $('projectName').textContent = j.campaignName || 'J.A.R. Medical Training';
    $('projectDesc').textContent = j.campaignDescription || 'Training noise-robust medical speech recognition models.';
    $('projectProgressText').textContent = `Round ${j.round} / ${totalRounds} · Shard ${j.chunkIndex + 1}/${j.totalChunksInRound}`;
    $('projectProgressFill').style.width = `${Math.max(4, pct)}%`;
  } else {
    projectBar.hidden = true;
    if (!snap.signedIn) {
      $('jobEyebrow').textContent = 'Account Required';
      $('stateHeadline').textContent = 'Sign in to connect';
      $('stateDetail').textContent = 'Compute jobs are paused until this app has a J.A.R. Medical session.';
    } else if (snap.state === 'STOPPED') {
      $('jobEyebrow').textContent = 'Process Stopped';
      $('stateHeadline').textContent = 'Compute stopped by you';
      $('stateDetail').textContent = 'No compute process is running and temporary sandbox files are wiped. Click Resume whenever ready.';
    } else if (snap.state === 'POSTPONED') {
      $('jobEyebrow').textContent = 'Paused by You';
      $('stateHeadline').textContent = 'Compute paused on schedule';
      $('stateDetail').textContent = 'Zero compute runs while paused. Resumes automatically when the timer expires.';
    } else if (snap.state === 'PAUSED_BATTERY') {
      $('jobEyebrow').textContent = 'Battery Guardrail';
      $('stateHeadline').textContent = 'Paused on battery power';
      $('stateDetail').textContent = 'Plug in your charger (or turn off battery pause below) to resume automatically.';
    } else if (snap.standbyReason === 'coordinator_offline') {
      $('jobEyebrow').textContent = 'Low-Power Standby';
      $('stateHeadline').textContent = 'Waiting for J.A.R. research server';
      $('stateDetail').textContent = 'Checking quietly in the background every minute — using near-zero CPU.';
    } else {
      $('jobEyebrow').textContent = 'Low-Power Standby';
      $('stateHeadline').textContent = 'No active research project right now';
      $('stateDetail').textContent = 'Connected to J.A.R. Medical and standing by quietly with near-zero CPU until the next study starts.';
    }
  }

  $('usagePriorityText').textContent = `${snap.sandboxInfo?.priority || 'Lowest Priority'} · ${snap.onBattery ? 'On Battery' : 'AC Power'}`;

  $('statJobs').textContent = String(snap.completedJobs || 0);
  $('statTime').textContent = formatDuration(snap.totalComputeMs || 0);

  if (snap.lastJobSummary) {
    $('lastShardBadge').textContent = `Last shard: loss ${snap.lastJobSummary.initialLoss} → ${snap.lastJobSummary.finalLoss} (${snap.lastJobSummary.finalAccuracy}% acc)`;
  }

  // Stop / Resume toggle
  const isPaused = snap.state === 'STOPPED' || snap.state === 'POSTPONED';
  $('btnStop').hidden = snap.state === 'STOPPED';
  $('btnResume').hidden = !isPaused;

  // Postpone countdown banner
  const banner = $('postponeBanner');
  if (snap.state === 'POSTPONED' && snap.postponeUntil) {
    banner.hidden = false;
    $('postponeTimeText').textContent = new Date(snap.postponeUntil).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    $('postponeCountdown').textContent = formatCountdown(snap.postponeUntil);
  } else {
    banner.hidden = true;
  }

  // Sandbox proof details
  $('sbOs').textContent = snap.sandboxInfo?.osSandbox || 'Unknown';
  $('sbWasm').textContent = snap.sandboxInfo?.wasmSandbox || 'WASI preview1';
  $('sbNet').textContent = snap.sandboxInfo?.networkIsolated
    ? 'Blocked at OS kernel (zero sockets)'
    : 'Isolated (WASI zero-network)';
  $('sbKey').textContent = snap.trustedKeyFingerprint || 'Pinned Ed25519';
  $('sbPath').textContent = snap.sandboxBaseDir;

  // Preferences
  $('prefBattery').checked = Boolean(snap.pauseOnBattery);
  if ($('prefTraining')) $('prefTraining').checked = snap.allowTraining !== false;
  $('prefCpu').value = String(snap.cpuLimitPercent || 50);
  $('prefCpuVal').textContent = `${snap.cpuLimitPercent || 50}%`;
  // Activity log
  const logEl = $('logList');
  logEl.innerHTML = '';
  const items = snap.activityLog && snap.activityLog.length
    ? snap.activityLog
    : [{ ts: new Date().toISOString(), level: 'info', message: 'Ready in low-power standby.' }];
  for (const entry of items) {
    const li = document.createElement('li');
    const ts = document.createElement('span');
    ts.className = 'log-ts';
    ts.textContent = new Date(entry.ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const msg = document.createElement('span');
    msg.className = `log-${entry.level || 'info'}`;
    msg.textContent = entry.message;
    li.append(ts, msg);
    logEl.appendChild(li);
  }
}

// Consent Gate
$('consentCheckbox').addEventListener('change', (e) => {
  $('btnAgree').disabled = !e.target.checked;
});
$('btnDecline').addEventListener('click', () => { window.location.hash = 'home'; });
$('btnAgree').addEventListener('click', async () => {
  render(await window.jarCompute.acceptConsent({ autostart: false })); // launching at login is an app setting
});

$('btnSignIn').addEventListener('click', () => window.jarCompute.signIn());
$('supabaseSignInForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('sbEmail').value.trim();
  const password = $('sbPassword').value;
  if (!email || !password) return;
  const snap = await window.jarCompute.signInWithSupabase({ email, password });
  if (snap?.signedIn) $('sbPassword').value = '';
  render(snap);
});
$('btnPortalRegister').addEventListener('click', () => window.jarCompute.openPortal('register'));
$('btnPortalForgot').addEventListener('click', () => window.jarCompute.openPortal('forgot'));
$('btnSignOut').addEventListener('click', async () => {
  $('sbPassword').value = '';
  render(await window.jarCompute.signOut());
});

// Stop, Pause 4h, Pause 12h, Custom hours, Resume
$('btnStop').addEventListener('click', async () => render(await window.jarCompute.stopCurrentProcess()));
$('btnPause4h').addEventListener('click', async () => render(await window.jarCompute.postpone('4h', '4h')));
$('btnPause12h').addEventListener('click', async () => render(await window.jarCompute.postpone('12h', '12h')));
$('btnResume').addEventListener('click', async () => render(await window.jarCompute.resume()));
$('btnResumeInline').addEventListener('click', async () => render(await window.jarCompute.resume()));

$('customPauseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const hours = Number.parseFloat($('customHoursInput').value);
  if (!Number.isFinite(hours) || hours <= 0) return;
  render(await window.jarCompute.postponeHours(hours));
});

for (const chip of document.querySelectorAll('[data-postpone]')) {
  chip.addEventListener('click', async () => {
    const preset = chip.getAttribute('data-postpone');
    render(await window.jarCompute.postpone(preset, preset));
  });
}

// Sandbox Self-Test & Folder Reveal
$('btnOpenFolder').addEventListener('click', () => window.jarCompute.openSandboxFolder());
$('btnSelfTest').addEventListener('click', async () => {
  const out = $('selfTestResult');
  out.hidden = false;
  out.textContent = 'Running isolated WASI + OS sandbox training self-test…';
  try {
    const res = await window.jarCompute.runSandboxSelfTest();
    if (res.ok) {
      out.textContent = `PASS (${res.sandboxMode}, ${res.durationMs} ms) — loss ${res.initialLoss} → ${res.finalLoss}, acc ${res.finalAccuracy}%. Ephemeral folder wiped.`;
    } else {
      out.textContent = `Self-test failed: ${res.error}`;
    }
  } catch (err) {
    out.textContent = `Self-test error: ${err.message}`;
  }
});

// Preferences
$('prefBattery').addEventListener('change', async (e) => {
  render(await window.jarCompute.updateSettings({ pauseOnBattery: e.target.checked }));
});
$('prefTraining')?.addEventListener('change', async (e) => {
  render(await window.jarCompute.updateSettings({ allowTraining: e.target.checked }));
});
$('prefCpu').addEventListener('input', (e) => {
  $('prefCpuVal').textContent = `${e.target.value}%`;
});
$('prefCpu').addEventListener('change', async (e) => {
  render(await window.jarCompute.updateSettings({ cpuLimitPercent: Number(e.target.value) }));
});
$('btnRevoke').addEventListener('click', async () => {
  if (!await confirmDialog({
    title: 'Turn compute off?', text: 'Running work stops, its temporary files are deleted and you are signed out of compute. Dictation keeps working.', confirm: 'Turn off',
  })) return;
  const snap = await window.jarCompute.revokeConsent();
  $('consentCheckbox').checked = false;
  $('btnAgree').disabled = true;
  render(snap);
});

// Live countdown tick
setInterval(() => {
  if (latestSnapshot?.state === 'POSTPONED' && latestSnapshot.postponeUntil) {
    $('postponeCountdown').textContent = formatCountdown(latestSnapshot.postponeUntil);
  }
}, 1000);

window.jarCompute.onStateUpdate(render);
window.jarCompute.onTelemetryUpdate(renderTelemetry);
window.jarCompute.getState().then(render);
