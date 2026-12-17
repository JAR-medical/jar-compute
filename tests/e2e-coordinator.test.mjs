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

test('Reboot & Server Migration: Coordinator state persists across restarts and worker auto-reconnects after reboot', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-reboot-'));
  const keysDir = path.join(tmpDir, 'keys');
  const stateFile = path.join(tmpDir, 'data', 'state.json');
  const userDataDir = path.join(tmpDir, 'userData');
  const sandboxDir = path.join(userDataDir, 'sandbox');

  let coord1 = null;
  let coord2 = null;
  let sup1 = null;
  let sup2 = null;

  try {
    // 1. Start coordinator #1 with persistent stateFile and NO auto-seeded campaign (standby mode)
    coord1 = await startCoordinator({
      workerPort: 0,
      adminPort: 0,
      keysDir,
      stateFile,
      autoSeedCampaign: false,
    });

    const store1 = new ConfigStore(userDataDir);
    store1.update({
      coordinatorUrl: coord1.workerUrl,
      trustedPublicKeyPem: coord1.publicKeyPem,
      trustedKeyFingerprint: coord1.keyFingerprint,
      allowCustomKey: true,
    });
    sup1 = new ComputeSupervisor({ store: store1, sandboxBaseDir: sandboxDir, pollIntervalMs: 100 });
    sup1.acceptConsent({ autostart: true });
    await waitFor(() => sup1.standbyReason === 'no_active_project', 5000);
    assert.equal(store1.get().completedJobs, 0, 'Must stay in 0-compute standby when no project exists');

    // 2. Launch a 2-round campaign, complete >= 1 shard, then shut down BOTH coordinator & worker
    await fetch(`${coord1.adminUrl}/admin/api/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Reboot Persistence Study',
        totalRounds: 2,
        chunksPerRound: 2,
        samplesPerChunk: 64,
        epochsPerChunk: 12,
      }),
    });
    await waitFor(() => store1.get().completedJobs >= 1, 10000);

    // Simulate full PC reboot + Ubuntu server restart/migration
    await sup1.destroy();
    await coord1.close();
    coord1 = null;
    sup1 = null;
    assert.ok(fs.existsSync(stateFile), 'Coordinator must write persistent state.json');

    // 3. Boot a brand-new Coordinator instance (e.g. after reboot or on a new Ubuntu server)
    //    with the same keysDir & stateFile
    coord2 = await startCoordinator({
      workerPort: 0,
      adminPort: 0,
      keysDir,
      stateFile,
      autoSeedCampaign: false,
    });
    const ovRestored = await (await fetch(`${coord2.adminUrl}/admin/api/overview`)).json();
    assert.equal(ovRestored.activeCampaign?.name, 'Reboot Persistence Study');
    assert.ok(ovRestored.completedJobsTotal >= 1, 'Restored coordinator must retain completed jobs');

    // 4. Boot fresh worker after PC reboot (reads saved config.json, skips consent, auto-re-registers on 401!)
    const store2 = new ConfigStore(userDataDir);
    store2.update({ coordinatorUrl: coord2.workerUrl });
    sup2 = new ComputeSupervisor({ store: store2, sandboxBaseDir: sandboxDir, pollIntervalMs: 100 });
    assert.equal(sup2.state, WORKER_STATES.IDLE, 'Post-reboot worker must restore consented IDLE state');
    sup2.start();

    await waitFor(async () => {
      const ov = await (await fetch(`${coord2.adminUrl}/admin/api/overview`)).json();
      return ov.activeCampaign?.status === 'completed';
    }, 15000);

    const ovFinal = await (await fetch(`${coord2.adminUrl}/admin/api/overview`)).json();
    assert.equal(ovFinal.completedJobsTotal, 4, 'All 4 shards should finish seamlessly across reboot');
    assert.equal(store2.get().completedJobs, 4);
  } finally {
    if (sup1) await sup1.destroy();
    if (sup2) await sup2.destroy();
    if (coord1) await coord1.close();
    if (coord2) await coord2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
