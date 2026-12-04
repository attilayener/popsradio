// Tests for the browser Radio's Transcripts (talk-transcript.js). Run: node --test talk/talk-transcript.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { wav, turnWav, transcribeUrl, sendTurn, MAX_TURN_FRAMES } from "./talk-transcript.js";

const pcm = (value) => {
  const b = new Uint8Array(640);
  const v = new DataView(b.buffer);
  for (let i = 0; i < 320; i++) v.setInt16(i * 2, value, true);
  return b;
};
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

test("turnWav: our own sent Frames, one after another, as one WAV", () => {
  const w = turnWav([pcm(100), pcm(200), pcm(300)]);
  const v = new DataView(w.buffer);
  assert.equal(v.getUint32(40, true), 3 * 640);
  assert.equal(w.byteLength, 44 + 3 * 640);
  assert.deepEqual([v.getInt16(44, true), v.getInt16(44 + 640, true), v.getInt16(44 + 1280, true)], [100, 200, 300]);
});

test("turnWav: no more than 62 s, the protocol's limit, keeping the start", () => {
  assert.equal(MAX_TURN_FRAMES, 3100);
  const frames = Array.from({ length: MAX_TURN_FRAMES + 5 }, (_, i) => pcm(i));
  const w = turnWav(frames);
  assert.equal(new DataView(w.buffer).getUint32(40, true), MAX_TURN_FRAMES * 640);
  assert.equal(new DataView(w.buffer).getInt16(44, true), 0, "the Pre-roll stays");
});

test("transcribeUrl is the service's /transcribe with the token", () => {
  assert.equal(transcribeUrl("https://pops-api.chrisbarlow.nz/", "a b"), "https://pops-api.chrisbarlow.nz/transcribe?token=a%20b");
});

test("transcribeUrl names the Channel, the Talker and the spurt for a shared Transcript", () => {
  assert.equal(
    transcribeUrl("http://127.0.0.1:8793", "t&k", { channel: "family", who: 3, spurt: 12 }),
    "http://127.0.0.1:8793/transcribe?token=t%26k&channel=family&who=3&spurt=12",
  );
});

test("sendTurn POSTs the Turn's WAV with its channel, who and spurt", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ text: " Dinner's at six " }) };
  };
  const text = await sendTurn("https://pops-api.chrisbarlow.nz", "tok", "family", { who: 2, spurt: 7, frames: [pcm(1)] }, fetchImpl);
  assert.equal(text, "Dinner's at six");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://pops-api.chrisbarlow.nz/transcribe?token=tok&channel=family&who=2&spurt=7");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["Content-Type"], "audio/wav");
  assert.equal(text, "Dinner's at six");
  assert.equal(calls[0].init.body.byteLength, 44 + 640);
});

test("sendTurn throws with the HTTP status when the service refuses", async () => {
  const fetchImpl = async () => ({ ok: false, status: 502 });
  await assert.rejects(sendTurn("http://x", "t", "c", { who: 1, spurt: 0, frames: [pcm(1)] }, fetchImpl), /HTTP 502/);
});
