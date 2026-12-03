// Unit tests for the shared test Radio's Frame code (node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { frame, pcmFrame, readFrame, hex } from "./radio.mjs";

test("Frames match the spec's two header test vectors", () => {
  assert.equal(hex(frame(1, 0, 0).subarray(0, 8)), "01 00 00 01 00 00 00 00");
  assert.equal(hex(frame(3, 65535, 49).subarray(0, 8)), "01 00 00 03 ff ff 00 31");
});

test("a codec 0 Frame is 648 bytes, with recognisable audio bytes by default", () => {
  const f = frame(1, 0, 2);
  assert.equal(f.byteLength, 648);
  assert.equal(f[8], (2 * 7 + 8) & 0xff);
});

test("frame takes a payload length or the payload bytes", () => {
  assert.equal(frame(1, 0, 0, 10).byteLength, 18);
  const f = frame(1, 0, 0, new Uint8Array([9, 8, 7]));
  assert.equal(hex(f), "01 00 00 01 00 00 00 00 09 08 07");
});

test("pcmFrame writes samples as signed 16-bit little-endian after the header", () => {
  const f = pcmFrame(2, 1, 3, Int16Array.from([1, -1, 0x1234, -32768]));
  assert.equal(hex(f), "01 00 00 02 00 01 00 03 01 00 ff ff 34 12 00 80");
});

test("readFrame reads the header and the samples back", () => {
  const samples = Int16Array.from({ length: 320 }, (_, i) => i * 100 - 16000);
  const got = readFrame(pcmFrame(4, 7, 9, samples).buffer);
  assert.deepEqual(
    { version: got.version, codec: got.codec, sender: got.sender, spurt: got.spurt, seq: got.seq },
    { version: 1, codec: 0, sender: 4, spurt: 7, seq: 9 },
  );
  assert.deepEqual([...got.samples], [...samples]);
});

test("readFrame rejects what the spec says a decoder must reject", () => {
  assert.equal(readFrame(new Uint8Array(7).buffer), null);
  assert.equal(readFrame(new Uint8Array(1501).fill(1).buffer), null);
  assert.equal(readFrame(new Uint8Array([2, 0, 0, 1, 0, 0, 0, 0]).buffer), null);
});

test("readFrame works on a Frame that is a view into a bigger buffer", () => {
  const big = new Uint8Array(100);
  big.set(pcmFrame(1, 0, 5, Int16Array.from([7, 8])), 10);
  const got = readFrame(big.subarray(10, 22));
  assert.equal(got.seq, 5);
  assert.deepEqual([...got.samples], [7, 8]);
});
