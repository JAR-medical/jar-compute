const $ = (id) => document.getElementById(id);

let latestSnapshot = null;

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

function render(snap) {
  latestSnapshot = snap;

  // Status pill
  const pill = $('statusPill');
  pill.className = 'status-pill';
  if (snap.state === 'COMPUTING') {
    pill.textContent = 'Computing';
    pill.classList.add('status-pill--active');
  } else if (snap.state === 'IDLE') {
    pill.textContent = 'Active · Idle';
    pill.classList.add('status-pill--active');
  } else if (snap.state === 'STOPPED') {
    pill.textContent = 'Stopped';
    pill.classList.add('status-pill--danger');
  } else if (snap.state === 'POSTPONED') {
    pill.textContent = 'Postponed';
    pill.classList.add('status-pill--warn');
  } else if (snap.state === 'PAUSED_BATTERY') {
    pill.textContent = 'Paused (Battery)';
    pill.classList.add('status-pill--warn');
  } else if (snap.state === 'AWAITING_CONSENT') {
    pill.textContent = 'Consent Required';
  } else {
    pill.textContent = 'Reconnecting…';
    pill.classList.add('status-pill--warn');
  }

  // Toggle consent vs active panel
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

  // Main headline & job progress
  if (snap.state === 'COMPUTING' && snap.currentJob) {
    $('jobEyebrow').textContent = `Active Training · Round ${snap.currentJob.round} (Shard ${snap.currentJob.chunkIndex + 1}/${snap.currentJob.totalChunksInRound})`;
    $('stateHeadline').textContent = snap.currentJob.campaignName || 'Running isolated research shard…';
    $('stateDetail').textContent = `Job ${snap.currentJob.jobId.slice(0, 12)} · Running in zero-network sandbox at lowest CPU priority.`;
  } else if (snap.state === 'STOPPED') {
    $('jobEyebrow').textContent = 'Process Stopped';
    $('stateHeadline').textContent = 'Compute stopped by you';
    $('stateDetail').textContent = 'No compute process is running and temporary sandbox files are wiped. Click Resume whenever ready.';
  } else if (snap.state === 'POSTPONED') {
    $('jobEyebrow').textContent = 'Postponed';
    $('stateHeadline').textContent = 'Compute snoozed';
    $('stateDetail').textContent = 'No jobs will run until the timer finishes or you click Resume.';
  } else if (snap.state === 'PAUSED_BATTERY') {
    $('jobEyebrow').textContent = 'Battery Guardrail';
    $('stateHeadline').textContent = 'Paused on battery power';
    $('stateDetail').textContent = 'Plug in your charger (or turn off battery pause below) to resume automatically.';
  } else if (snap.state === 'ERROR') {
    $('jobEyebrow').textContent = 'Waiting for Coordinator';
    $('stateHeadline').textContent = 'Coordinator currently unreachable';
    $('stateDetail').textContent = snap.lastError || 'Retrying outbound HTTPS connection automatically.';
  } else {
    $('jobEyebrow').textContent = 'Ready';
    $('stateHeadline').textContent = 'Connected · Waiting for next research shard';
    $('stateDetail').textContent = 'Polling J.A.R. Coordinator over outbound HTTPS only.';
  }

  $('statJobs').textContent = String(snap.completedJobs || 0);
  $('statTime').textContent = formatDuration(snap.totalComputeMs || 0);

  // Stop / Postpone / Resume buttons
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
  $('prefAutostart').checked = Boolean(snap.autostartEnabled);
  $('prefBattery').checked = Boolean(snap.pauseOnBattery);
  $('prefCpu').value = String(snap.cpuLimitPercent || 50);
  $('prefCpuVal').textContent = `${snap.cpuLimitPercent || 50}%`;
  if (document.activeElement !== $('coordUrlInput')) {
    $('coordUrlInput').value = snap.coordinatorUrl || '';
  }

  // Activity log
  const logEl = $('logList');
  logEl.innerHTML = '';
  const items = snap.activityLog && snap.activityLog.length
    ? snap.activityLog
    : [{ ts: new Date().toISOString(), level: 'info', message: 'Ready.' }];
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

// Wire Consent Gate
$('consentCheckbox').addEventListener('change', (e) => {
  $('btnAgree').disabled = !e.target.checked;
});
$('btnDecline').addEventListener('click', () => window.jarCompute.quitApp());
$('btnAgree').addEventListener('click', async () => {
  const autostart = $('consentAutostartCheckbox').checked;
  const snap = await window.jarCompute.acceptConsent({ autostart });
  render(snap);
});

// Wire Stop, Postpone, Resume
$('btnStop').addEventListener('click', async () => {
  const snap = await window.jarCompute.stopCurrentProcess();
  render(snap);
});
$('btnPostpone2h').addEventListener('click', async () => {
  const snap = await window.jarCompute.postpone('2h', '2h');
  render(snap);
});
$('btnResume').addEventListener('click', async () => {
  const snap = await window.jarCompute.resume();
  render(snap);
});
$('btnResumeInline').addEventListener('click', async () => {
  const snap = await window.jarCompute.resume();
  render(snap);
});

for (const chip of document.querySelectorAll('[data-postpone]')) {
  chip.addEventListener('click', async () => {
    const preset = chip.getAttribute('data-postpone');
    const snap = await window.jarCompute.postpone(preset, preset);
    render(snap);
  });
}

// Wire Sandbox Self-Test & Folder Reveal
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

// Wire Preferences
$('prefAutostart').addEventListener('change', async (e) => {
  render(await window.jarCompute.updateSettings({ autostartEnabled: e.target.checked }));
});
$('prefBattery').addEventListener('change', async (e) => {
  render(await window.jarCompute.updateSettings({ pauseOnBattery: e.target.checked }));
});
$('prefCpu').addEventListener('input', (e) => {
  $('prefCpuVal').textContent = `${e.target.value}%`;
});
$('prefCpu').addEventListener('change', async (e) => {
  render(await window.jarCompute.updateSettings({ cpuLimitPercent: Number(e.target.value) }));
});
$('btnSaveUrl').addEventListener('click', async () => {
  const url = $('coordUrlInput').value.trim();
  if (!url) return;
  render(await window.jarCompute.updateSettings({ coordinatorUrl: url }));
});
$('btnRevoke').addEventListener('click', async () => {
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
window.jarCompute.getState().then(render);
