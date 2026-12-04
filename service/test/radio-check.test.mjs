import { test } from "node:test";
import assert from "node:assert/strict";
import { checkTurn, RadioCheck, parseArgs } from "./radio-check.mjs";
import { frame } from "./radio.mjs";

const ID = 2;
const pcm = (spurt, seqs, sender = ID) => seqs.map((seq) => frame(sender, spurt, seq).buffer);
const opus = (spurt, seqs, size = 60) => seqs.map((seq) => frame(ID, spurt, seq, size, 1).buffer);
const upTo = (n) => [...Array(n).keys()];
const failed = (r) => r.checks.filter((c) => !c.ok).map((c) => c.what);

test("a good codec 0 Turn passes", () => {
  const r = checkTurn({ id: ID, frames: pcm(5, upTo(50)), reason: "end" }, 4);
  assert.deepEqual(failed(r), []);
  assert.deepEqual(r.notes, []);
  assert.equal(r.spurt, 5);
});

test("a good codec 1 Turn passes", () => {
  const r = checkTurn({ id: ID, frames: opus(5, upTo(50)), reason: "end" }, 4);
  assert.deepEqual(failed(r), []);
  assert.deepEqual(r.notes, []);
});

test("a wrong sender fails", () => {
  assert.equal(failed(checkTurn({ id: ID, frames: pcm(5, upTo(10), 3), reason: "end" }, 4)).length, 1);
});

test("seq starting at 1 fails", () => {
  assert.equal(failed(checkTurn({ id: ID, frames: pcm(5, [1, 2, 3]), reason: "end" }, 4)).length, 1);
});

test("a repeated seq fails", () => {
  assert.equal(failed(checkTurn({ id: ID, frames: pcm(5, [0, 1, 1, 2]), reason: "end" }, 4)).length, 1);
});

test("seq going backwards fails", () => {
  assert.equal(failed(checkTurn({ id: ID, frames: pcm(5, [0, 2, 1]), reason: "end" }, 4)).length, 1);
});

test("spurt not moved on from the last Turn fails", () => {
  assert.equal(failed(checkTurn({ id: ID, frames: pcm(4, upTo(10)), reason: "end" }, 4)).length, 1);
});

test("spurt changing within a Turn fails", () => {
  assert.equal(failed(checkTurn({ id: ID, frames: [...pcm(5, [0, 1]), ...pcm(6, [2, 3])], reason: "end" }, 4)).length, 1);
});

test("a Turn ending on silence fails", () => {
  assert.equal(failed(checkTurn({ id: ID, frames: pcm(5, upTo(10)), reason: "silence" }, 4)).length, 1);
});

test("a Turn with no Frames fails", () => {
  assert.ok(failed(checkTurn({ id: ID, frames: [], reason: "end" }, 4)).length >= 1);
});

test("a codec 0 Frame of the wrong size fails", () => {
  const frames = [frame(ID, 5, 0, 320).buffer, ...pcm(5, [1, 2])];
  assert.equal(failed(checkTurn({ id: ID, frames, reason: "end" }, 4)).length, 1);
});

test("an unknown codec fails", () => {
  const frames = [frame(ID, 5, 0, 60, 2).buffer];
  assert.equal(failed(checkTurn({ id: ID, frames, reason: "end" }, 4)).length, 1);
});

test("what the spec allows passes with a note: skipped spurts, seq gaps, uneven Opus sizes, a first Turn", () => {
  const skipped = checkTurn({ id: ID, frames: pcm(7, upTo(5)), reason: "end" }, 4);
  assert.deepEqual(failed(skipped), []);
  assert.equal(skipped.notes.length, 1);

  const gap = checkTurn({ id: ID, frames: pcm(5, [0, 1, 4, 5]), reason: "end" }, 4);
  assert.deepEqual(failed(gap), []);
  assert.equal(gap.notes.length, 1);

  const vbr = checkTurn({ id: ID, frames: [...opus(5, [0, 1]), ...opus(5, [2], 45)], reason: "end" }, 4);
  assert.deepEqual(failed(vbr), []);
  assert.equal(vbr.notes.length, 1);

  const first = checkTurn({ id: ID, frames: pcm(9, upTo(5)), reason: "end" }, null);
  assert.deepEqual(failed(first), []);
  assert.equal(first.notes.length, 1);
});

