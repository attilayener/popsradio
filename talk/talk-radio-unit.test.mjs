// The browser Radio against a fake WebSocket: each answer to floor and end must reach
// the Turn it answers. Run: node --test talk/talk-radio-unit.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Radio, STATES } from "./talk-radio.js";
import { readFrame, safeBase, PCM_BYTES } from "./talk-wire.js";

const pcm = (n) => new Uint8Array(PCM_BYTES).fill(n);

class FakeWS {
  static last = null;
  constructor(url, protocols) { this.url = url; this.protocols = protocols; this.protocol = ""; this.readyState = 0; this.sent = []; FakeWS.last = this; }
  send(d) { this.sent.push(typeof d === "string" ? JSON.parse(d) : readFrame(d.buffer)); }
  // Like a browser's: only 1000 and 3000 to 4999 may be sent.
  close(code) {
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) throw new Error("InvalidAccessError");
    this.closedWith = code ?? null;
    this.readyState = 3;
  }
  open(protocol = "overline.v1") { this.protocol = protocol; this.readyState = 1; this.onopen?.(); }
  from(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
  floors() { return this.sent.filter((m) => m.t === "floor").length; }
  ends() { return this.sent.filter((m) => m.t === "end").length; }
  frames() { return this.sent.filter((m) => m.seq !== undefined); }
}

