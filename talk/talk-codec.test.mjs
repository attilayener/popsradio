// Codec 1 (Opus) on the browser Radio, at its pure seams (#56; docs/protocol.md "Codecs").
// The real WebCodecs encoder and decoder are swapped for fakes here.
// Run: node --test talk/talk-codec.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseSendCodec, toPcm16, Receiver, codecSource } from "./talk-codec.js";
import { Radio } from "./talk-radio.js";
import { readFrame, PCM_BYTES } from "./talk-wire.js";

const pcm = (n) => new Uint8Array(PCM_BYTES).fill(n);
const f0 = (sender, spurt, seq, n = seq) => ({ codec: 0, sender, spurt, seq, audio: pcm(n) });
const f1 = (sender, spurt, seq) => ({ codec: 1, sender, spurt, seq, audio: new Uint8Array([0xfc, seq]) });

// --- The send switch -------------------------------------------------------------

test("the send codec is 0 unless switched to 1, and ?codec= is remembered both ways", () => {
  assert.deepEqual(chooseSendCodec(null, ""), { codec: 0, save: null }, "default: codec 0");
  assert.deepEqual(chooseSendCodec("1", ""), { codec: 1, save: "1" }, "?codec=1 turns it on, remembered");
  assert.deepEqual(chooseSendCodec(null, "1"), { codec: 1, save: null }, "remembered on the next visit");
  assert.deepEqual(chooseSendCodec("0", "1"), { codec: 0, save: "0" }, "?codec=0 goes back to codec 0, remembered");
  assert.deepEqual(chooseSendCodec("opus", "0"), { codec: 0, save: null }, "anything else is ignored");
  assert.deepEqual(chooseSendCodec(null, "2"), { codec: 0, save: null }, "an unknown remembered value is codec 0");
});

// --- Decoded samples to the player's 16 kHz PCM ----------------------------------

test("decoded samples become a 640-byte 16 kHz Frame, from 16 kHz or 48 kHz", () => {
  const at16 = new Float32Array(320).fill(0.5);
  const out = toPcm16(at16, 16000);
  assert.equal(out.byteLength, 640);
  assert.equal(new DataView(out.buffer).getInt16(0, true), 16384);
  const at48 = new Float32Array(960).map((_, i) => (i < 480 ? -0.25 : 0.25));
  const down = new DataView(toPcm16(at48, 48000).buffer);
  assert.equal(toPcm16(at48, 48000).byteLength, 640);
  assert.equal(down.getInt16(0, true), -8192);
  assert.equal(down.getInt16(319 * 2, true), 8192);
  assert.equal(new DataView(toPcm16(new Float32Array(320).fill(2), 16000).buffer).getInt16(0, true), 32767, "clipped");
});

// --- Receiving: codec 0 and codec 1 to the player, in order ----------------------

/** A fake decoder: decode() is held until the test calls out() or fail(). */
function fakeDecoders() {
  const made = [];
  const make = (output, error) => {
    const d = {
      pending: [], closed: false, flushes: 0,
      decode(seq, bytes) { this.pending.push({ seq, bytes }); },
      close() { this.closed = true; },
      flush() { this.flushes++; return Promise.resolve(); },
      out(n = this.pending.length) {
        for (const p of this.pending.splice(0, n)) output(p.seq, new Float32Array(320).fill(p.bytes[1] / 100), 16000);
      },
      fail() { this.pending = []; error(new Error("Decoding error")); },
    };
    made.push(d);
    return d;
  };
  return { made, make };
}

function receiver(opts = {}) {
  const played = [];
  const { made, make } = fakeDecoders();
  const notes = [];
  const r = new Receiver({
    out: { frame: (f) => played.push(["frame", f.sender, f.spurt, f.seq, f.codec, f.audio.byteLength]), end: (who) => played.push(["end", who]) },
    makeDecoder: make,
    onUnsupported: () => notes.push("unsupported"),
    ...opts,
  });
  return { r, played, made, notes };
}

test("codec 0 Frames pass straight through to the player", () => {
  const { r, played, made } = receiver();
  r.frame(f0(2, 0, 0));
  r.frame(f0(2, 0, 1));
  r.end(2);
  assert.deepEqual(played, [["frame", 2, 0, 0, 0, 640], ["frame", 2, 0, 1, 0, 640], ["end", 2]]);
  assert.equal(made.length, 0, "no decoder for codec 0");
});

