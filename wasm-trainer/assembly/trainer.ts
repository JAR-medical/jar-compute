// J.A.R. Compute — Sandboxed WASI Neural-Network Training Kernel (AssemblyScript)
//
// Pure WebAssembly (wasi_snapshot_preview1). Zero host JS imports, zero network,
// zero shell, zero access outside the single WASI-preopened "/work" directory.
//
// Reads:  /work/in/task.bin    (model dims, hyperparams, weights, feature batch, labels)
// Writes: /work/out/result.bin (updated weights after local SGD epochs + loss/accuracy metrics)

@external("wasi_snapshot_preview1", "fd_prestat_get")
declare function wasi_fd_prestat_get(fd: i32, buf: usize): i32;

@external("wasi_snapshot_preview1", "path_open")
declare function wasi_path_open(
  dirfd: i32,
  dirflags: i32,
  pathPtr: usize,
  pathLen: usize,
  oflags: i32,
  fsRightsBase: u64,
  fsRightsInheriting: u64,
  fdflags: i32,
  openedFdPtr: usize
): i32;

@external("wasi_snapshot_preview1", "fd_read")
declare function wasi_fd_read(fd: i32, iovsPtr: usize, iovsLen: usize, nreadPtr: usize): i32;

@external("wasi_snapshot_preview1", "fd_write")
declare function wasi_fd_write(fd: i32, iovsPtr: usize, iovsLen: usize, nwrittenPtr: usize): i32;

@external("wasi_snapshot_preview1", "fd_close")
declare function wasi_fd_close(fd: i32): i32;

@external("wasi_snapshot_preview1", "proc_exit")
declare function wasi_proc_exit(code: i32): void;

const TASK_MAGIC: u32 = 0x4a415231; // "JAR1"
const RESULT_MAGIC: u32 = 0x4a415252; // "JARR"

const OFLAGS_CREAT: i32 = 1;
const OFLAGS_TRUNC: i32 = 8;

const RIGHT_FD_READ: u64 = 1 << 1;
const RIGHT_FD_WRITE: u64 = 1 << 6;

// Reusable scratch area for tiny WASI structs (iovec, nread, fd out, prestat)
const SCRATCH = new Uint8Array(64);

function logStderr(msg: string): void {
  const bytes = String.UTF8.encode(msg + "\n");
  const iov = changetype<usize>(SCRATCH.buffer);
  store<u32>(iov, changetype<usize>(bytes));
  store<u32>(iov + 4, bytes.byteLength);
  wasi_fd_write(2, iov, 1, iov + 16);
}

function findWorkDirFd(): i32 {
  const buf = changetype<usize>(SCRATCH.buffer);
  for (let fd: i32 = 3; fd < 16; fd++) {
    const err = wasi_fd_prestat_get(fd, buf);
    if (err == 0) {
      return fd;
    }
  }
  return -1;
}

function readAllFromWork(dirFd: i32, relPath: string): Uint8Array | null {
  const pathBytes = String.UTF8.encode(relPath);
  const scratchPtr = changetype<usize>(SCRATCH.buffer);
  const err = wasi_path_open(
    dirFd,
    0,
    changetype<usize>(pathBytes),
    pathBytes.byteLength,
    0,
    RIGHT_FD_READ,
    RIGHT_FD_READ,
    0,
    scratchPtr
  );
  if (err != 0) {
    logStderr("path_open read failed errno=" + err.toString() + " path=" + relPath);
    return null;
  }
  const fd = load<i32>(scratchPtr);

  let capacity: i32 = 65536;
  let total: i32 = 0;
  let out = new Uint8Array(capacity);
  const chunk = new Uint8Array(16384);

  while (true) {
    store<u32>(scratchPtr, changetype<usize>(chunk.buffer));
    store<u32>(scratchPtr + 4, chunk.length);
    const rErr = wasi_fd_read(fd, scratchPtr, 1, scratchPtr + 16);
    if (rErr != 0) {
      wasi_fd_close(fd);
      logStderr("fd_read failed errno=" + rErr.toString());
      return null;
    }
    const nread = load<i32>(scratchPtr + 16);
    if (nread == 0) break;

    if (total + nread > capacity) {
      while (total + nread > capacity) capacity *= 2;
      const grown = new Uint8Array(capacity);
      grown.set(out.subarray(0, total), 0);
      out = grown;
    }
    out.set(chunk.subarray(0, nread), total);
    total += nread;
  }

  wasi_fd_close(fd);
  return out.subarray(0, total);
}

