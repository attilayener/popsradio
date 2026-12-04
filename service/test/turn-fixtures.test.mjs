// Unit tests for the synthetic noise Turns (#169).
import { test } from "node:test";
import assert from "node:assert/strict";
import { SYNTHETIC, pad } from "./turn-fixtures.mjs";
import { measure } from "./turn-level.mjs";
import { SAMPLE_RATE } from "./radio.mjs";

const RATE = SAMPLE_RATE;
const byName = Object.fromEntries(SYNTHETIC.map((f) => [f.name, f]));

test("each synthetic noise Turn is 0.3 to 2 s of 16 kHz samples", () => {
  assert.ok(SYNTHETIC.length >= 6);
  for (const { name, samples } of SYNTHETIC) {
    assert.ok(samples instanceof Int16Array, name);
    const s = samples.length / RATE;
    assert.ok(s >= 0.3 && s <= 2, `${name}: ${s} s`);
  }
});

test("they are the same every run, so the saved answers match the files", async () => {
  const again = (await import(`./turn-fixtures.mjs?again`)).SYNTHETIC;
  for (const [i, f] of SYNTHETIC.entries()) assert.deepEqual(again[i].samples, f.samples, f.name);
});

test("the click and the tap are loud but under a window or two of speech", () => {
  for (const name of ["synth-click", "synth-tap"]) {
    const m = measure(byName[name].samples, RATE);
    assert.ok(m.peakDb > -12, `${name} peak ${m.peakDb}`);
    assert.ok(m.speechSeconds <= 0.06, `${name} speech ${m.speechSeconds}`);
  }
});

test("the silence is digital zero, and the hiss is faint", () => {
  assert.equal(measure(byName["synth-silence"].samples, RATE).peakDb, -Infinity);
  const hiss = measure(byName["synth-hiss"].samples, RATE);
  assert.ok(hiss.rmsDb < -55 && hiss.rmsDb > -70, `hiss ${hiss.rmsDb}`);
});

test("pad puts the given samples between two stretches of faint hiss", () => {
  const p = pad(new Int16Array(100).fill(1000), 0.25);
  assert.equal(p.length, 100 + 2 * 0.25 * RATE);
  assert.equal(p[4000], 1000);
  assert.ok(Math.abs(p[0]) < 100);
});
