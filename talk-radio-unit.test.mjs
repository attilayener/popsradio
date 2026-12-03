// The browser Radio against a fake WebSocket: each answer to floor and end must reach
// the Turn it answers. Run: node --test talk-radio-unit.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Radio, STATES } from "./talk-radio.js";
import { readFrame, safeBase, PCM_BYTES } from "./talk-wire.js";

const pcm = (n) => new Uint8Array(PCM_BYTES).fill(n);

class FakeWS {
  static last = null;
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; FakeWS.last = this; }
  send(d) { this.sent.push(typeof d === "string" ? JSON.parse(d) : readFrame(d.buffer)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  from(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
  floors() { return this.sent.filter((m) => m.t === "floor").length; }
  ends() { return this.sent.filter((m) => m.t === "end").length; }
  frames() { return this.sent.filter((m) => m.seq !== undefined); }
}

function fakeRadio() {
  const source = { push: null, start(p) { this.push = p; }, stop() { this.push = null; } };
  const r = new Radio({ base: "http://x", token: "t", channel: "c", name: "Me", source, WebSocketImpl: FakeWS });
  r.start();
  const ws = FakeWS.last;
  ws.open();
  ws.from({ t: "joined", v: 1, you: 1, members: [{ id: 1, name: "Me" }], talking: null });
  return { r, ws, source };
}

test("a late end for the last Turn doesn't end the next one", () => {
  const { r, ws, source } = fakeRadio();
  r.press();
  ws.from({ t: "granted" });
  source.push(pcm(1));
  r.release(); // sends end; the service's end hasn't come back yet
  r.press();
  source.push(pcm(2)); // the new Turn's Pre-roll
  assert.equal(ws.floors(), 1, "floor for the new Turn waits for the old Turn's end");
  ws.from({ t: "end", who: 1, reason: "end" }); // the late end, for the old Turn
  assert.ok(source.push, "the new Turn's source keeps running");
  assert.equal(ws.floors(), 2, "then floor goes");
  source.push(pcm(3));
  ws.from({ t: "granted" });
  assert.equal(r.view().state, STATES.TALKING);
  const newFrames = ws.frames().filter((f) => f.spurt === 1);
  assert.deepEqual(newFrames.map((f) => [f.seq, f.audio[0]]), [[0, 2], [1, 3]], "its Pre-roll goes, from seq 0");
  r.stop();
});

test("a second press while the first floor is unanswered waits for that answer", () => {
  const { r, ws, source } = fakeRadio();
  r.press();
  source.push(pcm(1));
  r.release(); // before granted: its Pre-roll and end go once granted comes
  r.press();
  source.push(pcm(2));
  assert.equal(ws.floors(), 1);
  ws.from({ t: "granted" }); // answers the first press
  assert.deepEqual(ws.frames().map((f) => [f.spurt, f.seq]), [[0, 0]], "the first Turn's Pre-roll");
  assert.equal(ws.sent.at(-1).t, "end", "then its end");
  assert.equal(ws.floors(), 1, "the second floor still waits, for that end");
  ws.from({ t: "end", who: 1, reason: "end" });
  assert.equal(ws.floors(), 2);
  ws.from({ t: "granted" });
  assert.deepEqual(ws.frames().filter((f) => f.spurt === 1).map((f) => [f.seq, f.audio[0]]), [[0, 2]]);
  assert.equal(r.view().state, STATES.TALKING);
  r.stop();
});

test("a denied answer reaches the press it answers", () => {
  const { r, ws, source } = fakeRadio();
  r.press();
  r.release();
  r.press(); // its floor waits for the first answer
  ws.from({ t: "denied", who: 2 }); // answers the first press
  assert.equal(ws.floors(), 2, "the held press now asks");
  assert.ok(source.push, "and keeps its Pre-roll running");
  assert.notEqual(r.view().state, STATES.WAIT);
  ws.from({ t: "denied", who: 2 });
  assert.equal(r.view().state, STATES.WAIT);
  r.stop();
});

test("the service ending the Turn we hold (silence, limit) stops it", () => {
  const { r, ws, source } = fakeRadio();
  r.press();
  ws.from({ t: "granted" });
  ws.from({ t: "end", who: 1, reason: "limit" });
  assert.equal(source.push, null);
  r.release();
  assert.equal(ws.ends(), 0, "no end for a Turn already ended");
  r.stop();
});

test("a released press whose floor never got sent sends nothing once it's let go and answered", () => {
  const { r, ws } = fakeRadio();
  r.press();
  ws.from({ t: "granted" });
  r.release();
  r.press();
  r.release(); // let go before its floor was even sent
  ws.from({ t: "end", who: 1, reason: "end" });
  assert.equal(ws.floors(), 2, "it still asks, to send its Pre-roll");
  ws.from({ t: "granted" });
  assert.equal(ws.ends(), 2, "then ends");
  r.stop();
});

test("after a drop, nothing is owed: the next press asks at once", () => {
  const { r, ws } = fakeRadio();
  r.press(); // floor owed
  ws.onclose({ code: 1006 });
  r.release();
  r.stop();
  assert.equal(ws.floors(), 1);
});

test("safeBase: only our service, or this laptop, gets the token", () => {
  const D = "https://pops-api.chrisbarlow.nz";
  assert.equal(safeBase(null), D);
  assert.equal(safeBase(""), D);
  assert.equal(safeBase("https://pops-api.chrisbarlow.nz"), D);
  assert.equal(safeBase("wss://pops-api.chrisbarlow.nz/"), "wss://pops-api.chrisbarlow.nz");
  assert.equal(safeBase("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  assert.equal(safeBase("ws://localhost:8788/"), "ws://localhost:8788");
  for (const bad of [
    "https://evil.example", "http://pops-api.chrisbarlow.nz", "https://pops-api.chrisbarlow.nz.evil.example",
    "https://pops-api.chrisbarlow.nz@evil.example", "http://127.0.0.1.evil.example", "https://localhost:8787",
    "http://localhost@evil.example", "http://localhost:80@evil.example/", "javascript:alert(1)", "//evil.example",
  ]) {
    assert.equal(safeBase(bad), D, bad);
  }
});
