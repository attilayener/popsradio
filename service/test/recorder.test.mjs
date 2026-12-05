// Unit tests for the recorder's pure parts (node --test).
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { wav, assembleTurn, Recorder, fileName, keepAlive } from "./recorder.mjs";
import { pcmFrame, frame } from "./radio.mjs";
import { oggOpus, oggPackets } from "./opus-talker.mjs";

const filled = (v, n = 320) => new Int16Array(n).fill(v);

test("wav writes a 16 kHz mono 16-bit PCM header, then the samples little-endian", () => {
  const out = wav(Int16Array.from([1, -2, 300]));
  const v = new DataView(out.buffer);
  const text = (at, n) => String.fromCharCode(...out.subarray(at, at + n));
  assert.equal(out.byteLength, 44 + 6);
  assert.equal(text(0, 4), "RIFF");
  assert.equal(v.getUint32(4, true), 36 + 6);
  assert.equal(text(8, 8), "WAVEfmt ");
  assert.equal(v.getUint32(16, true), 16); // fmt chunk size
  assert.equal(v.getUint16(20, true), 1); // PCM
  assert.equal(v.getUint16(22, true), 1); // mono
  assert.equal(v.getUint32(24, true), 16000);
  assert.equal(v.getUint32(28, true), 32000); // bytes a second
  assert.equal(v.getUint16(32, true), 2); // bytes a sample
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(text(36, 4), "data");
  assert.equal(v.getUint32(40, true), 6);
  assert.deepEqual([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true)], [1, -2, 300]);
});

test("a Turn puts each Frame at its seq, with silence for a missing seq, and reports the gap", () => {
  const t = assembleTurn(new Map([[0, filled(1)], [1, filled(2)], [3, filled(4)]]));
  assert.equal(t.samples.length, 4 * 320);
  assert.equal(t.samples[320 * 2], 0);
  assert.equal(t.samples[320 * 2 + 319], 0);
  assert.equal(t.samples[320 * 3], 4);
  assert.equal(t.frames, 3);
  assert.deepEqual(t.gaps, [{ from: 2, to: 2 }]);
  assert.equal(t.seconds, 0.08);
});

test("a Turn missing its first Frames starts with silence, so its length stays right", () => {
  const t = assembleTurn(new Map([[2, filled(3)]]));
  assert.equal(t.samples.length, 3 * 320);
  assert.deepEqual(t.gaps, [{ from: 0, to: 1 }]);
});

test("the Recorder splits Turns on end, and on a new sender or spurt, and names the Talker", () => {
  const turns = [];
  const rec = new Recorder((turn) => turns.push(turn));
  rec.control({ t: "joined", you: 3, members: [{ id: 1, name: "R1 B" }, { id: 3, name: "Recorder" }], talking: null });
  rec.control({ t: "member", id: 2, name: "Chris", present: true });
  rec.control({ t: "talking", who: 1 });
  rec.frame(pcmFrame(1, 0, 0, filled(5)));
  rec.frame(pcmFrame(1, 0, 1, filled(5)));
  rec.control({ t: "end", who: 1, reason: "end" });
  rec.frame(pcmFrame(2, 0, 0, filled(6)));
  rec.frame(pcmFrame(2, 1, 0, filled(7))); // a new spurt from the same sender is a new Turn
  rec.flush();
  assert.deepEqual(
    turns.map((t) => [t.talker, t.sender, t.spurt, t.frames, t.reason]),
    [["R1 B", 1, 0, 2, "end"], ["Chris", 2, 0, 1, null], ["Chris", 2, 1, 1, null]],
  );
});

test("the Recorder puts an out-of-order Frame in its place and ignores a repeat", () => {
  const turns = [];
  const rec = new Recorder((turn) => turns.push(turn));
  rec.frame(pcmFrame(1, 0, 1, filled(2)));
  rec.frame(pcmFrame(1, 0, 0, filled(1)));
  rec.frame(pcmFrame(1, 0, 1, filled(9)));
  rec.control({ t: "end", who: 1, reason: "end" });
  assert.equal(turns[0].frames, 2);
  assert.deepEqual([turns[0].samples[0], turns[0].samples[320]], [1, 2]);
  assert.equal(turns[0].talker, "id 1");
});

