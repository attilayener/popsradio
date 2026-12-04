// The Channel's Transcribe / Private mode on the browser Radio (docs/protocol.md, "Private").
//   node --test talk/talk-private.test.mjs
// With BASE set, it also checks two Radios against a local Channel service:
//   cd service && npx wrangler dev --local --port 8790 --var "FAKE_TRANSCRIPT:Dinner's at six"
//   BASE=http://127.0.0.1:8790 node --test talk/talk-private.test.mjs
// The token comes from $TOKEN, or TEST_TOKEN in service/.dev.vars.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Radio, silentSource } from "./talk-radio.js";
import { sendTurn } from "./talk-transcript.js";
import { PCM_BYTES } from "./talk-wire.js";
import { privateChip } from "./talk-private.js";
import { makeChannel } from "../service/test/radio.mjs";

class FakeWS {
  static last = null;
  constructor() { this.readyState = 1; this.protocol = "overline.v1"; this.sent = []; FakeWS.last = this; }
  send(d) { if (typeof d === "string") this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; }
  from(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
}

/** A Radio on a fake Channel whose ended Turns go to sendTurn, as talk.js wires them. */
function fakeRadio(joined = {}) {
  const posts = [];
  const flips = [];
  const fetchImpl = async (url) => { posts.push(url); return { ok: true, json: async () => ({ text: "x" }) }; };
  const source = { push: null, start(p) { this.push = p; }, stop() { this.push = null; } };
  const r = new Radio({
    base: "http://x", token: "t", channel: "c", name: "Me", source, WebSocketImpl: FakeWS,
    onSent: (turn) => sendTurn("http://x", "t", "c", turn, fetchImpl),
    onPrivate: (f) => flips.push(f),
  });
  r.start();
  const ws = FakeWS.last;
  ws.onopen?.();
  ws.from({ t: "joined", v: 1, you: 1, members: [{ id: 1, name: "Me" }, { id: 2, name: "Chris" }], talking: null, ...joined });
  const turn = () => {
    r.press();
    ws.from({ t: "granted" });
    source.push(new Uint8Array(PCM_BYTES));
    r.release();
    ws.from({ t: "end", who: 1, reason: "end" });
  };
  return { r, ws, posts, flips, turn, source };
}

test("the Private control reads Private: off with an open padlock, Private: on with a closed one (#136)", () => {
  assert.deepEqual(privateChip(false), { text: "Private: off", icon: "open", label: "Private is off: tap for Private" });
  assert.deepEqual(privateChip(true), { text: "Private: on", icon: "locked", label: "Private is on: tap to transcribe" });
});

test("the mode comes from joined: Private when it says so, Transcribe otherwise", () => {
  const a = fakeRadio({ private: true });
  assert.equal(a.r.view().private, true);
  const b = fakeRadio({ private: false });
  assert.equal(b.r.view().private, false);
  const c = fakeRadio(); // a service from before Private
  assert.equal(c.r.view().private, false);
  for (const x of [a, b, c]) {
    assert.deepEqual(x.flips, [], "joining is not a flip: no line, no chime");
    x.r.stop();
  }
});

test("a private message changes the mode and names who flipped it", () => {
  const { r, ws, flips } = fakeRadio();
  ws.from({ t: "private", on: true, who: 2, name: "Chris" });
  assert.equal(r.view().private, true);
  ws.from({ t: "private", on: false, who: 1, name: "Me" });
  assert.equal(r.view().private, false);
  assert.deepEqual(flips, [{ on: true, name: "Chris" }, { on: false, name: "Me" }]);
  r.stop();
});

test("a private message without a true or false is ignored; one without a name says Someone", () => {
  const { r, ws, flips } = fakeRadio();
  ws.from({ t: "private", who: 2, name: "Chris" });
  ws.from({ t: "private", on: "yes", who: 2, name: "Chris" });
  assert.equal(r.view().private, false);
  assert.deepEqual(flips, []);
  ws.from({ t: "private", on: true });
  assert.deepEqual(flips, [{ on: true, name: "Someone" }]);
  r.stop();
});

test("a rejoin takes the mode from the new joined", () => {
  const { r, ws, flips } = fakeRadio({ private: true });
  ws.from({ t: "joined", v: 1, you: 1, members: [{ id: 1, name: "Me" }], talking: null, private: false });
  assert.equal(r.view().private, false);
  assert.deepEqual(flips, []);
  r.stop();
});

test("flipping the switch sends private with on", () => {
  const { r, ws } = fakeRadio();
  r.setPrivate(true);
  r.setPrivate(false);
  assert.deepEqual(ws.sent.filter((m) => m.t === "private"), [{ t: "private", on: true }, { t: "private", on: false }]);
  assert.equal(r.view().private, false, "the mode only changes when the service says so");
  r.stop();
});

test("no /transcribe POST while Private; they start again with Transcribe", () => {
  const { r, ws, posts, turn } = fakeRadio({ private: true });
  turn();
  assert.equal(posts.length, 0, "a Turn while Private is not sent");
  ws.from({ t: "private", on: false, who: 2, name: "Chris" });
  turn();
  assert.equal(posts.length, 1);
  assert.match(posts[0], /\/transcribe\?token=t&channel=c&who=1&spurt=1$/);
  ws.from({ t: "private", on: true, who: 2, name: "Chris" });
  turn();
  assert.equal(posts.length, 1, "nor after it flips to Private");
  r.stop();
});

test("a Turn that ends just after the flip to Private is not sent", () => {
  const { r, ws, posts, source } = fakeRadio();
  r.press();
  ws.from({ t: "granted" });
  source.push(new Uint8Array(PCM_BYTES));
  ws.from({ t: "private", on: true, who: 2, name: "Chris" });
  r.release();
  ws.from({ t: "end", who: 1, reason: "end" });
  assert.equal(posts.length, 0);
  r.stop();
});

test("a Turn that was Private at any point is not sent, even if it ends in Transcribe", () => {
  const { r, ws, posts, source, turn } = fakeRadio({ private: true });
  r.press();
  ws.from({ t: "granted" });
  source.push(new Uint8Array(PCM_BYTES));
  ws.from({ t: "private", on: false, who: 2, name: "Chris" });
  r.release();
  ws.from({ t: "end", who: 1, reason: "end" });
  assert.equal(posts.length, 0, "it started in Private");

  r.press();
  ws.from({ t: "granted" });
  source.push(new Uint8Array(PCM_BYTES));
  ws.from({ t: "private", on: true, who: 2, name: "Chris" });
  ws.from({ t: "private", on: false, who: 2, name: "Chris" });
  r.release();
  ws.from({ t: "end", who: 1, reason: "end" });
  assert.equal(posts.length, 0, "it was Private in the middle");

  turn();
  assert.equal(posts.length, 1, "the next Turn, all in Transcribe, is sent");
  r.stop();
});

test("sendTurn takes the service's 409 (the Channel is Private) quietly", async () => {
  const fetchImpl = async () => ({ ok: false, status: 409 });
  assert.equal(await sendTurn("http://x", "t", "c", { who: 1, spurt: 0, frames: [new Uint8Array(PCM_BYTES)] }, fetchImpl), "");
});

// Two Radios on a real Channel.
const BASE = process.env.BASE;
const skip = !BASE && "set BASE=<local Channel service> for the two-Radio checks";
const token = () =>
  process.env.TOKEN ??
  readFileSync(new URL("../service/.dev.vars", import.meta.url), "utf8").match(/^TEST_TOKEN=(.*)$/m)?.[1];
const CH = `private-${Math.random().toString(36).slice(2, 8)}`;
// #203: a Channel must exist before a Radio joins it. Made through the admin API (on under wrangler dev with ADMIN_PLACEHOLDER).
// Throws, failing the file with the reason, if the admin API refuses.
if (BASE) await makeChannel(CH, { base: BASE, token: token() });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (pred()) return true;
  return false;
}
const radios = [];
function make(name) {
  const r = new Radio({
    base: BASE, token: token(), channel: CH, name, source: silentSource(),
    onSent: (turn) => { r.posts++; return sendTurn(BASE, token(), CH, turn).catch(() => {}); },
    onPrivate: (f) => r.flips.push(f),
    onTranscript: (t) => r.transcripts.push(t),
  });
  Object.assign(r, { posts: 0, flips: [], transcripts: [] });
  radios.push(r);
  r.start();
  return r;
}
async function turn(r) {
  r.press();
  await sleep(400);
  r.release();
  await until(() => r.view().state === "READY");
}
after(() => radios.forEach((r) => r.stop()));