test("codec 1 Frames are decoded and reach the player as 16 kHz PCM, with end after the last", () => {
  const { r, played, made } = receiver();
  r.frame(f1(2, 5, 0));
  r.frame(f1(2, 5, 1));
  r.end(2);
  assert.deepEqual(played, [], "nothing until decoded: end waits too");
  made[0].out();
  assert.deepEqual(played, [["frame", 2, 5, 0, 0, 640], ["frame", 2, 5, 1, 0, 640], ["end", 2]]);
});

test("a codec 0 Turn after a codec 1 Turn waits its turn, so order is kept", () => {
  const { r, played, made } = receiver();
  r.frame(f1(2, 5, 0));
  r.end(2);
  r.frame(f0(3, 0, 0));
  assert.deepEqual(played, []);
  made[0].out();
  assert.deepEqual(played.map((p) => p.slice(0, 4)), [["frame", 2, 5, 0], ["end", 2], ["frame", 3, 0, 0]]);
});

test("the decoder is reset for each Turn: a new sender or spurt gets a fresh one", async () => {
  const { r, made } = receiver();
  r.frame(f1(2, 5, 0));
  made[0].out();
  r.frame(f1(2, 5, 1));
  assert.equal(made.length, 1, "same Turn, same decoder");
  made[0].out();
  r.frame(f1(2, 6, 0));
  assert.equal(made.length, 2, "next spurt: a fresh decoder");
  await new Promise((res) => setImmediate(res));
  assert.ok(made[0].closed, "the old one is closed, once it has given back what it held");
  r.frame(f1(3, 6, 0));
  assert.equal(made.length, 3, "another sender: a fresh decoder");
});

test("a missing seq plays nothing for it: the player's gap is silence", () => {
  const { r, played, made } = receiver();
  for (const seq of [0, 1, 3]) r.frame(f1(2, 5, seq));
  made[0].out();
  assert.deepEqual(played.map((p) => p[3]), [0, 1, 3]);
});

test("a Frame the decoder rejects is dropped, and the Turn carries on with a new decoder", () => {
  const { r, played, made } = receiver();
  r.frame(f1(2, 5, 0));
  made[0].out();
  r.frame(f1(2, 5, 1));
  made[0].fail();
  r.frame(f1(2, 5, 2));
  assert.equal(made.length, 2, "a new decoder after the error");
  made[1].out();
  assert.deepEqual(played.map((p) => p[3]), [0, 2], "seq 1 dropped");
});

test("a decode that never comes back doesn't hold up what follows once the Turn ends", async () => {
  const { r, played, made } = receiver();
  r.frame(f1(2, 5, 0));
  r.frame(f1(2, 5, 1));
  made[0].out(1); // seq 1 never comes out
  r.end(2);
  r.frame(f0(3, 0, 0));
  assert.deepEqual(played.map((p) => p.slice(0, 4)), [["frame", 2, 5, 0]]);
  await new Promise((res) => setImmediate(res)); // the decoder's flush resolves
  assert.equal(made[0].flushes, 1);
  assert.deepEqual(played.map((p) => p.slice(0, 4)), [["frame", 2, 5, 0], ["end", 2], ["frame", 3, 0, 0]]);
});

test("the next Turn's decoder doesn't drop the last Turn's Frames still being decoded", async () => {
  const { r, played, made } = receiver();
  r.frame(f1(2, 5, 0));
  r.frame(f1(2, 5, 1));
  r.end(2);
  r.frame(f1(3, 0, 0)); // the next Turn's Pre-roll, straight after
  assert.equal(made.length, 2);
  made[0].out(); // the last Turn's decoder still gives back what it held
  made[1].out();
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(played.map((p) => p.slice(0, 4)), [["frame", 2, 5, 0], ["frame", 2, 5, 1], ["end", 2], ["frame", 3, 0, 0]]);
  assert.ok(made[0].closed, "then it is closed");
});

test("where Opus can't be decoded, codec 1 Frames are dropped with one note, and codec 0 still plays", () => {
  const { r, played, notes } = receiver({ makeDecoder: null });
  r.frame(f1(2, 5, 0));
  r.frame(f1(2, 5, 1));
  r.end(2);
  r.frame(f0(3, 0, 0));
  assert.deepEqual(notes, ["unsupported"], "one note");
  assert.deepEqual(played.map((p) => p.slice(0, 4)), [["end", 2], ["frame", 3, 0, 0]]);
});

