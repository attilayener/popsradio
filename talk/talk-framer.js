// Microphone audio to codec 0 Frames for the browser Radio: the browser's rate
// (usually 48 or 44.1 kHz) down to 16 kHz mono 16-bit, cut into 20 ms Frames.
// Pure: it runs inside the microphone's AudioWorklet, and in node --test.
//
//   const f = new Framer(sampleRate);
//   for (const pcm of f.push(float32Block)) send(pcm);  // 640-byte Frames, when complete
//   f.reset();                                          // a new Turn: drop any part-made Frame
//
// A low-pass filter (windowed sinc, about 7 kHz) runs first, so sounds above 8 kHz
// are removed rather than folded down into the speech. Then linear interpolation
// picks the 16 kHz samples, continuous across blocks and Frames.

export const OUT_RATE = 16000;
export const FRAME_SAMPLES = 320;
const TAPS = 63;
const CUTOFF_HZ = 7000;

function lowPass(rate) {
  const fc = CUTOFF_HZ / rate;
  const m = TAPS - 1;
  const h = new Float32Array(TAPS);
  let sum = 0;
  for (let i = 0; i < TAPS; i++) {
    const x = i - m / 2;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const blackman = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / m) + 0.08 * Math.cos((4 * Math.PI * i) / m);
    h[i] = sinc * blackman;
    sum += h[i];
  }
  for (let i = 0; i < TAPS; i++) h[i] /= sum; // unity gain for speech
  return h;
}

export class Framer {
  constructor(inRate) {
    this.step = inRate / OUT_RATE; // input samples per output sample
    this.taps = lowPass(inRate);
    this.reset();
  }

  reset() {
    this.line = new Float32Array(TAPS); // the filter's last TAPS inputs, circular
    this.at = 0;
    this.prev = 0; // the previous filtered sample
    this.pos = 0; // where the next output sample falls, from prev, in input samples
    this.frame = new Uint8Array(FRAME_SAMPLES * 2);
    this.view = new DataView(this.frame.buffer);
    this.n = 0; // samples in the part-made Frame
  }

  /** Takes a block of float samples, returns any Frames it completed. */
  push(input) {
    const out = [];
    const { taps, line } = this;
    for (let k = 0; k < input.length; k++) {
      line[this.at] = input[k];
      this.at = (this.at + 1) % TAPS;
      let y = 0;
      for (let j = 0, idx = this.at; j < TAPS; j++, idx = (idx + 1) % TAPS) y += taps[j] * line[idx];
      while (this.pos < 1) {
        const s = this.prev + (y - this.prev) * this.pos;
        this.view.setInt16(this.n * 2, Math.max(-32768, Math.min(32767, Math.round(s * 32768))), true);
        if (++this.n === FRAME_SAMPLES) {
          out.push(this.frame);
          this.frame = new Uint8Array(FRAME_SAMPLES * 2);
          this.view = new DataView(this.frame.buffer);
          this.n = 0;
        }
        this.pos += this.step;
      }
      this.pos -= 1;
      this.prev = y;
    }
    return out;
  }
}