function writeAllToWork(dirFd: i32, relPath: string, data: Uint8Array): bool {
  const pathBytes = String.UTF8.encode(relPath);
  const scratchPtr = changetype<usize>(SCRATCH.buffer);
  const err = wasi_path_open(
    dirFd,
    0,
    changetype<usize>(pathBytes),
    pathBytes.byteLength,
    OFLAGS_CREAT | OFLAGS_TRUNC,
    RIGHT_FD_WRITE,
    RIGHT_FD_WRITE,
    0,
    scratchPtr
  );
  if (err != 0) {
    logStderr("path_open write failed errno=" + err.toString() + " path=" + relPath);
    return false;
  }
  const fd = load<i32>(scratchPtr);

  let written: i32 = 0;
  const total = data.length;
  const basePtr = changetype<usize>(data.buffer) + data.byteOffset;

  while (written < total) {
    store<u32>(scratchPtr, basePtr + <usize>written);
    store<u32>(scratchPtr + 4, total - written);
    const wErr = wasi_fd_write(fd, scratchPtr, 1, scratchPtr + 16);
    if (wErr != 0) {
      wasi_fd_close(fd);
      logStderr("fd_write failed errno=" + wErr.toString());
      return false;
    }
    const n = load<i32>(scratchPtr + 16);
    if (n <= 0) break;
    written += n;
  }

  wasi_fd_close(fd);
  return written == total;
}

class EvalMetrics {
  loss: f32 = 0.0;
  accuracy: f32 = 0.0;
}

function evaluateMLP(
  inDim: i32,
  hiddenDim: i32,
  outDim: i32,
  numSamples: i32,
  weights: Float32Array,
  features: Float32Array,
  labels: Uint32Array,
  hidden: Float32Array,
  logits: Float32Array
): EvalMetrics {
  const b1Off = inDim * hiddenDim;
  const w2Off = b1Off + hiddenDim;
  const b2Off = w2Off + hiddenDim * outDim;

  let totalLoss: f64 = 0.0;
  let correct: i32 = 0;

  for (let s: i32 = 0; s < numSamples; s++) {
    const xBase = s * inDim;
    for (let h: i32 = 0; h < hiddenDim; h++) {
      let acc: f32 = unchecked(weights[b1Off + h]);
      const wRow = h * inDim;
      for (let i: i32 = 0; i < inDim; i++) {
        acc += unchecked(weights[wRow + i]) * unchecked(features[xBase + i]);
      }
      unchecked((hidden[h] = acc > 0.0 ? acc : 0.0));
    }

    let maxLogit: f32 = -1e30;
    let pred: i32 = 0;
    for (let o: i32 = 0; o < outDim; o++) {
      let acc: f32 = unchecked(weights[b2Off + o]);
      const wRow = w2Off + o * hiddenDim;
      for (let h: i32 = 0; h < hiddenDim; h++) {
        acc += unchecked(weights[wRow + h]) * unchecked(hidden[h]);
      }
      unchecked((logits[o] = acc));
      if (acc > maxLogit) {
        maxLogit = acc;
        pred = o;
      }
    }

    let sumExp: f64 = 0.0;
    for (let o: i32 = 0; o < outDim; o++) {
      sumExp += Math.exp(<f64>(unchecked(logits[o]) - maxLogit));
    }

    const label = <i32>unchecked(labels[s]);
    if (pred == label) correct++;

    const logProb = <f64>(unchecked(logits[label]) - maxLogit) - Math.log(sumExp);
    totalLoss -= logProb;
  }

  const m = new EvalMetrics();
  m.loss = <f32>(totalLoss / <f64>numSamples);
  m.accuracy = <f32>(<f64>correct / <f64>numSamples);
  return m;
}

