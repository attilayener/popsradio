// Measures a Turn's WAV: its length, its level, and roughly how much of it is
// speech (#169, the measuring step of #164). /transcribe uses it to judge a Turn
// before and after asking the model; test/turn-level.mjs hands it to the laptop
// tools. Level only: it can't tell a voice from any other sound as loud, so a loud
// burst of noise counts as "speech" here.
//
// Speech length: the Turn is cut into 20 ms windows. A window counts as speech
// when its RMS is at least 12 dB above the Turn's quiet floor and above -50 dBFS.
// The floor is the 10th-percentile window, leaving out digital zero (an R1 sends
// about 0.3 s of it early in each Turn), but never above -45 dBFS, so a Turn that
// is loud all through (no quiet part at all) still counts as speech.

export const WINDOW_MS = 20;
export const ABOVE_FLOOR_DB = 12;
export const MIN_SPEECH_DB = -50;
export const FLOOR_CAP_DB = -45;

export interface Pcm {
  rate: number;
  samples: Int16Array;
}

export interface Level {
  /** Length in s. */
  seconds: number;
  /** Peak in dBFS: -Infinity for digital silence. */
  peakDb: number;
  /** RMS in dBFS. */
  rmsDb: number;
  /** Roughly how much of the Turn is speech, in s (see the top of this file). */
  speechSeconds: number;
}

/** The rate and samples of a 16-bit mono PCM WAV, the shape every Radio POSTs. Throws for anything else. */
export function readWav(bytes: Uint8Array | ArrayBuffer): Pcm {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (at: number) => String.fromCharCode(...b.subarray(at, at + 4));
  if (b.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV");
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  for (let at = 12; at + 8 <= b.byteLength; ) {
    const id = tag(at);
    const size = v.getUint32(at + 4, true);
    if (id === "fmt ") fmt = { format: v.getUint16(at + 8, true), channels: v.getUint16(at + 10, true), rate: v.getUint32(at + 12, true), bits: v.getUint16(at + 22, true) };
    if (id === "data") {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16 || fmt.channels !== 1) throw new Error("Not a 16-bit mono PCM WAV");
      // A rate this low makes a 20 ms window empty, and measure() would never end.
      if (fmt.rate < 1000) throw new Error(`Not a usable rate: ${fmt.rate} Hz`);
      const n = Math.floor(Math.min(size, b.byteLength - at - 8) / 2);
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = v.getInt16(at + 8 + i * 2, true);
      return { rate: fmt.rate, samples };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error("Not a WAV: no data chunk");
}

const db = (x: number) => (x > 0 ? 20 * Math.log10(x / 32768) : -Infinity);

/** Length in s, peak and RMS in dBFS, and the speech length estimate in s. */
export function measure(samples: Int16Array, rate: number): Level {
  let peak = 0;
  let sum = 0;
  for (const s of samples) {
    peak = Math.max(peak, Math.abs(s));
    sum += s * s;
  }
  const size = Math.round((rate * WINDOW_MS) / 1000);
  const windows: number[] = [];
  for (let at = 0; at < samples.length; at += size) {
    const w = samples.subarray(at, at + size);
    let ws = 0;
    for (const s of w) ws += s * s;
    windows.push(db(Math.sqrt(ws / w.length)));
  }
  const sorted = windows.filter((w) => w > -Infinity).sort((a, b) => a - b); // digital zero is no floor
  const floor = Math.min(sorted[Math.floor(sorted.length * 0.1)] ?? -Infinity, FLOOR_CAP_DB);
  const speech = windows.filter((w) => w > MIN_SPEECH_DB && w >= floor + ABOVE_FLOOR_DB).length;
  return {
    seconds: samples.length / rate,
    peakDb: db(peak),
    rmsDb: db(Math.sqrt(sum / (samples.length || 1))),
    speechSeconds: (speech * WINDOW_MS) / 1000,
  };
}
