// Tests for the browser Radio's playback timing (talk-playout.js). Run: node --test talk/talk-playout.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Playout, pcm16ToFloat } from "./talk-playout.js";

const OUT = 48000; // the browser's rate in these tests
const IN = 16000;
const FRAME = 320;

/** 320 samples of 16-bit little-endian PCM, all the same value. */
function flat(value) {
  const b = new Uint8Array(FRAME * 2);
  const v = new DataView(b.buffer);
  for (let i = 0; i < FRAME; i++) v.setInt16(i * 2, value, true);
  return b;
}
/** Frame n of a continuous 16 kHz sine. */
function sine(n, hz = 440, amp = 8000) {
  const b = new Uint8Array(FRAME * 2);
  const v = new DataView(b.buffer);
  for (let i = 0; i < FRAME; i++) v.setInt16(i * 2, Math.round(amp * Math.sin((2 * Math.PI * hz * (n * FRAME + i)) / IN)), true);
  return b;
}
const frame = (seq, audio, sender = 1, spurt = 0) => ({ sender, spurt, seq, audio });
const ms = (n) => Math.round((n * OUT) / 1000);
const firstNonZero = (a) => a.findIndex((x) => x !== 0);

test("pcm16ToFloat reads little-endian signed 16-bit", () => {
  const f = pcm16ToFloat(new Uint8Array([0x00, 0x80, 0xff, 0x7f, 0x00, 0x00]));
  assert.equal(f[0], -1);
  assert.ok(Math.abs(f[1] - 32767 / 32768) < 1e-9);
  assert.equal(f[2], 0);
});

test("playback starts 80 ms after the first Frame of a Turn", () => {
  const p = new Playout(OUT);
  p.pull(ms(10)); // the clock runs before anything arrives
  p.push(frame(0, flat(16384)));
  const out = p.pull(ms(200));
  const start = firstNonZero(out);
  assert.ok(Math.abs(start - ms(80)) <= 1, `starts at ${start} samples, wanted ${ms(80)}`);
  assert.ok(Math.abs(out[start + 10] - 0.5) < 1e-6);
});

test("a steady stream of Frames plays without a gap, at the right length", () => {
  const p = new Playout(OUT);
  const out = [];
  // 150 Frames arriving one every 20 ms, pulled in 128-sample render quanta.
  let seq = 0;
  for (let t = 0; t < ms(3000) + ms(400); t += 128) {
    while (seq < 150 && seq * ms(20) <= t) {
      p.push(frame(seq, flat(10000), 1, 0));
      if (++seq === 150) p.end(1); // end follows the last Frame, as the service sends it
    }
    out.push(...p.pull(128));
  }
  const start = firstNonZero(out);
  let end = out.length - 1;
  while (out[end] === 0) end--;
  const played = end - start + 1;
  assert.ok(Math.abs(played - ms(3000)) <= 3, `played ${played} samples, wanted ${ms(3000)}`);
  assert.equal(out.slice(start, end + 1).filter((x) => x === 0).length, 0, "no silent samples inside the Turn");
  assert.equal(p.stats.stalls, 0);
});

test("a sine resampled to 48 kHz stays a clean 440 Hz", () => {
  const p = new Playout(OUT);
  for (let n = 0; n < 50; n++) p.push(frame(n, sine(n)));
  const out = Float32Array.from(p.pull(ms(80) + ms(1000))).subarray(ms(80) + 100, ms(80) + ms(900));
  let crossings = 0;
  for (let i = 1; i < out.length; i++) if (out[i - 1] < 0 && out[i] >= 0) crossings++;
  const hz = crossings / (out.length / OUT);
  assert.ok(Math.abs(hz - 440) < 3, `${hz.toFixed(1)} Hz`);
  // No jumps bigger than a sine step at frame boundaries.
  let maxStep = 0;
  for (let i = 1; i < out.length; i++) maxStep = Math.max(maxStep, Math.abs(out[i] - out[i - 1]));
  const ideal = (8000 / 32768) * 2 * Math.PI * (440 / OUT);
  assert.ok(maxStep < ideal * 1.2, `largest step ${maxStep.toFixed(4)}, a clean sine's is ${ideal.toFixed(4)}`);
});

test("a gap in seq plays as silence, and the Turn keeps its length", () => {
  const p = new Playout(OUT);
  for (let n = 0; n < 10; n++) if (n !== 4) p.push(frame(n, flat(10000)));
  p.end(1);
  const out = p.pull(ms(80) + ms(300));
  const s = ms(80);
  assert.ok(out.slice(s, s + ms(80)).every((x) => x !== 0), "Frames 0 to 3 play");
  assert.ok(out.slice(s + ms(80) + 2, s + ms(100) - 2).every((x) => x === 0), "Frame 4 is silence");
  assert.ok(out.slice(s + ms(100) + 2, s + ms(200) - 2).every((x) => x !== 0), "Frames 5 to 9 play after it, on time");
  assert.equal(p.stats.gaps, 1);
});

