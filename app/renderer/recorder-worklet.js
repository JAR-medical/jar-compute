/* Collects 16 kHz mono samples in 32 ms blocks. */
class JarRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(512);
    this.used = 0;
  }

  process(inputs) {
    const input = inputs[0][0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      this.block[this.used++] = input[i];
      if (this.used === this.block.length) {
        this.port.postMessage(this.block);
        this.block = new Float32Array(512);
        this.used = 0;
      }
    }
    return true;
  }
}

registerProcessor('jar-recorder', JarRecorder);
