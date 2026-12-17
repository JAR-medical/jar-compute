import crypto from 'node:crypto';
import {
  DEFAULT_MODEL_SHAPE,
  decodeTrainingResult,
  encodeTrainingTask,
  parameterCount,
} from '../shared/protocol.mjs';

/**
 * Seeded PRNG (LCG) for reproducible scientific dataset sharding & validation.
 */
function createRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function gaussian(rand) {
  const u1 = Math.max(1e-6, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Generates deterministic acoustic/phonetic feature shards simulating noisy
 * German EMS triage speech embeddings (4 classes, 16-D acoustic features).
 * Researchers can replace this shard generator with real MFCC/wav2vec2 features.
 */
export function generateFeatureShard(numSamples, shape, seed) {
  const rand = createRng(seed);
  const features = new Float32Array(numSamples * shape.inDim);
  const labels = new Uint32Array(numSamples);

  for (let s = 0; s < numSamples; s++) {
    const cls = s % shape.outDim;
    labels[s] = cls;
    for (let d = 0; d < shape.inDim; d++) {
      // Structured non-linear feature patterns across classes
      const primary = d % shape.outDim === cls ? 1.65 : -0.35;
      const harmonic = ((d + cls) % 3 === 0 ? 0.55 : -0.2);
      features[s * shape.inDim + d] = primary + harmonic + gaussian(rand) * 0.55;
    }
  }
  return { features, labels };
}

export function initModelWeights(shape, seed = 2026) {
  const rand = createRng(seed);
  const pCount = parameterCount(shape);
  const weights = new Float32Array(pCount);
  const scale = Math.sqrt(2 / shape.inDim) * 0.35;
  for (let i = 0; i < pCount; i++) {
    weights[i] = (rand() * 2 - 1) * scale;
  }
  return weights;
}

export function evaluateGlobalModel(weights, shape, valShard) {
  const { inDim, hiddenDim, outDim } = shape;
  const { features, labels } = valShard;
  const numSamples = labels.length;
  const b1Off = inDim * hiddenDim;
  const w2Off = b1Off + hiddenDim;
  const b2Off = w2Off + hiddenDim * outDim;
  const hidden = new Float32Array(hiddenDim);
  const logits = new Float32Array(outDim);

  let totalLoss = 0;
  let correct = 0;

  for (let s = 0; s < numSamples; s++) {
    const xBase = s * inDim;
    for (let h = 0; h < hiddenDim; h++) {
      let acc = weights[b1Off + h];
      const wRow = h * inDim;
      for (let i = 0; i < inDim; i++) acc += weights[wRow + i] * features[xBase + i];
      hidden[h] = acc > 0 ? acc : 0;
    }
    let maxLogit = -Infinity;
    let pred = 0;
    for (let o = 0; o < outDim; o++) {
      let acc = weights[b2Off + o];
      const wRow = w2Off + o * hiddenDim;
      for (let h = 0; h < hiddenDim; h++) acc += weights[wRow + h] * hidden[h];
      logits[o] = acc;
      if (acc > maxLogit) {
        maxLogit = acc;
        pred = o;
      }
    }
    let sumExp = 0;
    for (let o = 0; o < outDim; o++) sumExp += Math.exp(logits[o] - maxLogit);
    if (pred === labels[s]) correct++;
    totalLoss -= logits[labels[s]] - maxLogit - Math.log(sumExp);
  }

  return {
    loss: Number((totalLoss / numSamples).toFixed(4)),
    accuracy: Number((correct / numSamples).toFixed(4)),
  };
}

/**
 * Federated Averaging (FedAvg) Campaign Manager.
 * Splits each training round into parallel chunks leased to volunteer PCs,
 * handles timeouts/cancellations cleanly, and aggregates updated weights.
 */
export class CampaignManager {
  constructor() {
    this.campaigns = new Map();
    this.activeCampaignId = null;
    this.jobs = new Map(); // jobId -> job record
    this.completedJobsTotal = 0;
    this.leaseTtlMs = 5 * 60 * 1000;
  }

  createCampaign({
    name = 'EMS Acoustic & Phoneme Classifier (FedAvg)',
    description = 'Local-SGD federated training for noise-robust medical speech recognition',
    shape = DEFAULT_MODEL_SHAPE,
    totalRounds = 12,
    chunksPerRound = 3,
    samplesPerChunk = 160,
    epochsPerChunk = 25,
    learningRate = 0.18,
    l2Reg = 1e-4,
  } = {}) {
    const id = `camp-${crypto.randomBytes(4).toString('hex')}`;
    const weights = initModelWeights(shape, 2026 + this.campaigns.size * 17);
    const valShard = generateFeatureShard(240, shape, 99991);
    const baseline = evaluateGlobalModel(weights, shape, valShard);

    const campaign = {
      id,
      name,
      description,
      shape: { ...shape },
      totalRounds,
      chunksPerRound,
      samplesPerChunk,
      epochsPerChunk,
      learningRate,
      l2Reg,
      currentRound: 1,
      status: 'running', // running | paused | completed
      createdAt: new Date().toISOString(),
      weights,
      valShard,
      history: [{ round: 0, ...baseline, completedChunks: 0, ts: new Date().toISOString() }],
      roundResults: [], // Float32Array[] collected in current round
      pendingChunks: [],
    };

    this._populateRoundChunks(campaign);
    this.campaigns.set(id, campaign);
    this.activeCampaignId = id;
    return this.summarizeCampaign(campaign);
  }

  _populateRoundChunks(campaign) {
    campaign.roundResults = [];
    campaign.pendingChunks = [];
    for (let c = 0; c < campaign.chunksPerRound; c++) {
      campaign.pendingChunks.push({
        chunkIndex: c,
        seed: campaign.currentRound * 1000 + c * 37 + 11,
        status: 'queued',
        jobId: null,
      });
    }
  }

  reclaimExpiredLeases(now = Date.now()) {
    for (const job of this.jobs.values()) {
      if (job.status === 'leased' && now > job.expiresAt) {
        job.status = 'expired';
        const camp = this.campaigns.get(job.campaignId);
        if (camp && camp.currentRound === job.round) {
          const chunk = camp.pendingChunks.find((c) => c.chunkIndex === job.chunkIndex);
          if (chunk && chunk.status === 'leased' && chunk.jobId === job.jobId) {
            chunk.status = 'queued';
            chunk.jobId = null;
          }
        }
      }
    }
  }

  leaseNextJob(workerId) {
    this.reclaimExpiredLeases();
    const camp = this.activeCampaignId ? this.campaigns.get(this.activeCampaignId) : null;
    if (!camp || camp.status !== 'running') return null;

    const chunk = camp.pendingChunks.find((c) => c.status === 'queued');
    if (!chunk) return null;

    const jobId = `job-${crypto.randomUUID()}`;
    const shard = generateFeatureShard(camp.samplesPerChunk, camp.shape, chunk.seed);
    const inputBytes = encodeTrainingTask({
      ...camp.shape,
      epochs: camp.epochsPerChunk,
      learningRate: camp.learningRate,
      l2Reg: camp.l2Reg,
      weights: camp.weights,
      features: shard.features,
      labels: shard.labels,
    });

    chunk.status = 'leased';
    chunk.jobId = jobId;

    const now = Date.now();
    const record = {
      jobId,
      campaignId: camp.id,
      campaignName: camp.name,
      campaignDescription: camp.description,
      round: camp.currentRound,
      totalRounds: camp.totalRounds,
      chunkIndex: chunk.chunkIndex,
      totalChunksInRound: camp.chunksPerRound,
      workerId,
      status: 'leased',
      leasedAt: now,
      expiresAt: now + this.leaseTtlMs,
    };
    this.jobs.set(jobId, record);

    return { record, inputBytes };
  }

  heartbeatJob(jobId, workerId) {
    const job = this.jobs.get(jobId);
    if (!job || job.workerId !== workerId || job.status !== 'leased') return false;
    job.expiresAt = Date.now() + this.leaseTtlMs;
    return true;
  }

  cancelJob(jobId, workerId, reason = 'volunteer_stopped') {
    const job = this.jobs.get(jobId);
    if (!job || job.workerId !== workerId || job.status !== 'leased') return false;
    job.status = 'cancelled';
    job.cancelReason = reason;
    const camp = this.campaigns.get(job.campaignId);
    if (camp && camp.currentRound === job.round) {
      const chunk = camp.pendingChunks.find((c) => c.chunkIndex === job.chunkIndex);
      if (chunk && chunk.jobId === jobId) {
        chunk.status = 'queued';
        chunk.jobId = null;
      }
    }
    return true;
  }

  submitResult(jobId, workerId, resultBytes, durationMs = 0) {
    const job = this.jobs.get(jobId);
    if (!job || job.workerId !== workerId || job.status !== 'leased') {
      throw new Error('Unknown, expired, or non-owned job lease');
    }
    const camp = this.campaigns.get(job.campaignId);
    if (!camp) throw new Error('Campaign no longer exists');

    const decoded = decodeTrainingResult(resultBytes);
    const expectedParams = parameterCount(camp.shape);
    if (decoded.paramCount !== expectedParams) {
      throw new Error(`Parameter count mismatch: expected ${expectedParams}, got ${decoded.paramCount}`);
    }
    // Reject NaN/Inf poisoned gradients
    for (let i = 0; i < decoded.updatedWeights.length; i++) {
      if (!Number.isFinite(decoded.updatedWeights[i])) {
        throw new Error('Rejected non-finite gradient update');
      }
    }

    job.status = 'completed';
    job.completedAt = Date.now();
    job.durationMs = durationMs;
    job.metrics = {
      initialLoss: Number(decoded.initialLoss.toFixed(4)),
      finalLoss: Number(decoded.finalLoss.toFixed(4)),
      initialAccuracy: Number(decoded.initialAccuracy.toFixed(4)),
      finalAccuracy: Number(decoded.finalAccuracy.toFixed(4)),
      stepsCompleted: decoded.stepsCompleted,
    };
    this.completedJobsTotal++;

    if (camp.currentRound === job.round) {
      const chunk = camp.pendingChunks.find((c) => c.chunkIndex === job.chunkIndex);
      if (chunk) chunk.status = 'completed';
      camp.roundResults.push(decoded.updatedWeights);

      // All chunks in this round completed -> FedAvg aggregation!
      if (camp.roundResults.length >= camp.chunksPerRound) {
        const avg = new Float32Array(expectedParams);
        const k = camp.roundResults.length;
        for (const w of camp.roundResults) {
          for (let i = 0; i < expectedParams; i++) avg[i] += w[i];
        }
        for (let i = 0; i < expectedParams; i++) avg[i] /= k;
        camp.weights = avg;

        const valMetrics = evaluateGlobalModel(camp.weights, camp.shape, camp.valShard);
        camp.history.push({
          round: camp.currentRound,
          ...valMetrics,
          completedChunks: k,
          ts: new Date().toISOString(),
        });

        if (camp.currentRound >= camp.totalRounds) {
          camp.status = 'completed';
          camp.pendingChunks = [];
        } else {
          camp.currentRound++;
          this._populateRoundChunks(camp);
        }
      }
    }

    return {
      accepted: true,
      jobMetrics: job.metrics,
      campaign: this.summarizeCampaign(camp),
    };
  }

  setCampaignStatus(id, status) {
    const camp = this.campaigns.get(id);
    if (!camp) return null;
    if (status === 'paused' || status === 'running') {
      camp.status = status;
    }
    return this.summarizeCampaign(camp);
  }

  getActiveWeights() {
    const camp = this.activeCampaignId ? this.campaigns.get(this.activeCampaignId) : null;
    if (!camp) return null;
    return {
      campaignId: camp.id,
      name: camp.name,
      round: camp.currentRound,
      status: camp.status,
      shape: camp.shape,
      history: camp.history,
      weights: Array.from(camp.weights),
    };
  }

  summarizeCampaign(camp) {
    if (!camp) return null;
    const latest = camp.history[camp.history.length - 1];
    return {
      id: camp.id,
      name: camp.name,
      description: camp.description,
      status: camp.status,
      currentRound: camp.currentRound,
      totalRounds: camp.totalRounds,
      chunksPerRound: camp.chunksPerRound,
      completedInCurrentRound: camp.roundResults.length,
      queuedInCurrentRound: camp.pendingChunks.filter((c) => c.status === 'queued').length,
      leasedInCurrentRound: camp.pendingChunks.filter((c) => c.status === 'leased').length,
      latestLoss: latest.loss,
      latestAccuracy: latest.accuracy,
      history: camp.history,
    };
  }

  getPublicStats() {
    this.reclaimExpiredLeases();
    const camp = this.activeCampaignId ? this.campaigns.get(this.activeCampaignId) : null;
    return {
      completedJobsTotal: this.completedJobsTotal,
      activeCampaign: camp
        ? {
            id: camp.id,
            name: camp.name,
            status: camp.status,
            currentRound: camp.currentRound,
            totalRounds: camp.totalRounds,
            latestLoss: camp.history[camp.history.length - 1].loss,
            latestAccuracy: camp.history[camp.history.length - 1].accuracy,
          }
        : null,
    };
  }
}
