// Tests for the browser Radio's pure modules (talk.html). Run: node --test talk/talk.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFrame, readFrame, channelUrl, backoffMs, PCM_BYTES, FRAME_BYTES } from "./talk-wire.js";
import { Turn, PREROLL_FRAMES } from "./talk-turn.js";

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join(" ");

test("header test vectors from protocol v0.1", () => {
  assert.equal(hex(writeFrame({ sender: 1, spurt: 0, seq: 0 }).subarray(0, 8)), "01 00 00 01 00 00 00 00");
  assert.equal(hex(writeFrame({ sender: 3, spurt: 65535, seq: 49 }).subarray(0, 8)), "01 00 00 03 ff ff 00 31");
});

test("a codec 0 Frame is 648 bytes and carries the payload", () => {
  const pcm = new Uint8Array(PCM_BYTES).map((_, i) => i & 0xff);
  const f = writeFrame({ sender: 2, spurt: 7, seq: 3 }, pcm);
  assert.equal(f.byteLength, FRAME_BYTES);
  assert.equal(FRAME_BYTES, 648);
  assert.deepEqual(f.subarray(8), pcm);
});

test("spurt and seq wrap at 16 bits", () => {
  const h = readFrame(writeFrame({ sender: 1, spurt: 65536, seq: 65537 }).buffer);
  assert.equal(h.spurt, 0);
  assert.equal(h.seq, 1);
});

test("readFrame reads the header and rejects what a decoder must reject", () => {
  const f = readFrame(writeFrame({ sender: 3, spurt: 65535, seq: 49 }).buffer);
  assert.deepEqual({ codec: f.codec, sender: f.sender, spurt: f.spurt, seq: f.seq }, { codec: 0, sender: 3, spurt: 65535, seq: 49 });
  assert.equal(f.audio.byteLength, 640);
  assert.equal(readFrame(new Uint8Array(7).buffer), null);
  assert.equal(readFrame(new Uint8Array(1501).fill(1).buffer), null);
  assert.equal(readFrame(new Uint8Array([2, 0, 0, 1, 0, 0, 0, 0]).buffer), null);
});

test("channelUrl builds the protocol's WebSocket URL", () => {
  assert.equal(
    channelUrl("https://pops-api.chrisbarlow.nz/", "family", "t o&k", "Nana Jo"),
    "wss://pops-api.chrisbarlow.nz/channel/family/ws?token=t%20o%26k&name=Nana%20Jo",
  );
  assert.equal(channelUrl("http://127.0.0.1:8788", "test", "x", "A"), "ws://127.0.0.1:8788/channel/test/ws?token=x&name=A");
});

test("reconnect waits 1 s, doubling to 30 s, plus up to 1 s of jitter", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 9].map((n) => backoffMs(n, () => 0)), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  assert.equal(backoffMs(0, () => 0.999), 1999);
});

// The Turn: one hold of the talk button, with Pre-roll. Each call returns what to send.
const pcm = (n) => new Uint8Array(PCM_BYTES).fill(n);
const seqs = (out) => out.filter((m) => m instanceof Uint8Array).map((f) => readFrame(f.buffer).seq);

test("press sends floor; Frames before granted are held back as Pre-roll", () => {
  const t = new Turn(1);
  assert.deepEqual(t.press(), [{ t: "floor" }]);
  assert.deepEqual(t.frame(pcm(1)), []);
  assert.deepEqual(t.frame(pcm(2)), []);
  const out = t.granted();
  assert.deepEqual(seqs(out), [0, 1]);
  assert.equal(readFrame(out[0].buffer).audio[0], 1);
  assert.deepEqual(seqs(t.frame(pcm(3))), [2], "then carries on live");
  assert.deepEqual(t.release(), [{ t: "end" }]);
});

test("Frames carry our sender and a spurt that goes up by one each floor", () => {
  const t = new Turn(4);
  t.press();
  const a = readFrame(t.granted().concat(t.frame(pcm(0)))[0].buffer);
  t.release();
  t.press();
  t.granted();
  const b = readFrame(t.frame(pcm(0))[0].buffer);
  assert.equal(a.sender, 4);
  assert.equal(b.spurt, a.spurt + 1);
  assert.equal(b.seq, 0, "seq starts from 0 each Turn");
});

test("Pre-roll keeps the latest 50 Frames", () => {
  const t = new Turn(1);
  t.press();
  for (let i = 0; i < 60; i++) t.frame(pcm(i));
  const out = t.granted();
  assert.equal(out.length, PREROLL_FRAMES);
  assert.equal(PREROLL_FRAMES, 50);
  assert.equal(readFrame(out[0].buffer).audio[0], 10);
  assert.deepEqual(seqs(out).slice(0, 2), [0, 1]);
});

test("denied throws the Pre-roll away and sends nothing", () => {
  const t = new Turn(1);
  t.press();
  t.frame(pcm(1));
  assert.deepEqual(t.denied(), []);
  assert.deepEqual(t.frame(pcm(2)), []);
  assert.deepEqual(t.release(), [], "no end for a Turn that never had the Floor");
  assert.deepEqual(t.granted(), [], "a late granted after release is ignored");
});

test("released before granted: still sends the Pre-roll, then end", () => {
  const t = new Turn(1);
  t.press();
  t.frame(pcm(1));
  t.frame(pcm(2));
  assert.deepEqual(t.release(), []);
  assert.deepEqual(t.frame(pcm(3)), [], "nothing captured after the button comes up");
  const out = t.granted();
  assert.deepEqual(seqs(out), [0, 1]);
  assert.deepEqual(out.at(-1), { t: "end" });
  assert.equal(t.wasEarlyRelease, true);
});

test("released before granted, then denied: nothing is sent", () => {
  const t = new Turn(1);
  t.press();
  t.frame(pcm(1));
  t.release();
  assert.deepEqual(t.denied(), []);
});

test("the service ending our Turn stops further Frames", () => {
  const t = new Turn(1);
  t.press();
  t.granted();
  t.ended();
  assert.deepEqual(t.frame(pcm(1)), []);
  assert.deepEqual(t.release(), []);
});

test("granted again while holding the Floor changes nothing", () => {
  const t = new Turn(1);
  t.press();
  t.granted();
  t.frame(pcm(1));
  assert.deepEqual(t.granted(), []);
  assert.deepEqual(seqs(t.frame(pcm(2))), [1]);
});