test("a late Frame stalls playback rather than skipping it, and is counted", () => {
  const p = new Playout(OUT);
  p.push(frame(0, flat(10000)));
  const a = p.pull(ms(80) + ms(40)); // Frame 0 plays, then Frame 1 hasn't come
  assert.equal(p.stats.stalls, 0, "not counted until the Turn carries on");
  p.push(frame(1, flat(20000)));
  p.end(1);
  const b = p.pull(ms(40));
  const all = [...a, ...b];
  const one = all.findIndex((x) => Math.abs(x - 20000 / 32768) < 1e-6);
  assert.ok(one > 0, "Frame 1 still plays");
  assert.equal(p.stats.stalls, 1, "one underrun, and the end of the Turn isn't another");
});

test("a new sender or spurt is a new Turn, with its own 80 ms start", () => {
  const p = new Playout(OUT);
  p.push(frame(0, flat(10000), 1, 0));
  p.pull(ms(80) + ms(20));
  p.end(1);
  p.pull(ms(50));
  p.push(frame(0, flat(20000), 1, 1)); // next spurt
  const out = p.pull(ms(200));
  const start = firstNonZero(out);
  assert.ok(Math.abs(start - ms(80)) <= 1, `second Turn starts at ${start}`);
  assert.ok(Math.abs(out[start + 5] - 20000 / 32768) < 1e-6);
  assert.equal(p.stats.turns, 2);
});

test("running out just before end arrives isn't an underrun", () => {
  const p = new Playout(OUT);
  for (let n = 0; n < 5; n++) p.push(frame(n, flat(10000)));
  p.pull(ms(80) + ms(150)); // played all 5, waiting
  p.end(1); // end arrives late
  p.pull(ms(20));
  assert.equal(p.playing, false);
  assert.equal(p.stats.stalls, 0);
});

test("after the end of a Turn, playback drains and stops", () => {
  const p = new Playout(OUT);
  for (let n = 0; n < 5; n++) p.push(frame(n, flat(10000)));
  p.end(1);
  assert.equal(p.playing, true);
  p.pull(ms(80) + ms(100) + 10);
  assert.equal(p.playing, false);
  assert.ok(p.pull(ms(50)).every((x) => x === 0));
  assert.equal(p.stats.stalls, 0, "running out at the end isn't an underrun");
});

test("after an end, the same sender and spurt is a new Turn (the service reuses ids)", () => {
  const p = new Playout(OUT);
  p.push(frame(0, flat(10000), 2, 0));
  p.end(2);
  p.pull(ms(200));
  // The Talker left; someone new joined, got id 2 again, and starts at spurt 0.
  p.push(frame(0, flat(20000), 2, 0));
  const out = p.pull(ms(200));
  const start = firstNonZero(out);
  assert.ok(Math.abs(start - ms(80)) <= 1, `plays, from ${start}`);
  assert.ok(Math.abs(out[start + 5] - 20000 / 32768) < 1e-6);
  assert.equal(p.stats.turns, 2);
});

test("joining mid-Turn: playback starts at the first seq heard, not seq 0", () => {
  const p = new Playout(OUT);
  for (let n = 400; n < 410; n++) p.push(frame(n, flat(10000)));
  p.end(1);
  const out = p.pull(ms(80) + ms(400));
  const start = firstNonZero(out);
  assert.ok(Math.abs(start - ms(80)) <= 1, `starts at ${start}, not 8 s of silence later`);
  const played = out.filter((x) => x !== 0).length;
  assert.ok(Math.abs(played - ms(200)) <= 3, `plays the 10 Frames heard (${played} samples)`);
  assert.equal(p.stats.gaps, 0, "the Frames before joining aren't gaps");
});

test("joining mid-Turn: a later gap still plays as silence", () => {
  const p = new Playout(OUT);
  for (const n of [400, 401, 403]) p.push(frame(n, flat(10000)));
  p.end(1);
  const out = p.pull(ms(80) + ms(200));
  const s = ms(80);
  assert.ok(out.slice(s + ms(40) + 3, s + ms(60) - 3).every((x) => x === 0), "seq 402 is silence");
  assert.ok(out.slice(s + ms(60) + 2, s + ms(80) - 2).every((x) => x !== 0), "seq 403 plays after it, on time");
  assert.equal(p.stats.gaps, 1);
});

test("a new Turn waits for the last one's tail, rather than cutting it off", () => {
  const p = new Playout(OUT);
  for (let n = 0; n < 10; n++) p.push(frame(n, flat(10000), 1, 0)); // 200 ms from Talker 1
  p.end(1);
  const a = p.pull(ms(80) + ms(100)); // half of it played
  for (let n = 0; n < 5; n++) p.push(frame(n, flat(20000), 2, 0)); // Talker 2 starts at once
  p.end(2);
  const b = p.pull(ms(400));
  const all = [...a, ...b];
  const one = all.filter((x) => Math.abs(x - 10000 / 32768) < 1e-6).length;
  const two = all.filter((x) => Math.abs(x - 20000 / 32768) < 1e-6).length;
  assert.ok(Math.abs(one - ms(200)) <= 3, `all of Talker 1's 200 ms plays (${one} samples)`);
  assert.ok(Math.abs(two - ms(100)) <= 3, `then all of Talker 2's 100 ms (${two} samples)`);
  const lastOne = all.findLastIndex((x) => Math.abs(x - 10000 / 32768) < 1e-6);
  const firstTwo = all.findIndex((x) => Math.abs(x - 20000 / 32768) < 1e-6);
  assert.ok(firstTwo > lastOne, "in that order");
  assert.equal(p.stats.turns, 2);
  assert.equal(p.playing, false);
});