test("a flip on one Radio reaches both, and a Turn while Private gives no Transcript", { skip }, async () => {
  const a = make("Tab A");
  const b = make("Tab B");
  assert.ok(await until(() => a.view().members.length === 2 && b.view().members.length === 2));
  assert.equal(a.view().private, false, "a new Channel starts in Transcribe");

  a.setPrivate(true);
  assert.ok(await until(() => a.view().private && b.view().private), "both show Private");
  assert.deepEqual(a.flips, [{ on: true, name: "Tab A" }]);
  assert.deepEqual(b.flips, [{ on: true, name: "Tab A" }]);

  const c = make("Tab C");
  assert.ok(await until(() => c.you));
  assert.equal(c.view().private, true, "a Radio coming on gets the mode in joined");
  assert.deepEqual(c.flips, []);

  await turn(a);
  await sleep(1500);
  assert.equal(a.posts, 0, "no POST for a Turn while Private");
  assert.equal(b.transcripts.length, 0, "and no Transcript");

  b.setPrivate(false);
  assert.ok(await until(() => !a.view().private && !b.view().private && !c.view().private), "all back to Transcribe");
  assert.deepEqual(a.flips.at(-1), { on: false, name: "Tab B" });

  await turn(a);
  assert.ok(await until(() => a.posts === 1), "the next Turn is sent, once its end comes back");
  // Words only come back from a service with Workers AI, or one run with FAKE_TRANSCRIPT.
  if (await until(() => b.transcripts.length === 1, 3000)) assert.equal(b.transcripts[0].name, "Tab A");
  else console.log("  no Transcript came back: run the service with FAKE_TRANSCRIPT to check that too");
});