test("an unknown codec is dropped", () => {
  const { r, played } = receiver();
  r.frame({ ...f0(2, 0, 0), codec: 7 });
  assert.deepEqual(played, []);
});

// --- Sending: the codec switch, Opus Frames and Pre-roll -------------------------

/**
 * A fake encoder: each 640-byte Frame of PCM comes out as a 60-byte packet starting
 * with its first byte: at once, or with { async: true } only on out() or flush(),
 * as WebCodecs gives them back later.
 */
function fakeEncoders({ async = false } = {}) {
  const made = [];
  const make = (onPacket) => {
    const e = {
      closed: false, inputs: 0, held: [],
      encode(p) {
        this.inputs++;
        const pkt = new Uint8Array(60);
        pkt[0] = p[0];
        if (async) this.held.push(pkt);
        else if (!this.closed) onPacket(pkt);
      },
      out() { for (const pkt of this.held.splice(0)) if (!this.closed) onPacket(pkt); },
      flush() { return Promise.resolve().then(() => this.out()); },
      close() { this.closed = true; this.held = []; },
    };
    made.push(e);
    return e;
  };
  return { made, make };
}

class FakeWS {
  static last = null;
  constructor() { this.readyState = 0; this.protocol = "overline.v1"; this.sent = []; FakeWS.last = this; }
  send(d) { this.sent.push(typeof d === "string" ? JSON.parse(d) : { ...readFrame(d.buffer), bytes: d.byteLength }); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  from(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
  frames() { return this.sent.filter((m) => m.seq !== undefined); }
}

function sendingRadio(codecSetting, encOpts) {
  const mic = { push: null, start(p) { this.push = p; }, stop() { this.push = null; } };
  const enc = fakeEncoders(encOpts);
  const sent = [];
  const setting = { codec: codecSetting };
  const source = codecSource(mic, { codec: () => setting.codec, makeEncoder: enc.make });
  const r = new Radio({ base: "http://x", token: "t", channel: "c", name: "Me", source, WebSocketImpl: FakeWS, onSent: (t) => sent.push(t) });
  r.start();
  const ws = FakeWS.last;
  ws.open();
  ws.from({ t: "joined", v: 1, you: 1, members: [{ id: 1, name: "Me" }], talking: null });
  return { r, ws, mic, enc, sent, setting };
}

function turn({ r, ws, mic }, frames, { preroll = 0 } = {}) {
  r.press();
  for (let i = 0; i < preroll; i++) mic.push(pcm(10 + i));
  ws.from({ t: "granted" });
  for (let i = preroll; i < frames; i++) mic.push(pcm(10 + i));
  r.release();
  ws.from({ t: "end", who: 1, reason: "end" });
}

test("by default the Radio sends codec 0, as before", () => {
  const s = sendingRadio(0);
  turn(s, 3);
  const frames = s.ws.frames();
  assert.deepEqual(frames.map((f) => [f.codec, f.seq, f.bytes]), [[0, 0, 648], [0, 1, 648], [0, 2, 648]]);
  assert.equal(s.enc.made.length, 0, "no encoder made");
  assert.equal(s.sent[0].frames.length, 3);
  s.r.stop();
});

test("switched to codec 1, each Frame is one Opus packet with codec 1, Pre-roll too, from seq 0", () => {
  const s = sendingRadio(1);
  turn(s, 5, { preroll: 2 });
  const frames = s.ws.frames();
  assert.deepEqual(frames.map((f) => [f.codec, f.seq, f.bytes, f.audio[0]]),
    [[1, 0, 68, 10], [1, 1, 68, 11], [1, 2, 68, 12], [1, 3, 68, 13], [1, 4, 68, 14]], "Pre-roll held as encoded Frames, sent first");
  assert.deepEqual(s.sent[0].frames.map((p) => [p.byteLength, p[0]]), [[640, 10], [640, 11], [640, 12], [640, 13], [640, 14]],
    "the Transcript still gets the captured 16 kHz PCM, Pre-roll included");
  s.r.stop();
});

test("letting go sends the packets still in the encoder, then end; the Transcript has all the PCM", async () => {
  const s = sendingRadio(1, { async: true });
  s.r.press();
  s.ws.from({ t: "granted" });
  for (let i = 0; i < 3; i++) s.mic.push(pcm(10 + i));
  s.enc.made[0].out();
  s.mic.push(pcm(13)); // still in the encoder when the button comes up
  s.mic.push(pcm(14));
  s.r.release();
  assert.equal(s.mic.push, null, "the microphone stops at once");
  await new Promise((res) => setImmediate(res));
  const kinds = s.ws.sent.filter((m) => m.t === "end" || m.seq !== undefined).map((m) => m.t ?? m.seq);
  assert.deepEqual(kinds, [0, 1, 2, 3, 4, "end"], "every packet, then end");
  s.ws.from({ t: "end", who: 1, reason: "end" });
  assert.deepEqual(s.sent[0].frames.map((p) => p[0]), [10, 11, 12, 13, 14]);
  assert.ok(s.enc.made[0].closed);
  s.r.stop();
});

test("let go before granted, the packets still in the encoder join the Pre-roll", async () => {
  const s = sendingRadio(1, { async: true });
  s.r.press();
  s.mic.push(pcm(10));
  s.mic.push(pcm(11));
  s.r.release();
  await new Promise((res) => setImmediate(res));
  s.ws.from({ t: "granted" });
  const kinds = s.ws.sent.filter((m) => m.t === "end" || m.seq !== undefined).map((m) => m.t ?? [m.seq, m.codec]);
  assert.deepEqual(kinds, [[0, 1], [1, 1], "end"]);
  s.r.stop();
});

test("each Turn has a fresh encoder, closed when the Turn stops", () => {
  const s = sendingRadio(1);
  turn(s, 2);
  turn(s, 2);
  assert.equal(s.enc.made.length, 2);
  assert.ok(s.enc.made.every((e) => e.closed));
  s.r.stop();
});

test("a denied press throws away the encoded Pre-roll and the encoder", () => {
  const s = sendingRadio(1);
  s.r.press();
  s.mic.push(pcm(1));
  s.ws.from({ t: "denied", who: 2 });
  assert.ok(s.enc.made[0].closed, "encoder state gone");
  s.r.release();
  assert.equal(s.ws.frames().length, 0);
  s.r.stop();
});

test("switching 1 → 0 sends codec 0 Frames from the next Turn, and 0 → 1 back again", () => {
  const s = sendingRadio(1);
  turn(s, 2);
  s.setting.codec = 0; // ?codec=0, or localStorage talk-codec = 0
  turn(s, 2);
  s.setting.codec = 1;
  turn(s, 2);
  const bySpurt = Object.groupBy(s.ws.frames(), (f) => f.spurt);
  assert.deepEqual(Object.values(bySpurt).map((fs) => fs.map((f) => [f.codec, f.bytes])),
    [[[1, 68], [1, 68]], [[0, 648], [0, 648]], [[1, 68], [1, 68]]]);
  assert.equal(s.enc.made.length, 2, "no encoder for the codec 0 Turn");
  s.r.stop();
});

test("where Opus can't be encoded, codec 1 falls back to codec 0", (t) => {
  t.mock.method(console, "warn", () => {});
  const mic = { push: null, start(p) { this.push = p; }, stop() { this.push = null; } };
  const source = codecSource(mic, { codec: () => 1, makeEncoder: null });
  const got = [];
  source.start((x) => got.push(x));
  mic.push(pcm(3));
  assert.equal(got[0].byteLength, 640, "plain codec 0 PCM");
});

test("an encoder error mid-Turn carries on in codec 0 for the rest of that Turn", (t) => {
  t.mock.method(console, "warn", () => {});
  const mic = { push: null, start(p) { this.push = p; }, stop() { this.push = null; } };
  let fail;
  const makeEncoder = (onPacket, onError) => {
    fail = onError;
    return { encode() { onPacket(new Uint8Array(60)); }, close() {} };
  };
  const source = codecSource(mic, { codec: () => 1, makeEncoder });
  const got = [];
  source.start((x) => got.push(x));
  mic.push(pcm(1));
  fail(new Error("boom"));
  mic.push(pcm(2));
  assert.equal(got[0].codec, 1);
  assert.equal(got[1].byteLength, 640);
});
