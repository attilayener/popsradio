// Tests for the browser Radio's capture framing (talk-framer.js). Run: node --test talk/talk-framer.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Framer } from "./talk-framer.js";

const FRAME_BYTES = 640;

function sine(rate, hz, seconds, amp = 0.5) {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
}
/** Feed the input in 128-sample render quanta, as an AudioWorklet does. */
function run(framer, input) {
  const frames = [];
  for (let i = 0; i < input.length; i += 128) frames.push(...framer.push(input.subarray(i, i + 128)));
  return frames;
}
function samples(frames) {
  const out = new Float32Array(frames.length * 320);
  frames.forEach((f, n) => {
    const v = new DataView(f.buffer, f.byteOffset, f.byteLength);
    for (let i = 0; i < 320; i++) out[n * 320 + i] = v.getInt16(i * 2, true) / 32768;
  });
  return out;
}
function hz(x, rate) {
  let c = 0;
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) c++;
  return c / (x.length / rate);
}
const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

for (const rate of [48000, 44100]) {
  test(`${rate} Hz in: 20 ms Frames of 640 bytes, 50 a second`, () => {
    const frames = run(new Framer(rate), sine(rate, 440, 1));
    assert.ok(frames.every((f) => f instanceof Uint8Array && f.byteLength === FRAME_BYTES));
    assert.ok(Math.abs(frames.length - 50) <= 1, `${frames.length} Frames`);
  });

  test(`${rate} Hz in: a 440 Hz tone comes out at 440 Hz and the same level`, () => {
    const out = samples(run(new Framer(rate), sine(rate, 440, 1))).subarray(320);
    assert.ok(Math.abs(hz(out, 16000) - 440) < 3, `${hz(out, 16000)} Hz`);
    assert.ok(Math.abs(rms(out) - 0.5 / Math.SQRT2) < 0.02, `level ${rms(out)}`);
  });

  test(`${rate} Hz in: speech frequencies pass, and above 8 kHz is filtered out, not aliased`, () => {
    const pass = rms(samples(run(new Framer(rate), sine(rate, 3000, 0.5))).subarray(320));
    const stop = rms(samples(run(new Framer(rate), sine(rate, 12000, 0.5))).subarray(320));
    assert.ok(pass > 0.3, `3 kHz keeps its level (${pass.toFixed(3)})`);
    assert.ok(stop < 0.02, `12 kHz is gone (${stop.toFixed(4)})`);
  });
}

test("no clicks where Frames join, whatever size the input comes in", () => {
  const f = new Framer(48000);
  const input = sine(48000, 440, 0.5);
  const frames = [];
  for (let i = 0, n = 0; i < input.length; n++) {
    const size = [128, 7, 300, 1][n % 4];
    frames.push(...f.push(input.subarray(i, i + size)));
    i += size;
  }
  const out = samples(frames).subarray(320);
  let maxStep = 0;
  for (let i = 1; i < out.length; i++) maxStep = Math.max(maxStep, Math.abs(out[i] - out[i - 1]));
  const ideal = 0.5 * 2 * Math.PI * (440 / 16000);
  assert.ok(maxStep < ideal * 1.1, `largest step ${maxStep.toFixed(4)}, a clean sine's ${ideal.toFixed(4)}`);
});

test("loud input is clipped to 16 bits, not wrapped", () => {
  const out = samples(run(new Framer(48000), new Float32Array(48000 * 0.1).fill(1.5)));
  assert.ok(out.subarray(320).every((x) => x > 0.99));
});

test("reset drops a part-made Frame, so a new Turn starts clean", () => {
  const f = new Framer(48000);
  assert.equal(f.push(new Float32Array(500).fill(0.5)).length, 0);
  f.reset();
  const frames = run(f, new Float32Array(960)); // exactly one Frame's worth of silence
  assert.ok(frames.length <= 1);
  if (frames.length) assert.ok(samples(frames).subarray(40).every((x) => Math.abs(x) < 0.01), "nothing left over from before");
});
