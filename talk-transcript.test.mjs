// Tests for the browser Radio's Transcripts (talk-transcript.js). Run: node --test talk-transcript.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { wav, TurnCollector, transcribeUrl } from "./talk-transcript.js";

const pcm = (value) => {
  const b = new Uint8Array(640);
  const v = new DataView(b.buffer);
  for (let i = 0; i < 320; i++) v.setInt16(i * 2, value, true);
  return b;
};
const frame = (seq, value, sender = 1, spurt = 0) => ({ codec: 0, sender, spurt, seq, audio: pcm(value) });
const text = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));

test("wav: a 16 kHz mono 16-bit WAV header, then the samples", () => {
  const w = wav(new Uint8Array([1, 0, 2, 0]));
  const v = new DataView(w.buffer);
  assert.equal(w.byteLength, 48);
  assert.equal(text(w, 0, 4), "RIFF");
  assert.equal(v.getUint32(4, true), 40);
  assert.equal(text(w, 8, 8), "WAVEfmt ");
  assert.deepEqual([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true)], [1, 1, 16000, 16]);
  assert.equal(text(w, 36, 4), "data");
  assert.equal(v.getUint32(40, true), 4);
  assert.deepEqual([...w.subarray(44)], [1, 0, 2, 0]);
});

test("a Turn's Frames come out as one WAV when it ends, gaps as silence", () => {
  const c = new TurnCollector();
  c.frame(frame(0, 100));
  c.frame(frame(2, 300)); // seq 1 lost
  const t = c.end(1);
  assert.deepEqual({ sender: t.sender, spurt: t.spurt, frames: t.frames, seconds: t.seconds }, { sender: 1, spurt: 0, frames: 2, seconds: 0.06 });
  const v = new DataView(t.wav.buffer);
  assert.equal(v.getUint32(40, true), 3 * 640);
  assert.equal(v.getInt16(44, true), 100);
  assert.equal(v.getInt16(44 + 640, true), 0, "the lost Frame is silence");
  assert.equal(v.getInt16(44 + 1280, true), 300);
});

test("a collector switched on mid-Turn starts the WAV at the first seq it heard", () => {
  const c = new TurnCollector();
  c.frame(frame(500, 100));
  c.frame(frame(502, 300)); // 501 lost
  const t = c.end(1);
  assert.equal(t.seconds, 0.06, "three Frames' worth, not 503");
  const v = new DataView(t.wav.buffer);
  assert.equal(v.getUint32(40, true), 3 * 640);
  assert.equal(v.getInt16(44, true), 100);
  assert.equal(v.getInt16(44 + 640, true), 0);
  assert.equal(v.getInt16(44 + 1280, true), 300);
});

test("a codec 0 Frame whose audio isn't 640 bytes is left out", () => {
  const c = new TurnCollector();
  c.frame({ ...frame(0, 1), audio: new Uint8Array(100) });
  assert.equal(c.end(1), null);
  c.frame(frame(0, 7));
  c.frame({ ...frame(1, 1), audio: new Uint8Array(700) });
  const t = c.end(1);
  assert.equal(t.frames, 1);
  assert.equal(t.wav.byteLength, 44 + 640);
});

test("a dropped connection (end with no one) throws the half-heard Turn away", () => {
  const c = new TurnCollector();
  c.frame(frame(0, 1, 1));
  assert.equal(c.end(null), null, "a drop isn't a finished Turn");
  assert.equal(c.end(1), null, "and nothing stale comes back later");
});

test("end for someone else, or with nothing heard, gives nothing", () => {
  const c = new TurnCollector();
  assert.equal(c.end(1), null);
  c.frame(frame(0, 1, 1));
  assert.equal(c.end(2), null);
  assert.ok(c.end(1));
  assert.equal(c.end(1), null, "only once");
});

test("a new sender or spurt starts a new Turn", () => {
  const c = new TurnCollector();
  c.frame(frame(0, 1, 1, 0));
  c.frame(frame(0, 2, 1, 1));
  const t = c.end(1);
  assert.equal(t.spurt, 1);
  assert.equal(t.frames, 1);
});

test("Frames that aren't codec 0 are left out", () => {
  const c = new TurnCollector();
  c.frame({ ...frame(0, 1), codec: 1 });
  assert.equal(c.end(1), null);
});

test("transcribeUrl is the service's /transcribe with the token", () => {
  assert.equal(transcribeUrl("https://pops-api.chrisbarlow.nz/", "a b"), "https://pops-api.chrisbarlow.nz/transcribe?token=a%20b");
});
