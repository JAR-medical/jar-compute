import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  generateEd25519KeyPair,
  sha256Hex,
  signManifest,
} from '../shared/crypto.mjs';
import { CampaignManager } from './fedavg.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const defaultWasmPath = path.join(rootDir, 'wasm-trainer', 'dist', 'jar-trainer.wasm');
const defaultKeysDir = path.join(__dirname, 'keys');
const defaultStateFile = path.join(__dirname, 'data', 'state.json');
const adminUiPath = path.join(__dirname, 'admin-ui', 'index.html');

export function loadOrCreateKeys(keysDir = defaultKeysDir) {
  fs.mkdirSync(keysDir, { recursive: true });
  const privPath = path.join(keysDir, 'private.pem');
  const pubPath = path.join(keysDir, 'public.pem');

  if (fs.existsSync(privPath) && fs.existsSync(pubPath)) {
    return {
      privateKey: fs.readFileSync(privPath, 'utf8'),
      publicKey: fs.readFileSync(pubPath, 'utf8'),
      privPath,
      pubPath,
    };
  }

  const { publicKey, privateKey } = generateEd25519KeyPair();
  fs.writeFileSync(privPath, privateKey, { mode: 0o600 });
  fs.writeFileSync(pubPath, publicKey, { mode: 0o644 });
  return { privateKey, publicKey, privPath, pubPath };
}

