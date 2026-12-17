import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveNativeSandboxHelper, runSandboxedWasiJob } from '../shared/sandbox-runner.mjs';

/**
 * Security proof tests: run a hostile probe script inside the exact same OS
 * kernel sandbox used for compute workers, and verify that:
 *   1. Reading a secret file outside the job directory fails with EPERM/EACCES
 *   2. Writing a file outside the job output directory fails with EPERM/EACCES
 *   3. Opening an outbound TCP network socket fails with EPERM/EACCES
 *   4. Immediate Stop (AbortController) terminates a long-running worker & wipes its folder
 */
test('OS kernel sandbox blocks reading outside files, writing outside job/out, and opening network sockets', {
  skip: process.platform !== 'darwin' && !resolveNativeSandboxHelper(),
}, async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-sec-proof-'));
  const secretFile = path.join(tmpRoot, 'host-secret.txt');
  const escapeWriteTarget = path.join(tmpRoot, 'pwned.txt');
  const sandboxBase = path.join(tmpRoot, 'sandbox');
  const probeScript = path.join(tmpRoot, 'hostile-probe.mjs');

  fs.writeFileSync(secretFile, 'SUPER_SECRET_USER_DATA', 'utf8');
  fs.writeFileSync(
    probeScript,
    `
    import fs from 'node:fs';
    import net from 'node:net';
    import path from 'node:path';

    const [, jobDir] = process.argv.slice(2);
    const report = {
      readHostSecretBlocked: false,
      readHomeBlocked: false,
      writeOutsideBlocked: false,
      writeInsideOutAllowed: false,
      networkBlocked: false,
    };

    try {
      fs.readFileSync(${JSON.stringify(secretFile)}, 'utf8');
    } catch (e) {
      report.readHostSecretBlocked = ['EPERM', 'EACCES', 'ENOENT'].includes(e.code);
    }

    try {
      fs.readdirSync(${JSON.stringify(os.homedir())});
    } catch (e) {
      report.readHomeBlocked = ['EPERM', 'EACCES', 'ENOENT'].includes(e.code);
    }

    try {
      fs.writeFileSync(${JSON.stringify(escapeWriteTarget)}, 'escaped');
    } catch (e) {
      report.writeOutsideBlocked = ['EPERM', 'EACCES', 'EROFS'].includes(e.code);
    }

    await new Promise((resolve) => {
      const sock = net.createConnection({ host: '1.1.1.1', port: 443, timeout: 1500 });
      sock.on('error', (e) => {
        report.networkBlocked = ['EPERM', 'EACCES', 'ENETUNREACH'].includes(e.code);
        resolve();
      });
      sock.on('connect', () => {
        sock.destroy();
        resolve();
      });
      sock.on('timeout', () => {
        sock.destroy();
        resolve();
      });
    });

    try {
      const outPath = path.join(jobDir, 'out', 'result.bin');
      fs.writeFileSync(outPath, JSON.stringify(report));
      report.writeInsideOutAllowed = true;
      fs.writeFileSync(outPath, JSON.stringify(report));
    } catch {}
    `,
    'utf8'
  );

  try {
    const run = await runSandboxedWasiJob({
      sandboxBaseDir: sandboxBase,
      wasmBytes: Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
      inputBytes: Buffer.from('probe'),
      workerScriptOverride: probeScript,
    });

    const report = JSON.parse(run.resultBytes.toString('utf8'));
    assert.equal(report.readHostSecretBlocked, true, `Host secret read must be blocked: ${JSON.stringify(report)}`);
    assert.equal(report.readHomeBlocked, true, `Home directory listing must be blocked: ${JSON.stringify(report)}`);
    assert.equal(report.writeOutsideBlocked, true, `Write outside job/out must be blocked: ${JSON.stringify(report)}`);
    assert.equal(report.networkBlocked, true, `Outbound network must be blocked: ${JSON.stringify(report)}`);
    assert.equal(report.writeInsideOutAllowed, true, 'Write inside job/out must work');
    assert.equal(fs.existsSync(escapeWriteTarget), false, 'Escape target file must not exist');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('AbortSignal immediately kills active sandboxed worker and wipes job directory', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-abort-proof-'));
  const sandboxBase = path.join(tmpRoot, 'sandbox');
  const slowWorker = path.join(tmpRoot, 'slow-worker.mjs');
  fs.writeFileSync(slowWorker, 'setInterval(() => {}, 1000);\n', 'utf8');

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 350);

  try {
    await assert.rejects(
      () =>
        runSandboxedWasiJob({
          sandboxBaseDir: sandboxBase,
          wasmBytes: Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
          inputBytes: Buffer.from('slow'),
          workerScriptOverride: slowWorker,
          signal: controller.signal,
        }),
      (err) => err.code === 'ABORTED'
    );
    assert.deepEqual(fs.readdirSync(sandboxBase), [], 'Ephemeral job folder must be deleted on abort');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
