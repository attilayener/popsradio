// When and what the browser Radio plays, protocol v0.1 "What clients show and play".
// Pure: it runs inside the player's AudioWorklet, and in node --test.
//
//   const p = new Playout(sampleRate);  // the browser's output rate
//   p.push({ sender, spurt, seq, audio });  // each heard Frame (640 bytes of codec 0)
//   p.end(who);                         // the Turn ended: drain, then stop
//   p.pull(128);                        // the next 128 output samples, as floats
//
// - Playback starts 80 ms after the first Frame of a Turn arrives.
// - A new sender or spurt is a new Turn, and so is any Frame after an end.
// - A gap in seq (a later Frame has come, this one hasn't) plays as silence.
// - A Frame that is merely late stalls playback until it comes, counted in stats.stalls.
// - 16 kHz is resampled to the output rate by linear interpolation, continuous
//   across Frames so their joins don't click.

export const IN_RATE = 16000;
export const FRAME_SAMPLES = 320;
export const START_DELAY_MS = 80;

/** 16-bit signed little-endian PCM bytes to floats in [-1, 1). */
export function pcm16ToFloat(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(bytes.byteLength >> 1);
  for (let i = 0; i < out.length; i++) out[i] = v.getInt16(i * 2, true) / 32768;
  return out;
}

export class Playout {
  constructor(outRate, startDelayMs = START_DELAY_MS) {
    this.outRate = outRate;
    this.step = IN_RATE / outRate; // input samples per output sample
    this.delay = Math.round((startDelayMs * outRate) / 1000);
    this.clock = 0; // output samples pulled so far
    this.turn = null;
    this.stats = { turns: 0, frames: 0, stalls: 0, gaps: 0, lastStall: null };
  }

  get playing() {
    return !!this.turn && !this.turn.done;
  }

  /** The Turn being played, as { sender, spurt }, or null. */
  get current() {
    return this.playing ? { sender: this.turn.sender, spurt: this.turn.spurt } : null;
  }

  push({ sender, spurt, seq, audio }) {
    let t = this.turn;
    // A new Turn: a new sender or spurt, or anything after an end. The service sends
    // end after a Turn's last Frame, and reuses ids, so a new Member can come back
    // with the same sender and spurt 0.
    if (!t || t.sender !== sender || t.spurt !== spurt || t.ended || t.done) {
      t = this.turn = {
        sender, spurt,
        frames: new Map(),
        maxSeq: -1,
        startAt: this.clock + this.delay,
        pos: 0, // where we are in the Turn, in 16 kHz samples
        frameIdx: 0,
        stalled: false,
        ended: false,
        done: false,
      };
      this.stats.turns++;
    }
    if (seq < Math.floor(t.pos / FRAME_SAMPLES)) return; // too late: already played past it
    t.frames.set(seq, pcm16ToFloat(audio));
    if (seq > t.maxSeq) t.maxSeq = seq;
    this.stats.frames++;
  }

  /** The Turn from `who` ended (or, with null, whatever is playing): play what's left, then stop. */
  end(who) {
    if (this.turn && (who == null || this.turn.sender === who)) this.turn.ended = true;
  }

  /** Stop at once, dropping anything not yet played. */
  stop() {
    if (this.turn) this.turn.done = true;
  }

  pull(n) {
    const out = new Float32Array(n);
    const t = this.turn;
    for (let i = 0; i < n; i++, this.clock++) {
      if (!t || t.done || this.clock < t.startAt) continue;
      const i0 = Math.floor(t.pos);
      const a = this.#sample(t, i0);
      // Waiting for a Frame that hasn't come. It only counts as an underrun if the
      // Turn then carries on: running out just before the end message isn't one.
      if (a === undefined) {
        if (t.ended) { t.done = true; t.frames.clear(); continue; }
        t.stalled = true;
        continue;
      }
      let b = this.#sample(t, i0 + 1);
      if (b === undefined) {
        if (!t.ended) { t.stalled = true; continue; }
        b = a; // the last sample of the Turn
        t.stalled = false; // waiting for the end message, not an underrun
      }
      if (t.stalled) {
        t.stalled = false;
        this.stats.stalls++;
        this.stats.lastStall = { turn: this.stats.turns, seq: t.frameIdx };
      }
      const frac = t.pos - i0;
      out[i] = a + (b - a) * frac;
      t.pos += this.step;
      const fi = Math.floor(t.pos / FRAME_SAMPLES);
      if (fi !== t.frameIdx) {
        t.frames.delete(t.frameIdx - 1);
        t.frameIdx = fi;
        if (!t.frames.has(fi) && fi <= t.maxSeq) this.stats.gaps++;
      }
    }
    return out;
  }

  /** Input sample idx of the Turn: its value, 0 in a gap, or undefined if its Frame hasn't come. */
  #sample(t, idx) {
    const fi = Math.floor(idx / FRAME_SAMPLES);
    const f = t.frames.get(fi);
    if (f) return f[idx - fi * FRAME_SAMPLES];
    return fi <= t.maxSeq ? 0 : undefined;
  }
}