test("spurt wrapping from 65535 to 0 moves forward", () => {
  assert.deepEqual(failed(checkTurn({ id: ID, frames: pcm(0, upTo(5)), reason: "end" }, 65535)), []);
});

/** Feeds a RadioCheck what a listening Member hears, and returns its Turn results. */
function hear(events, target = "Puck") {
  const turns = [];
  const c = new RadioCheck(target, { onTurn: (t) => turns.push(t) });
  for (const [kind, x, at = 0] of events) kind === "c" ? c.control(x, at) : c.frame(x);
  return { c, turns };
}

test("RadioCheck follows the named Radio's Turns and ignores everyone else's", () => {
  const { turns } = hear([
    ["c", { t: "joined", you: 1, members: [{ id: 1, name: "Check" }, { id: 2, name: "Puck" }, { id: 3, name: "Pop" }], talking: null }],
    ["c", { t: "talking", who: 3 }],
    ...pcm(0, [0, 1], 3).map((f) => ["f", f]),
    ["c", { t: "end", who: 3, reason: "end" }],
    ["c", { t: "talking", who: 2 }],
    ...pcm(5, upTo(3)).map((f) => ["f", f]),
    ["c", { t: "end", who: 2, reason: "end" }],
    ["c", { t: "talking", who: 2 }],
    ...pcm(6, upTo(3)).map((f) => ["f", f]),
    ["c", { t: "end", who: 2, reason: "end" }],
  ]);
  assert.equal(turns.length, 2);
  assert.deepEqual(turns.map(failed), [[], []]);
  assert.equal(turns[0].notes.length, 1, "the first Turn has nothing to compare its spurt with");
  assert.deepEqual(turns[1].notes, []);
});

test("RadioCheck finds a Radio that joins after it, and starts again when it reconnects", () => {
  const { turns } = hear([
    ["c", { t: "joined", you: 1, members: [{ id: 1, name: "Check" }], talking: null }],
    ["c", { t: "member", id: 2, name: "Puck", present: true }, 0],
    ["c", { t: "talking", who: 2 }],
    ...pcm(5, upTo(3)).map((f) => ["f", f]),
    ["c", { t: "end", who: 2, reason: "end" }],
    ["c", { t: "member", id: 2, name: "Puck", present: false }, 1000],
    ["c", { t: "member", id: 4, name: "Puck", present: true }, 3000],
    ["c", { t: "talking", who: 4 }],
    ...pcm(0, upTo(3), 4).map((f) => ["f", f]),
    ["c", { t: "end", who: 4, reason: "end" }],
  ]);
  assert.equal(turns.length, 2);
  assert.deepEqual(failed(turns[1]), [], "spurt 0 after a reconnect is a fresh start, not a step back");
});

test("RadioCheck skips a Turn already under way when it joined", () => {
  const { turns } = hear([
    ["c", { t: "joined", you: 1, members: [{ id: 1, name: "Check" }, { id: 2, name: "Puck" }], talking: 2 }],
    ...pcm(5, [20, 21]).map((f) => ["f", f]),
    ["c", { t: "end", who: 2, reason: "end" }],
  ]);
  assert.equal(turns.length, 0);
});

test("presence: staying on the Channel passes, leaving early fails", () => {
  const stay = 90_000;
  const c1 = new RadioCheck("Puck", { stayMs: stay });
  c1.control({ t: "joined", you: 1, members: [{ id: 2, name: "Puck" }] }, 1000);
  assert.equal(c1.presence(50_000), null, "not decided yet");
  assert.equal(c1.presence(1000 + stay).ok, true);

  const c2 = new RadioCheck("Puck", { stayMs: stay });
  c2.control({ t: "joined", you: 1, members: [{ id: 2, name: "Puck" }] }, 1000);
  c2.control({ t: "member", id: 2, name: "Puck", present: false }, 77_000);
  const p = c2.presence(78_000);
  assert.equal(p.ok, false);
  assert.match(p.what, /76 s/);
});

test("parseArgs needs --name and takes --channel, --turns and --stay", () => {
  assert.deepEqual(parseArgs(["--name", "Puck"]), { channel: "test", name: "Puck", as: "Radio check", turns: 3, stay: 90 });
  assert.deepEqual(parseArgs(["--name", "Puck", "--turns", "1", "--stay", "0"]).stay, 0);
  assert.throws(() => parseArgs([]), /--name/);
  assert.throws(() => parseArgs(["--name", "Puck", "--turns", "0"]), /--turns/);
});