/**
 * Standard WASI entry point: invoked by AssemblyScript's --exportStart _start.
 */
function runTraining(): void {
  const workFd = findWorkDirFd();
  if (workFd < 0) {
    logStderr("No preopened /work directory provided by WASI host");
    wasi_proc_exit(2);
    return;
  }

  const raw = readAllFromWork(workFd, "in/task.bin");
  if (raw == null || raw.length < 36) {
    logStderr("Missing or corrupt in/task.bin");
    wasi_proc_exit(3);
    return;
  }

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const magic = view.getUint32(0, true);
  if (magic != TASK_MAGIC) {
    logStderr("Unexpected task magic");
    wasi_proc_exit(4);
    return;
  }

  const inDim = <i32>view.getUint32(4, true);
  const hiddenDim = <i32>view.getUint32(8, true);
  const outDim = <i32>view.getUint32(12, true);
  const numSamples = <i32>view.getUint32(16, true);
  const epochs = <i32>view.getUint32(20, true);
  const lr = view.getFloat32(24, true);
  const l2Reg = view.getFloat32(28, true);

  if (inDim <= 0 || hiddenDim <= 0 || outDim <= 1 || numSamples <= 0 || epochs <= 0) {
    logStderr("Invalid training hyperparameters");
    wasi_proc_exit(5);
    return;
  }

  const pCount = inDim * hiddenDim + hiddenDim + hiddenDim * outDim + outDim;
  const expectedBytes = 36 + pCount * 4 + numSamples * inDim * 4 + numSamples * 4;
  if (raw.length != expectedBytes) {
    logStderr("Task payload size mismatch");
    wasi_proc_exit(6);
    return;
  }

  const weights = new Float32Array(pCount);
  const grads = new Float32Array(pCount);
  const features = new Float32Array(numSamples * inDim);
  const labels = new Uint32Array(numSamples);

  let off: i32 = 36;
  for (let i: i32 = 0; i < pCount; i++, off += 4) {
    unchecked((weights[i] = view.getFloat32(off, true)));
  }
  for (let i: i32 = 0; i < features.length; i++, off += 4) {
    unchecked((features[i] = view.getFloat32(off, true)));
  }
  for (let i: i32 = 0; i < numSamples; i++, off += 4) {
    unchecked((labels[i] = view.getUint32(off, true)));
  }

  const hidden = new Float32Array(hiddenDim);
  const logits = new Float32Array(outDim);
  const probs = new Float32Array(outDim);
  const dHidden = new Float32Array(hiddenDim);

  const initialMetrics = evaluateMLP(inDim, hiddenDim, outDim, numSamples, weights, features, labels, hidden, logits);

  const b1Off = inDim * hiddenDim;
  const w2Off = b1Off + hiddenDim;
  const b2Off = w2Off + hiddenDim * outDim;
  const invN: f32 = <f32>(1.0 / <f64>numSamples);

  // Full-batch / local-epoch gradient descent with L2 regularization
  for (let ep: i32 = 0; ep < epochs; ep++) {
    grads.fill(0.0);

    for (let s: i32 = 0; s < numSamples; s++) {
      const xBase = s * inDim;

      // Forward: Layer 1 + ReLU
      for (let h: i32 = 0; h < hiddenDim; h++) {
        let acc: f32 = unchecked(weights[b1Off + h]);
        const wRow = h * inDim;
        for (let i: i32 = 0; i < inDim; i++) {
          acc += unchecked(weights[wRow + i]) * unchecked(features[xBase + i]);
        }
        unchecked((hidden[h] = acc > 0.0 ? acc : 0.0));
      }

      // Forward: Layer 2 + stable Softmax
      let maxLogit: f32 = -1e30;
      for (let o: i32 = 0; o < outDim; o++) {
        let acc: f32 = unchecked(weights[b2Off + o]);
        const wRow = w2Off + o * hiddenDim;
        for (let h: i32 = 0; h < hiddenDim; h++) {
          acc += unchecked(weights[wRow + h]) * unchecked(hidden[h]);
        }
        unchecked((logits[o] = acc));
        if (acc > maxLogit) maxLogit = acc;
      }

      let sumExp: f64 = 0.0;
      for (let o: i32 = 0; o < outDim; o++) {
        const e = Math.exp(<f64>(unchecked(logits[o]) - maxLogit));
        unchecked((probs[o] = <f32>e));
        sumExp += e;
      }
      const invSum: f32 = <f32>(1.0 / sumExp);
      for (let o: i32 = 0; o < outDim; o++) {
        unchecked((probs[o] *= invSum));
      }

      // Backward: Output layer (dL/dLogits = probs - one_hot(label))
      const label = <i32>unchecked(labels[s]);
      dHidden.fill(0.0);
      for (let o: i32 = 0; o < outDim; o++) {
        const dLogit: f32 = unchecked(probs[o]) - (o == label ? 1.0 : 0.0);
        unchecked((grads[b2Off + o] += dLogit));
        const wRow = w2Off + o * hiddenDim;
        for (let h: i32 = 0; h < hiddenDim; h++) {
          unchecked((grads[wRow + h] += dLogit * unchecked(hidden[h])));
          unchecked((dHidden[h] += dLogit * unchecked(weights[wRow + h])));
        }
      }

      // Backward: Hidden layer (ReLU gate)
      for (let h: i32 = 0; h < hiddenDim; h++) {
        if (unchecked(hidden[h]) <= 0.0) continue;
        const dh: f32 = unchecked(dHidden[h]);
        unchecked((grads[b1Off + h] += dh));
        const wRow = h * inDim;
        for (let i: i32 = 0; i < inDim; i++) {
          unchecked((grads[wRow + i] += dh * unchecked(features[xBase + i])));
        }
      }
    }

    // Parameter update: w <- w - lr * (grad/N + l2*w)  (no L2 on biases)
    for (let i: i32 = 0; i < b1Off; i++) {
      const g = unchecked(grads[i]) * invN + l2Reg * unchecked(weights[i]);
      unchecked((weights[i] -= lr * g));
    }
    for (let i: i32 = b1Off; i < w2Off; i++) {
      unchecked((weights[i] -= lr * unchecked(grads[i]) * invN));
    }
    for (let i: i32 = w2Off; i < b2Off; i++) {
      const g = unchecked(grads[i]) * invN + l2Reg * unchecked(weights[i]);
      unchecked((weights[i] -= lr * g));
    }
    for (let i: i32 = b2Off; i < pCount; i++) {
      unchecked((weights[i] -= lr * unchecked(grads[i]) * invN));
    }
  }

  const finalMetrics = evaluateMLP(inDim, hiddenDim, outDim, numSamples, weights, features, labels, hidden, logits);

  // Encode /work/out/result.bin
  const outBuf = new Uint8Array(36 + pCount * 4);
  const outView = new DataView(outBuf.buffer);
  outView.setUint32(0, RESULT_MAGIC, true);
  outView.setUint32(4, <u32>pCount, true);
  outView.setUint32(8, <u32>epochs, true);
  outView.setUint32(12, <u32>numSamples, true);
  outView.setFloat32(16, initialMetrics.loss, true);
  outView.setFloat32(20, finalMetrics.loss, true);
  outView.setFloat32(24, initialMetrics.accuracy, true);
  outView.setFloat32(28, finalMetrics.accuracy, true);
  outView.setUint32(32, 0, true);

  let outOff: i32 = 36;
  for (let i: i32 = 0; i < pCount; i++, outOff += 4) {
    outView.setFloat32(outOff, unchecked(weights[i]), true);
  }

  if (!writeAllToWork(workFd, "out/result.bin", outBuf)) {
    wasi_proc_exit(7);
    return;
  }

  wasi_proc_exit(0);
}

runTraining();
