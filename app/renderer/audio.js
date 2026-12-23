/** Microphone capture shared by the dictation bar and the microphone test. */

export const RATE = 16000;

/** Blocks of samples as a WAV file with 16 bits per sample. */
export function toWav(blocks) {
  const samples = blocks.reduce((n, b) => n + b.length, 0);
  const wav = new DataView(new ArrayBuffer(44 + samples * 2));
  const ascii = (at, s) => { for (let i = 0; i < s.length; i++) wav.setUint8(at + i, s.charCodeAt(i)); };
  ascii(0, 'RIFF');
  wav.setUint32(4, 36 + samples * 2, true);
  ascii(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // PCM
  wav.setUint16(22, 1, true); // mono
  wav.setUint32(24, RATE, true);
  wav.setUint32(28, RATE * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  ascii(36, 'data');
  wav.setUint32(40, samples * 2, true);
  let at = 44;
  for (const block of blocks) {
    for (let i = 0; i < block.length; i++, at += 2) {
      const v = Math.max(-1, Math.min(1, block[i]));
      wav.setInt16(at, v < 0 ? v * 0x8000 : v * 0x7fff, true);
    }
  }
  return new Uint8Array(wav.buffer);
}

async function openStream(microphone) {
  const base = { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true };
  if (microphone?.id) {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    const match = inputs.find((d) => d.deviceId === microphone.id) || inputs.find((d) => d.label && d.label === microphone.label);
    // An unplugged microphone falls back to the system default.
    if (match) return navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: match.deviceId } } });
  }
  return navigator.mediaDevices.getUserMedia({ audio: base });
}

function describe(err) {
  if (err?.name === 'NotAllowedError') return 'Microphone access is off. Allow it in your system settings.';
  if (err?.name === 'NotFoundError') return 'No microphone found.';
  if (err?.name === 'NotReadableError') return 'Another app is blocking the microphone.';
  return 'The microphone could not be started.';
}

export class Recorder {
  constructor({ onLevel = () => {}, keep = true } = {}) {
    this.onLevel = onLevel;
    this.keep = keep;
    this.ctx = null;
  }

  async start(microphone) {
    this.blocks = [];
    this.peak = 0;
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: RATE });
      await this.ctx.audioWorklet.addModule('recorder-worklet.js');
    }
    let stream;
    try {
      [stream] = await Promise.all([openStream(microphone), this.ctx.resume()]);
    } catch (err) {
      throw new Error(describe(err));
    }
    this.stream = stream;
    this.source = this.ctx.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(this.ctx, 'jar-recorder', { numberOfOutputs: 0 });
    this.node.port.onmessage = ({ data }) => {
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const level = Math.sqrt(sum / data.length);
      this.peak = Math.max(this.peak, level);
      if (this.keep) this.blocks.push(data);
      this.onLevel(level);
    };
    this.source.connect(this.node);
  }

  close() {
    this.source?.disconnect();
    if (this.node) this.node.port.onmessage = null;
    for (const track of this.stream?.getTracks() || []) track.stop(); // turns the system's microphone light off
    this.source = this.node = this.stream = null;
    void this.ctx?.suspend();
  }

  /** Keeps listening briefly so the last syllable isn't cut off, then returns a WAV file. */
  async stop(tailMs = 140) {
    await new Promise((r) => setTimeout(r, tailMs));
    this.close();
    const blocks = this.blocks;
    this.blocks = [];
    const samples = blocks.reduce((n, b) => n + b.length, 0);
    return { wav: toWav(blocks), durationMs: Math.round((samples / RATE) * 1000), peak: this.peak };
  }
}

/** Moves a row of bars with the voice. Quiet speech still shows, silence stays flat. */
export class Meter {
  constructor(bars, { min = 3, max = 20 } = {}) {
    Object.assign(this, { bars: [...bars], min, max, target: 0, level: 0, frame: 0 });
    this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  push(level) { this.target = Math.min(1, Math.sqrt(Math.max(0, level - 0.003)) * 3.2); }

  start() {
    if (this.frame) return;
    const draw = (t) => {
      this.level += (this.target - this.level) * (this.target > this.level ? 0.45 : 0.14);
      this.target *= 0.94;
      const mid = (this.bars.length - 1) / 2;
      this.bars.forEach((bar, i) => {
        const shape = 1 - (Math.abs(i - mid) / (mid + 1)) * 0.55;
        const wave = this.calm ? 0.8 : 0.62 + 0.38 * Math.sin(t / 90 + i * 1.7) * Math.cos(t / 210 + i);
        bar.style.height = `${(this.min + (this.max - this.min) * this.level * shape * wave).toFixed(1)}px`;
      });
      this.frame = requestAnimationFrame(draw);
    };
    this.frame = requestAnimationFrame(draw);
  }

  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.level = this.target = 0;
    for (const bar of this.bars) bar.style.height = '';
  }
}