test("an end for nobody's Turn records nothing", () => {
  const turns = [];
  const rec = new Recorder((turn) => turns.push(turn));
  rec.control({ t: "end", who: 1, reason: "silence" });
  rec.flush();
  assert.equal(turns.length, 0);
});

test("the Recorder skips a Frame that isn't codec 0, says so, and keeps the Turn it's in", () => {
  const turns = [];
  const skipped = [];
  const rec = new Recorder((turn) => turns.push(turn), (why) => skipped.push(why));
  rec.frame(pcmFrame(1, 0, 0, filled(5)));
  rec.frame(frame(1, 0, 1, new Uint8Array(60), 1)); // an Opus Frame
  rec.frame(pcmFrame(1, 0, 2, filled(5)));
  rec.control({ t: "end", who: 1, reason: "end" });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].frames, 2);
  assert.ok(turns[0].samples.subarray(320, 640).every((s) => s === 0), "the skipped Frame is silence, not noise");
  assert.equal(skipped.length, 1);
  assert.match(skipped[0], /codec 1/);
});

test("with a codec 1 decoder, the Recorder decodes a Turn's packets together, in seq order, each to its seq (#303)", () => {
  const turns = [];
  const given = [];
  // A stand-in decoder: each packet's first byte, as 320 samples.
  const decodeOpus = (packets) => {
    given.push(packets.map((p) => p[0]));
    const out = new Int16Array(packets.length * 320);
    packets.forEach((p, i) => out.fill(p[0], i * 320, (i + 1) * 320));
    return out;
  };
  const rec = new Recorder((turn) => turns.push(turn), () => assert.fail("nothing is skipped"), decodeOpus);
  for (const seq of [0, 1, 3]) rec.frame(frame(1, 0, seq, Uint8Array.of(seq + 10, 0, 0), 1));
  rec.frame(frame(1, 0, 1, Uint8Array.of(99), 1)); // a repeat: ignored
  rec.control({ t: "end", who: 1, reason: "end" });
  assert.deepEqual(given, [[10, 11, 13]]);
  assert.equal(turns[0].frames, 3);
  assert.equal(turns[0].opus, 3);
  assert.deepEqual(turns[0].gaps, [{ from: 2, to: 2 }]);
  assert.deepEqual([0, 1, 2, 3].map((seq) => turns[0].samples[seq * 320]), [10, 11, 0, 13]);
});

test("oggOpus wraps codec 1 packets so oggPackets reads them back after the two headers", () => {
  const packets = [Buffer.alloc(60, 1), Buffer.alloc(300, 2), Buffer.alloc(255, 3)];
  const read = oggPackets(oggOpus(packets));
  assert.equal(read.length, 5);
  assert.equal(read[0].toString("latin1", 0, 8), "OpusHead");
  assert.equal(read[1].toString("latin1", 0, 8), "OpusTags");
  assert.deepEqual(read.slice(2), packets);
});

test("keepAlive pings every 30 s, and calls the link down if no pong comes within 10 s", () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    const sent = [];
    let down = 0;
    const k = keepAlive((m) => sent.push(m), () => down++);
    mock.timers.tick(29_999);
    assert.deepEqual(sent, []);
    mock.timers.tick(1);
    assert.deepEqual(sent, ['{"t":"ping"}']);
    mock.timers.tick(5_000);
    k.pong();
    mock.timers.tick(25_000); // the second ping, at 60 s
    assert.equal(sent.length, 2);
    assert.equal(down, 0, "a pong in time keeps the link up");
    mock.timers.tick(9_999);
    assert.equal(down, 0);
    mock.timers.tick(1);
    assert.equal(down, 1, "no pong within 10 s: the link is down");
    k.stop();
    mock.timers.tick(120_000);
    assert.equal(sent.length, 2, "stop ends the pings");
  } finally {
    mock.timers.reset();
  }
});

test("file names are the Talker's name and the spurt, safe for any file system", () => {
  assert.equal(fileName("R1 B", 3), "R1-B-spurt3.wav");
  assert.equal(fileName("Pop's radio/../x", 0), "Pop-s-radio-x-spurt0.wav");
});
