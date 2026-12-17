import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startCoordinator } from '../coordinator/server.mjs';
import { ConfigStore } from '../app/store.mjs';
import { ComputeSupervisor } from '../app/supervisor.mjs';
import { WORKER_STATES } from '../shared/protocol.mjs';

async function waitFor(predicate, timeoutMs = 15000, intervalMs = 50) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

test('Full E2E: Consent Gate -> Autostart -> Signed WASI FedAvg Training -> Stop -> Postpone -> Resume', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-e2e-'));
  const keysDir = path.join(tmpDir, 'keys');
  const userDataDir = path.join(tmpDir, 'userData');
  const sandboxDir = path.join(userDataDir, 'sandbox');

  const coordinator = await startCoordinator({
    workerPort: 0,
    adminPort: 0,
    keysDir,
    autoSeedCampaign: false,
  });

  // Create a 2-round, 2-shards-per-round campaign via the private Admin API
  const campRes = await fetch(`${coordinator.adminUrl}/admin/api/campaigns`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'E2E EMS Speech Classifier',
      totalRounds: 2,
      chunksPerRound: 2,
      samplesPerChunk: 96,
      epochsPerChunk: 20,
      learningRate: 0.2,
    }),
  });
  assert.equal(campRes.status, 201);
  const initialCamp = await campRes.json();

  let autostartEvents = [];
  const store = new ConfigStore(userDataDir);
  store.update({
    coordinatorUrl: coordinator.workerUrl,
    trustedPublicKeyPem: coordinator.publicKeyPem,
    trustedKeyFingerprint: coordinator.keyFingerprint,
    allowCustomKey: true,
  });

  const supervisor = new ComputeSupervisor({
    store,
    sandboxBaseDir: sandboxDir,
    pollIntervalMs: 120,
    onAutostartChange: (enabled) => autostartEvents.push(enabled),
  });

  try {
    // 1. Before consent: must remain AWAITING_CONSENT and do zero compute
    supervisor.start();
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(supervisor.state, WORKER_STATES.AWAITING_CONSENT);
    assert.equal(autostartEvents.length, 0, 'Autostart must NOT be enabled before consent');
    assert.equal(store.get().completedJobs, 0);

    // 2. Accept consent -> registers autostart & completes full 2-round FedAvg campaign!
    supervisor.acceptConsent({ autostart: true });
    assert.deepEqual(autostartEvents, [true]);

    await waitFor(async () => {
      const ov = await (await fetch(`${coordinator.adminUrl}/admin/api/overview`)).json();
      return ov.activeCampaign?.status === 'completed';
    }, 20000);

    const overview = await (await fetch(`${coordinator.adminUrl}/admin/api/overview`)).json();
    assert.equal(overview.completedJobsTotal, 4, 'All 4 shards (2 rounds x 2 shards) should complete');
    assert.equal(store.get().completedJobs, 4);
    assert.ok(
      overview.activeCampaign.latestLoss < initialCamp.latestLoss,
      `FedAvg global loss should decrease: ${initialCamp.latestLoss} -> ${overview.activeCampaign.latestLoss}`
    );
    assert.ok(
      overview.activeCampaign.latestAccuracy > 0.8,
      `FedAvg global accuracy should exceed 80%, got ${overview.activeCampaign.latestAccuracy}`
    );

    // Verify sandbox dir has zero leftover files
    assert.deepEqual(fs.readdirSync(sandboxDir), []);

    // 3. Test Stop Current Process
    await supervisor.stopCurrentProcess();
    assert.equal(supervisor.state, WORKER_STATES.STOPPED);
    assert.equal(store.get().stoppedByUser, true);

    // 4. Test Postpone 4h, 12h, and custom hours (e.g., 7.5h)
    await supervisor.postponeHours(4);
    assert.equal(supervisor.state, WORKER_STATES.POSTPONED);
    assert.equal(store.get().postponeLabel, '4h');
    assert.ok(store.get().postponeUntil > Date.now() + 3.9 * 3600 * 1000);

    await supervisor.postponeHours(12);
    assert.equal(store.get().postponeLabel, '12h');
    assert.ok(store.get().postponeUntil > Date.now() + 11.9 * 3600 * 1000);

    await supervisor.postponeHours(7.5);
    assert.equal(store.get().postponeLabel, '7.5h');

    // 5. Test Resume, Low-Power Standby (no active project), & Battery Guardrail
    supervisor.resume();
    assert.equal(supervisor.state, WORKER_STATES.IDLE);
    await waitFor(() => supervisor.standbyReason === 'no_active_project', 5000);

    await supervisor.setBatteryState(true);
    assert.equal(supervisor.state, WORKER_STATES.PAUSED_BATTERY);
    await supervisor.setBatteryState(false);
    assert.equal(supervisor.state, WORKER_STATES.IDLE);

    // 6. Test Revoke Consent disables autostart
    await supervisor.revokeConsent();
    assert.equal(supervisor.state, WORKER_STATES.AWAITING_CONSENT);
    assert.deepEqual(autostartEvents, [true, false]);

    // 7. Verify public stats endpoint exposes aggregates without PII
    const stats = await (await fetch(`${coordinator.workerUrl}/v1/stats`)).json();
    assert.equal(stats.completedJobsTotal, 4);
    assert.equal(stats.registeredVolunteers, 1);
  } finally {
    await supervisor.destroy();
    await coordinator.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