function readJsonBody(req, maxBytes = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

/**
 * Starts J.A.R. Compute Coordinator with TWO strictly separated listeners:
 *   1. Worker API (public via Cloudflare Tunnel -> 127.0.0.1:8443):
 *      only anonymous worker registration, signed job lease, heartbeat, result, cancel, stats.
 *   2. Admin API + Dashboard (private via localhost or Tailscale IP -> 127.0.0.1:8444):
 *      campaign creation, pause/resume, live fleet telemetry, model weight export.
 */
export async function startCoordinator({
  workerHost = process.env.WORKER_HOST || '127.0.0.1',
  workerPort = Number(process.env.WORKER_PORT ?? 8443),
  adminHost = process.env.ADMIN_HOST || '127.0.0.1',
  adminPort = Number(process.env.ADMIN_PORT ?? 8444),
  keysDir = process.env.KEYS_DIR || defaultKeysDir,
  wasmPath = process.env.WASM_PATH || defaultWasmPath,
  stateFile = process.env.STATE_FILE || null,
  autoSeedCampaign = true,
  allowedOrigins = ['https://jar-medical.tech', 'https://www.jar-medical.tech', 'http://127.0.0.1:8765', 'http://localhost:8765'],
} = {}) {
  const keys = loadOrCreateKeys(keysDir);
  if (!fs.existsSync(wasmPath)) {
    throw new Error(`Missing compiled WASI trainer at ${wasmPath}. Run \`npm run build:wasm\`.`);
  }
  const wasmBytes = fs.readFileSync(wasmPath);
  const wasmSha256 = sha256Hex(wasmBytes);
  const wasmBase64 = wasmBytes.toString('base64');
  const keyFingerprint = sha256Hex(keys.publicKey).slice(0, 16);

  const campaigns = new CampaignManager({ stateFile });
  if (autoSeedCampaign && campaigns.campaigns.size === 0) {
    campaigns.createCampaign();
  }

  // Anonymous worker registry: token -> worker metadata (zero IP/PII storage)
  const workersByToken = new Map();
  const workersById = new Map();

  function activeWorkersCount() {
    const cutoff = Date.now() - 10 * 60 * 1000;
    let n = 0;
    for (const w of workersById.values()) {
      if (w.lastSeenAt >= cutoff) n++;
    }
    return n;
  }

  function corsFor(req) {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.includes(origin)) {
      return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        Vary: 'Origin',
      };
    }
    return {};
  }

  function authenticateWorker(req) {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) return null;
    const token = auth.slice(7).trim();
    const w = workersByToken.get(token);
    if (w) w.lastSeenAt = Date.now();
    return w || null;
  }

  // --- 1. Public Volunteer Worker API ---
  const workerServer = http.createServer(async (req, res) => {
    const cors = corsFor(req);
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, { ok: true, service: 'jar-compute-coordinator', keyFingerprint }, cors);
      }

      if (req.method === 'GET' && url.pathname === '/v1/public-key') {
        return sendJson(res, 200, { publicKeyPem: keys.publicKey, fingerprint: keyFingerprint }, cors);
      }

      if (req.method === 'GET' && url.pathname === '/v1/stats') {
        return sendJson(
          res,
          200,
          {
            activeVolunteers: activeWorkersCount(),
            registeredVolunteers: workersById.size,
            ...campaigns.getPublicStats(),
          },
          cors
        );
      }

      if (req.method === 'POST' && url.pathname === '/v1/workers/register') {
        const body = await readJsonBody(req, 32 * 1024);
        const workerId = `vol-${crypto.randomBytes(6).toString('hex')}`;
        const token = crypto.randomBytes(24).toString('base64url');
        const worker = {
          workerId,
          platform: String(body.platform || 'unknown').slice(0, 24),
          arch: String(body.arch || 'unknown').slice(0, 24),
          cpus: Math.max(1, Math.min(256, Number(body.cpus) || 1)),
          sandboxMode: String(body.sandboxMode || 'wasi').slice(0, 64),
          registeredAt: Date.now(),
          lastSeenAt: Date.now(),
          completedJobs: 0,
        };
        workersByToken.set(token, worker);
        workersById.set(workerId, worker);
        return sendJson(res, 201, {
          workerId,
          token,
          publicKeyPem: keys.publicKey,
          keyFingerprint,
        });
      }

      if (req.method === 'POST' && url.pathname === '/v1/jobs/lease') {
        const worker = authenticateWorker(req);
        if (!worker) return sendJson(res, 401, { error: 'Unauthorized worker token' });

        const leased = campaigns.leaseNextJob(worker.workerId);
        if (!leased) {
          return sendJson(res, 204, {});
        }

        const { record, inputBytes } = leased;
        const manifest = {
          jobId: record.jobId,
          campaignId: record.campaignId,
          campaignName: record.campaignName,
          campaignDescription: record.campaignDescription || '',
          round: record.round,
          totalRounds: record.totalRounds || 1,
          chunkIndex: record.chunkIndex,
          totalChunksInRound: record.totalChunksInRound,
          wasmSha256,
          inputSha256: sha256Hex(inputBytes),
          maxMemMb: 512,
          timeoutMs: 180000,
          issuedAt: record.leasedAt,
        };
        const signature = signManifest(manifest, keys.privateKey);

        return sendJson(res, 200, {
          manifest,
          signature,
          wasmBase64,
          inputBase64: inputBytes.toString('base64'),
        });
      }

      const hbMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)\/heartbeat$/);
      if (req.method === 'POST' && hbMatch) {
        const worker = authenticateWorker(req);
        if (!worker) return sendJson(res, 401, { error: 'Unauthorized' });
        const ok = campaigns.heartbeatJob(hbMatch[1], worker.workerId);
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      const cancelMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)\/cancel$/);
      if (req.method === 'POST' && cancelMatch) {
        const worker = authenticateWorker(req);
        if (!worker) return sendJson(res, 401, { error: 'Unauthorized' });
        const body = await readJsonBody(req, 16 * 1024);
        const ok = campaigns.cancelJob(cancelMatch[1], worker.workerId, String(body.reason || 'stopped'));
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      const resMatch = url.pathname.match(/^\/v1\/jobs\/([^/]+)\/result$/);
      if (req.method === 'POST' && resMatch) {
        const worker = authenticateWorker(req);
        if (!worker) return sendJson(res, 401, { error: 'Unauthorized' });
        const body = await readJsonBody(req, 16 * 1024 * 1024);
        if (typeof body.resultBase64 !== 'string') {
          return sendJson(res, 400, { error: 'Missing resultBase64' });
        }
        const resultBytes = Buffer.from(body.resultBase64, 'base64');
        const outcome = campaigns.submitResult(
          resMatch[1],
          worker.workerId,
          resultBytes,
          Number(body.durationMs) || 0
        );
        worker.completedJobs++;
        return sendJson(res, 200, outcome);
      }

      return sendJson(res, 404, { error: 'Not found' }, cors);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { error: err.message }, cors);
    }
  });

  // --- 2. Private Admin / Tailscale Researcher Dashboard & API ---
  const adminServer = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    try {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = fs.readFileSync(adminUiPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/admin/api/overview') {
        campaigns.reclaimExpiredLeases();
        return sendJson(res, 200, {
          keyFingerprint,
          wasmSha256,
          activeVolunteers: activeWorkersCount(),
          completedJobsTotal: campaigns.completedJobsTotal,
          workers: Array.from(workersById.values()).map((w) => ({
            workerId: w.workerId,
            platform: w.platform,
            arch: w.arch,
            cpus: w.cpus,
            sandboxMode: w.sandboxMode,
            completedJobs: w.completedJobs,
            lastSeenAt: w.lastSeenAt,
          })),
          activeCampaign: campaigns.summarizeCampaign(
            campaigns.activeCampaignId ? campaigns.campaigns.get(campaigns.activeCampaignId) : null
          ),
          campaigns: Array.from(campaigns.campaigns.values()).map((c) => campaigns.summarizeCampaign(c)),
          recentJobs: Array.from(campaigns.jobs.values()).slice(-25).reverse(),
        });
      }

      if (req.method === 'POST' && url.pathname === '/admin/api/campaigns') {
        const body = await readJsonBody(req, 64 * 1024);
        const summary = campaigns.createCampaign({
          name: body.name || 'J.A.R. Medical Training Campaign',
          description: body.description || 'Federated local-SGD training',
          totalRounds: Math.max(1, Math.min(200, Number(body.totalRounds) || 10)),
          chunksPerRound: Math.max(1, Math.min(64, Number(body.chunksPerRound) || 3)),
          samplesPerChunk: Math.max(32, Math.min(2000, Number(body.samplesPerChunk) || 160)),
          epochsPerChunk: Math.max(1, Math.min(200, Number(body.epochsPerChunk) || 25)),
          learningRate: Math.max(0.001, Math.min(2.0, Number(body.learningRate) || 0.18)),
        });
        return sendJson(res, 201, summary);
      }

      const pauseMatch = url.pathname.match(/^\/admin\/api\/campaigns\/([^/]+)\/(pause|resume)$/);
      if (req.method === 'POST' && pauseMatch) {
        const nextStatus = pauseMatch[2] === 'pause' ? 'paused' : 'running';
        const summary = campaigns.setCampaignStatus(pauseMatch[1], nextStatus);
        if (!summary) return sendJson(res, 404, { error: 'Campaign not found' });
        return sendJson(res, 200, summary);
      }

      if (req.method === 'GET' && url.pathname === '/admin/api/weights') {
        const w = campaigns.getActiveWeights();
        if (!w) return sendJson(res, 404, { error: 'No active campaign' });
        return sendJson(res, 200, w, {
          'Content-Disposition': `attachment; filename="${w.campaignId}-round-${w.round}.json"`,
        });
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, err.statusCode || 400, { error: err.message });
    }
  });

  await Promise.all([
    new Promise((resolve) => workerServer.listen(workerPort, workerHost, resolve)),
    new Promise((resolve) => adminServer.listen(adminPort, adminHost, resolve)),
  ]);

  const workerAddr = workerServer.address();
  const adminAddr = adminServer.address();

  return {
    workerUrl: `http://${workerHost}:${workerAddr.port}`,
    adminUrl: `http://${adminHost}:${adminAddr.port}`,
    publicKeyPem: keys.publicKey,
    keyFingerprint,
    wasmSha256,
    campaigns,
    async close() {
      workerServer.closeAllConnections?.();
      adminServer.closeAllConnections?.();
      await Promise.all([
        new Promise((resolve) => workerServer.close(resolve)),
        new Promise((resolve) => adminServer.close(resolve)),
      ]);
    },
  };
}

// Run directly when executed from CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startCoordinator({
    stateFile: process.env.STATE_FILE || defaultStateFile,
    autoSeedCampaign: process.env.AUTO_SEED_CAMPAIGN === 'true',
  })
    .then((coord) => {
      console.log('J.A.R. Compute Coordinator online');
      console.log(`  Public Worker API (Cloudflare Tunnel target): ${coord.workerUrl}`);
      console.log(`  Private Researcher Dashboard (Tailscale/Local): ${coord.adminUrl}`);
      console.log(`  Ed25519 Key Fingerprint: ${coord.keyFingerprint}`);
      console.log(`  WASM Trainer SHA-256:    ${coord.wasmSha256.slice(0, 16)}...`);
    })
    .catch((err) => {
      console.error('Failed to start coordinator:', err);
      process.exit(1);
    });
}
