// Makes the synthetic and spoken (TTS) Turns in test/fixtures/turns/ for #169, the
// measuring step of #164. The R1 room-noise Turns there were recorded, not made
// here: see that folder's README.
//
//   node test/turn-fixtures.mjs          # the synthetic noise Turns
//   node test/turn-fixtures.mjs --tts    # and the spoken ones: Workers AI's
//                                        # @cf/deepgram/aura-2-en, then ffmpeg to
//                                        # 16 kHz mono 16-bit (see workers-ai.mjs)

import { writeFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { wav } from "./recorder.mjs";
import { SAMPLE_RATE } from "./radio.mjs";
import { readWav } from "./turn-level.mjs";

const RATE = SAMPLE_RATE;
export const DIR = fileURLToPath(new URL("./fixtures/turns/", import.meta.url));

/** A fixed pseudo-random sequence (mulberry32) from -1 to 1, so every run makes the same files. */
function noise(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

const n = (seconds) => Math.round(seconds * RATE);
const clip = (x) => Math.max(-32768, Math.min(32767, Math.round(x)));
const fromDb = (dbfs) => 32768 * 10 ** (dbfs / 20);

/** Faint white hiss at about -62 dBFS RMS, as a quiet room through a mic. */
function hiss(seconds, seed = 1) {
  const r = noise(seed);
  const amp = fromDb(-62) * Math.sqrt(3); // uniform noise: RMS is amp / sqrt(3)
  return Float64Array.from({ length: n(seconds) }, () => r() * amp);
}

function toInt16(x) {
  return Int16Array.from(x, clip);
}

/** The samples with `seconds` of faint hiss either side, at the start and end of a Turn. */
export function pad(samples, seconds) {
  const out = hiss(samples.length / RATE + 2 * seconds, 7);
  const at = n(seconds);
  for (let i = 0; i < samples.length; i++) out[at + i] = samples[i];
  return toInt16(out);
}

function silence() {
  return new Int16Array(n(0.5));
}

function hum() {
  // Mains hum: 50 Hz and its odd harmonics, about -42 dBFS RMS, over the hiss.
  const x = hiss(2, 2);
  const a = fromDb(-40);
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    x[i] += a * (Math.sin(2 * Math.PI * 50 * t) + 0.5 * Math.sin(2 * Math.PI * 150 * t) + 0.25 * Math.sin(2 * Math.PI * 250 * t));
  }
  return toInt16(x);
}

function click() {
  // A 2 ms sharp click near full scale, 0.1 s in.
  const x = hiss(0.3, 3);
  const at = n(0.1);
  for (let i = 0; i < n(0.002); i++) x[at + i] += fromDb(-3) * (i % 2 ? -1 : 1) * Math.exp(-i / 8);
  return toInt16(x);
}

function tap() {
  // A finger on the case: a 40 ms 120 Hz thump that dies away, 0.2 s in.
  const x = hiss(0.5, 4);
  const at = n(0.2);
  for (let i = 0; i < n(0.04); i++) x[at + i] += fromDb(-6) * Math.sin((2 * Math.PI * 120 * i) / RATE) * Math.exp(-i / n(0.008));
  return toInt16(x);
}

function breath() {
  // A breath-like burst: smoothed noise that swells and fades over 0.6 s, about -30 dBFS at its height.
  const x = hiss(1.2, 5);
  const r = noise(6);
  const at = n(0.3);
  const len = n(0.6);
  let smooth = 0;
  for (let i = 0; i < len; i++) {
    smooth = 0.7 * smooth + 0.3 * r(); // takes the top off, as a breath is mostly below 3 kHz
    x[at + i] += fromDb(-24) * smooth * Math.sin((Math.PI * i) / len) ** 2;
  }
  return toInt16(x);
}

function pinkNoise() {
  // Pink-ish noise (Paul Kellet's filter) at about -50 dBFS RMS for 1 s: a steady fan or rumble.
  const r = noise(8);
  let b0 = 0, b1 = 0, b2 = 0;
  return toInt16(
    Float64Array.from({ length: n(1) }, () => {
      const w = r();
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      return (b0 + b1 + b2 + w * 0.1848) * fromDb(-50) * 0.6;
    }),
  );
}

export const SYNTHETIC = [
  { name: "synth-silence", what: "0.5 s of digital zero", samples: silence() },
  { name: "synth-hiss", what: "1 s of faint white hiss, about -62 dBFS", samples: toInt16(hiss(1)) },
  { name: "synth-hum", what: "2 s of 50 Hz mains hum and harmonics over hiss", samples: hum() },
  { name: "synth-click", what: "a 2 ms click near full scale in 0.3 s of hiss", samples: click() },
  { name: "synth-tap", what: "a 40 ms 120 Hz thump, as a finger on the case, in 0.5 s of hiss", samples: tap() },
  { name: "synth-breath", what: "a 0.6 s swelling burst of smoothed noise, as a breath, in 1.2 s of hiss", samples: breath() },
  { name: "synth-pink", what: "1 s of pink-ish noise at about -50 dBFS, as a fan", samples: pinkNoise() },
];

export const SPOKEN = [
  { name: "tts-thank-you", text: "Thank you." },
  { name: "tts-yes", text: "Yes." },
  { name: "tts-ok", text: "Okay." },
  { name: "tts-hello", text: "Hello." },
  { name: "tts-name", text: "Chris?" },
  { name: "tts-thanks-dinner", text: "Thank you, dinner's at six." },
];

async function spoken({ text }) {
  const { run } = await import("./workers-ai.mjs");
  const mp3 = await run("@cf/deepgram/aura-2-en", { text });
  const tmp = mkdtempSync(join(tmpdir(), "tts-"));
  try {
    writeFileSync(join(tmp, "in.mp3"), mp3);
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", join(tmp, "in.mp3"), "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_s16le", join(tmp, "out.wav")]);
    return readWav(readFileSync(join(tmp, "out.wav"))).samples;
  } finally {
    rmSync(tmp, { recursive: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const { name, samples } of SYNTHETIC) writeFileSync(join(DIR, `${name}.wav`), wav(samples));
  console.log(`Wrote ${SYNTHETIC.length} synthetic Turns to ${DIR}`);
  if (process.argv.includes("--tts")) {
    for (const s of SPOKEN) writeFileSync(join(DIR, `${s.name}.wav`), wav(pad(await spoken(s), 0.3)));
    console.log(`Wrote ${SPOKEN.length} spoken Turns`);
  }
}