function fakeRadio(opts = {}) {
  const source = { push: null, start(p) { this.push = p; }, stop() { this.push = null; } };
  const r = new Radio({ base: "http://x", token: "t", channel: "c", name: "Me", source, WebSocketImpl: FakeWS, ...opts });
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

// Transcripts (#105): the Talker sends its own Turn; everyone shows the service's transcript.

function sentRadio() {
  const sent = [];
  const transcripts = [];
  const f = fakeRadio({ onSent: (t) => sent.push(t), onTranscript: (t) => transcripts.push(t) });
  return { ...f, sent, transcripts };
}

test("when our own Turn ends, its sent Frames come out once, Pre-roll first, in seq order", () => {
  const { r, ws, source, sent } = sentRadio();
  r.press();
  source.push(pcm(1));
  source.push(pcm(2)); // Pre-roll
  ws.from({ t: "granted" });
  source.push(pcm(3));
  r.release();
  assert.equal(sent.length, 0, "not until the service's end comes back");
  ws.from({ t: "end", who: 1, reason: "end" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].who, 1);
  assert.equal(sent[0].spurt, 0);
  assert.deepEqual(sent[0].frames.map((a) => a[0]), [1, 2, 3]);
  assert.deepEqual(ws.frames().map((f) => f.audio[0]), [1, 2, 3], "the same Frames that went");
  ws.from({ t: "end", who: 1, reason: "end" });
  assert.equal(sent.length, 1, "only once");
  r.stop();
});

test("a Turn the service ends (silence, limit) is sent too, with its own spurt", () => {
  const { r, ws, source, sent } = sentRadio();
  r.press();
  ws.from({ t: "granted" });
  source.push(pcm(5));
  r.release();
  ws.from({ t: "end", who: 1, reason: "end" }); // spurt 0
  r.press();
  ws.from({ t: "granted" });
  source.push(pcm(6));
  ws.from({ t: "end", who: 1, reason: "silence" }); // spurt 1, button still down
  r.release();
  assert.deepEqual(sent.map((t) => [t.spurt, t.frames.map((a) => a[0])]), [[0, [5]], [1, [6]]]);
  r.stop();
});

test("a press let go before the grant still sends its Pre-roll", () => {
  const { r, ws, source, sent } = sentRadio();
  r.press();
  source.push(pcm(7));
  r.release();
  ws.from({ t: "granted" }); // Pre-roll, then end
  ws.from({ t: "end", who: 1, reason: "end" });
  assert.deepEqual(sent.map((t) => t.frames.map((a) => a[0])), [[7]]);
  r.stop();
});

test("nothing is sent for a denied press, someone else's Turn, or a drop", () => {
  const { r, ws, source, sent } = sentRadio();
  r.press();
  source.push(pcm(1));
  ws.from({ t: "denied", who: 2 });
  r.release();
  ws.from({ t: "talking", who: 2 });
  ws.from({ t: "end", who: 2, reason: "end" });
  r.press();
  ws.from({ t: "granted" });
  source.push(pcm(2));
  ws.onclose({ code: 1006 }); // dropped mid-Turn: no longer a Member, so nobody would see it
  r.stop();
  assert.equal(sent.length, 0);
});

test("a transcript comes out with the Talker's name, our own included", () => {
  const { r, ws, transcripts } = sentRadio();
  ws.from({ t: "member", id: 2, name: "Nana", present: true });
  ws.from({ t: "transcript", who: 2, spurt: 4, text: "Dinner's at six", at: 10 });
  ws.from({ t: "transcript", who: 1, spurt: 0, text: " On my way ", at: 20 });
  ws.from({ t: "transcript", who: 9, spurt: 0, text: "Hello", at: 30 }); // no name: a service from before #119
  assert.deepEqual(transcripts, [
    { who: 2, spurt: 4, name: "Nana", text: "Dinner's at six", at: 10, you: false },
    { who: 1, spurt: 0, name: "Me", text: "On my way", at: 20, you: true },
    { who: 9, spurt: 0, name: "Someone", text: "Hello", at: 30, you: false },
  ]);
  r.stop();
});

test("a Talker who left before their transcript came keeps their name", () => {
  const { r, ws, transcripts } = sentRadio();
  ws.from({ t: "member", id: 2, name: "Nana", present: true });
  ws.from({ t: "member", id: 2, present: false });
  ws.from({ t: "transcript", who: 2, spurt: 0, text: "Bye" });
  assert.equal(transcripts[0].name, "Nana");
  r.stop();
});

test("a transcript without text or who is ignored", () => {
  const { r, ws, transcripts } = sentRadio();
  ws.from({ t: "transcript", who: 1, spurt: 0 });
  ws.from({ t: "transcript", spurt: 0, text: "x" });
  ws.from({ t: "transcript", who: 1, spurt: 0, text: 5 });
  assert.equal(transcripts.length, 0);
  r.stop();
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

// Screen rules from #112 (docs/protocol.md, "What clients show and play").

function watchedRadio(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const states = [];
  const f = fakeRadio({ onChange: (v) => states.push(v.state) });
  states.length = 0; // only what the screen shows from here on
  return { ...f, states };
}

test("a drop shorter than 2 s keeps the screen", (t) => {
  const { r, ws, states } = watchedRadio(t);
  ws.from({ t: "talking", who: 2 });
  assert.equal(r.view().state, STATES.LISTENING);
  ws.onclose({ code: 1006 });
  t.mock.timers.tick(1999);
  assert.equal(r.view().state, STATES.LISTENING, "still the screen from before the drop");
  r.networkUp(); // rejoin now, whatever the backoff said
  const ws2 = FakeWS.last;
  assert.notEqual(ws2, ws, "a new connection");
  ws2.open();
  ws2.from({ t: "joined", v: 1, you: 1, members: [{ id: 1, name: "Me" }], talking: null });
  assert.equal(r.view().state, STATES.READY);
  t.mock.timers.tick(5000);
  assert.equal(r.view().state, STATES.READY, "the old drop's 2 s running out changes nothing");
  assert.ok(!states.includes(STATES.CONNECTING) && !states.includes(STATES.NOT_CONNECTED), `showed ${states}`);
  r.stop();
});

test("a drop longer than 2 s shows CONNECTING, and stays there while rejoining fails", (t) => {
  const { r, ws, states } = watchedRadio(t);
  ws.onclose({ code: 1006 });
  assert.equal(r.view().state, STATES.READY);
  t.mock.timers.tick(2000);
  assert.equal(r.view().state, STATES.CONNECTING);
  assert.match(r.view().note, /Trying again/);
  FakeWS.last.onclose({ code: 1006 }); // the rejoin failed too: no second 2 s of the old screen
  assert.equal(r.view().state, STATES.CONNECTING);
  assert.ok(!states.includes(STATES.NOT_CONNECTED), `showed ${states}`);
  r.stop();
});

test("a press with no connection shows NOT CONNECTED, during a short drop too", (t) => {
  const { r, ws } = watchedRadio(t);
  ws.onclose({ code: 1006 });
  r.press();
  assert.equal(r.view().state, STATES.NOT_CONNECTED);
  t.mock.timers.tick(2000);
  assert.equal(r.view().state, STATES.NOT_CONNECTED, "for as long as the button is down");
  r.release();
  assert.equal(r.view().state, STATES.CONNECTING);
  r.stop();
});

test("the talking note and the LISTENING name use the last-seen name after a Member leaves and rejoins unnamed", () => {
  const { r, ws } = fakeRadio();
  ws.from({ t: "member", id: 2, name: "Nana", present: true });
  ws.from({ t: "member", id: 2, present: false });
  ws.from({ t: "member", id: 2, present: true }); // back, with no name
  ws.from({ t: "talking", who: 2 });
  assert.equal(r.view().talkerName, "Nana");
  r.press();
  ws.from({ t: "denied", who: 2 });
  assert.equal(r.view().state, STATES.WAIT);
  assert.equal(r.view().note, "Nana is talking");
  r.release();
  ws.from({ t: "end", who: 2, reason: "end" });
  ws.from({ t: "talking", who: 7 }); // never seen
  assert.equal(r.view().talkerName, "Someone");
  r.press();
  ws.from({ t: "denied", who: 7 });
  assert.equal(r.view().note, "Someone is talking");
  r.stop();
});

// The overline.v1 subprotocol (#152, docs/protocol.md "Subprotocol").

function bareRadio() {
  const r = new Radio({ base: "http://x", token: "t", channel: "c", name: "Me", source: null, WebSocketImpl: FakeWS });
  r.start();
  return { r, ws: FakeWS.last };
}

test("the Radio offers overline.v1 when it connects", () => {
  const { r, ws } = fakeRadio();
  assert.deepEqual(ws.protocols, ["overline.v1"]);
  assert.equal(r.view().state, STATES.READY);
  r.stop();
});

test("a subprotocol the Radio didn't offer fails the connection, and it tries again", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  const { r, ws } = bareRadio();
  ws.open("overline.v2");
  assert.equal(ws.readyState, 3, "closed");
  assert.match(r.view().note, /overline\.v2/);
  t.mock.timers.tick(2000);
  assert.notEqual(FakeWS.last, ws, "reconnects with the usual backoff");
  assert.deepEqual(FakeWS.last.protocols, ["overline.v1"]);
  r.stop();
});

test("joined's v not matching the agreed version closes as a protocol error and reconnects", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const warn = t.mock.method(console, "warn", () => {});
  const { r, ws } = bareRadio();
  ws.open("overline.v1");
  ws.from({ t: "joined", v: 2, you: 1, members: [{ id: 1, name: "Me" }], talking: null });
  assert.equal(ws.readyState, 3, "closed");
  assert.equal(r.you, 0, "not a Member");
  assert.ok(warn.mock.calls.some((c) => /joined/.test(c.arguments.join(" "))), "logged");
  t.mock.timers.tick(2000);
  assert.notEqual(FakeWS.last, ws, "reconnects");
  r.stop();
});

test("a service that answers no subprotocol fails the connection too", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  const { r, ws } = bareRadio();
  ws.open("");
  assert.equal(ws.readyState, 3, "closed");
  assert.match(r.view().note, /no subprotocol/);
  r.stop();
});

test("a service that keeps breaking the agreement is retried ever more slowly", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  t.mock.method(Math, "random", () => 0);
  const { r } = bareRadio();
  const waits = [];
  for (let i = 0; i < 4; i++) {
    const ws = FakeWS.last;
    ws.open("overline.v1");
    ws.from({ t: "joined", v: 2, you: 1, members: [], talking: null });
    let ms = 0;
    while (FakeWS.last === ws) t.mock.timers.tick(250), (ms += 250);
    waits.push(ms);
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
  r.stop();
});
