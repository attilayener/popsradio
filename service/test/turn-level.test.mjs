// Unit tests for measuring a Turn's WAV: its length, level and speech length (#169).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readWav, measure, WINDOW_MS } from "./turn-level.mjs";
import { wav } from "./recorder.mjs";
import { SAMPLE_RATE } from "./radio.mjs";

const RATE = SAMPLE_RATE;
const silence = (s) => new Int16Array(Math.round(s * RATE));
const tone = (s, amp, freq = 300) => Int16Array.from({ length: Math.round(s * RATE) }, (_, i) => Math.round(amp * Math.sin((2 * Math.PI * freq * i) / RATE)));
const join = (...parts) => {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
};

test("readWav gives the rate and the samples of a 16-bit mono WAV", () => {
  const { rate, samples } = readWav(wav(Int16Array.from([1, -2, 300])));
  assert.equal(rate, 16000);
  assert.deepEqual([...samples], [1, -2, 300]);
});

test("readWav finds the data chunk after other chunks, as some encoders write a LIST chunk", () => {
  const plain = wav(Int16Array.from([7, 8]));
  const list = new Uint8Array([..."LIST"].map((c) => c.charCodeAt(0)).concat([4, 0, 0, 0, 1, 2, 3, 4]));
  const bytes = new Uint8Array(plain.length + list.length);
  bytes.set(plain.subarray(0, 36));
  bytes.set(list, 36);
  bytes.set(plain.subarray(36), 36 + list.length);
  assert.deepEqual([...readWav(bytes).samples], [7, 8]);
});

test("readWav refuses a rate too low to measure, such as 0", () => {
  const zero = wav(Int16Array.from([1, 2]));
  new DataView(zero.buffer).setUint32(24, 0, true);
  assert.throws(() => readWav(zero), /rate/);
});

test("readWav refuses what isn't a 16-bit mono PCM WAV", () => {
  assert.throws(() => readWav(new Uint8Array(44)), /not a WAV/i);
  const stereo = wav(Int16Array.from([1, 2]));
  new DataView(stereo.buffer).setUint16(22, 2, true);
  assert.throws(() => readWav(stereo), /mono/);
});

test("measure gives the length, and peak and RMS in dBFS", () => {
  const m = measure(tone(1, 16384), RATE);
  assert.equal(m.seconds, 1);
  assert.ok(Math.abs(m.peakDb - -6.02) < 0.1, `peak ${m.peakDb}`);
  assert.ok(Math.abs(m.rmsDb - -9.03) < 0.1, `rms ${m.rmsDb}`); // a sine's RMS is 3 dB under its peak
});

test("digital silence measures -Infinity and no speech", () => {
  const m = measure(silence(1), RATE);
  assert.equal(m.peakDb, -Infinity);
  assert.equal(m.rmsDb, -Infinity);
  assert.equal(m.speechSeconds, 0);
});

test("speech length counts the windows well above the Turn's quiet floor", () => {
  const quiet = tone(1, 30); // about -61 dBFS: room hiss
  const m = measure(join(quiet, tone(0.5, 8000), quiet), RATE);
  assert.ok(Math.abs(m.speechSeconds - 0.5) <= (2 * WINDOW_MS) / 1000, `speech ${m.speechSeconds}`);
});

test("digital zero, as an R1 sends early in a Turn, doesn't set the floor", () => {
  const room = tone(1, 60); // about -55 dBFS: under the -50 minimum, but not 12 dB above a zero floor
  const louder = tone(0.5, 200); // about -47 dBFS: over -50 dBFS, but under 12 dB above the room
  const m = measure(join(silence(0.3), room, louder), RATE);
  assert.equal(m.speechSeconds, 0);
});

test("a quiet steady sound with no louder part, such as faint hum, has no speech in it", () => {
  assert.equal(measure(tone(2, 300, 50), RATE).speechSeconds, 0);
});

test("a short loud click is under one window of speech", () => {
  const click = join(silence(0.5), Int16Array.from({ length: 48 }, () => 20000), silence(0.5));
  assert.ok(measure(click, RATE).speechSeconds <= WINDOW_MS / 1000);
});
