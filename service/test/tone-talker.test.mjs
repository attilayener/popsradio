// Unit tests for the tone talker's pure parts (node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { toneSamples, frameCount, dueAt, parseArgs, TONE_LEVEL } from "./tone-talker.mjs";

test("a 3 s Turn is 150 Frames, and part Frames round to the nearest", () => {
  assert.equal(frameCount(3), 150);
  assert.equal(frameCount(0.5), 25);
  assert.equal(frameCount(1.01), 51);
});

test("each Frame is 320 samples of a sine at a moderate level", () => {
  const s = toneSamples(0, 440);
  assert.equal(s.length, 320);
  assert.ok(s instanceof Int16Array);
  const peak = Math.max(...s.map(Math.abs));
  assert.ok(peak <= TONE_LEVEL && peak > TONE_LEVEL * 0.95, `peak ${peak}`);
  assert.ok(TONE_LEVEL >= 6000 && TONE_LEVEL <= 16000, "moderate: well under full scale");
});

test("the sine runs on from one Frame to the next, with no click at the join", () => {
  const joined = [...toneSamples(4, 440), ...toneSamples(5, 440)];
  const whole = Int16Array.from({ length: 640 }, (_, i) => Math.round(TONE_LEVEL * Math.sin((2 * Math.PI * 440 * (4 * 320 + i)) / 16000)));
  assert.deepEqual(joined, [...whole]);
});

test("440 Hz crosses zero about 880 times a second", () => {
  const second = [];
  for (let seq = 0; seq < 50; seq++) second.push(...toneSamples(seq, 440));
  let crossings = 0;
  for (let i = 1; i < second.length; i++) if ((second[i - 1] < 0) !== (second[i] < 0)) crossings++;
  assert.ok(Math.abs(crossings - 880) <= 2, `crossings ${crossings}`);
});

test("Frames are due every 20 ms from the start, so lateness never adds up", () => {
  assert.equal(dueAt(1000, 0), 1000);
  assert.equal(dueAt(1000, 1), 1020);
  assert.equal(dueAt(1000, 149), 3980);
});

test("arguments have defaults: Channel test, name Tone, 3 s, 440 Hz", () => {
  assert.deepEqual(parseArgs([]), { channel: "test", name: "Tone", seconds: 3, freq: 440 });
  assert.deepEqual(parseArgs(["--channel", "family", "--name", "Laptop", "--seconds", "5", "--freq", "1000"]), {
    channel: "family", name: "Laptop", seconds: 5, freq: 1000,
  });
  assert.throws(() => parseArgs(["--seconds", "lots"]));
  assert.throws(() => parseArgs(["--colour", "red"]));
});
