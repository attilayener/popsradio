// Transcripts paused on the browser Radio (docs/protocol.md, "Transcripts Paused";
// docs/client-behaviour.md, "Transcripts paused"; #370). Run: node --test talk/talk-paused.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Radio, STATES } from "./talk-radio.js";
import { sendTurn, TranscriptsPaused } from "./talk-transcript.js";
import { pausedLine } from "./talk-log.js";
import { readFrame, PCM_BYTES } from "./talk-wire.js";

const NOW = new Date(2026, 11, 5, 10, 0).getTime(); // 10:00 local
const RESUMES = new Date(2026, 11, 5, 13, 0).getTime(); // 13:00 local, the same day

class FakeWS {
  static last = null;
  constructor() { this.readyState = 0; this.protocol = ""; this.sent = []; FakeWS.last = this; }
  send(d) { this.sent.push(typeof d === "string" ? JSON.parse(d) : readFrame(d.buffer)); }
  close() { this.readyState = 3; }
  open() { this.protocol = "overline.v1"; this.readyState = 1; this.onopen?.(); }
  from(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
}

/** A Radio on a fake Channel whose ended Turns go to sendTurn against `answer`, as talk.js wires them. */
function pausedRadio(t, answer = () => ({ status: 200, body: { text: "x" } })) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
  const posts = [];
  const fetchImpl = async (url) => {
    posts.push(url);
    const { status, body } = answer();
    return { status, ok: status === 200, json: async () => body };
  };
  const source = { push: null, start(p) { this.push = p; }, stop() { this.push = null; } };
  const r = new Radio({
    base: "http://x", token: "t", channel: "c", name: "Me", source, WebSocketImpl: FakeWS,
    // As talk.js: a paused 429 sets the Radio's state, and is not an error.
    onSent: (turn) => sendTurn("http://x", "t", "c", turn, fetchImpl).catch((e) => {
      if (e instanceof TranscriptsPaused) r.pause(e.resumes);
      else throw e;
    }),
  });
  r.start();
  const ws = FakeWS.last;
  ws.open();
  ws.from({ t: "joined", v: 1, you: 1, members: [{ id: 1, name: "Me" }], talking: null });
  const turn = async () => {
    r.press();
    ws.from({ t: "granted" });
    source.push(new Uint8Array(PCM_BYTES));
    assert.equal(r.view().state, STATES.TALKING, "talking is never stopped or delayed");
    r.release();
    ws.from({ t: "end", who: 1, reason: "end" });
    await new Promise((ok) => setImmediate(ok)); // let sendTurn's answer land
  };
  return { r, ws, posts, turn };
}

test("paused on sets the state with its resumes; paused off clears it", (t) => {
  const { r, ws } = pausedRadio(t);
  assert.equal(r.view().paused, null);
  ws.from({ t: "paused", on: true, resumes: RESUMES });
  assert.equal(r.view().paused, RESUMES);
  ws.from({ t: "paused", on: false });
  assert.equal(r.view().paused, null);
  r.stop();
});

test("a paused without a resumes time is ignored", (t) => {
  const { r, ws } = pausedRadio(t);
  ws.from({ t: "paused", on: true });
  assert.equal(r.view().paused, null);
  r.stop();
});

test("a 429 Transcripts paused sets the state from its resumes, with no error and no second POST", async (t) => {
  const { r, posts, turn } = pausedRadio(t, () => ({ status: 429, body: { error: "Transcripts paused", resumes: RESUMES } }));
  await turn();
  assert.equal(posts.length, 1);
  assert.equal(r.view().paused, RESUMES);
  t.mock.timers.tick(RESUMES - NOW);
  assert.equal(posts.length, 1, "the refused Turn is never sent again, at resumes or ever");
  r.stop();
});

test("it clears by itself at resumes", (t) => {
  const { r, ws } = pausedRadio(t);
  const shown = [];
  r.onChange = (v) => shown.push(v.paused);
  ws.from({ t: "paused", on: true, resumes: RESUMES });
  t.mock.timers.tick(RESUMES - NOW - 1);
  assert.equal(r.view().paused, RESUMES, "still paused a moment before");
  t.mock.timers.tick(1);
  assert.equal(r.view().paused, null);
  assert.equal(shown.at(-1), null, "and the screen is told");
  r.stop();
});

test("given the service's clock, it clears at resumes by that clock, not the browser's", (t) => {
  const { r, ws } = pausedRadio(t);
  r.now = () => Date.now() + 60_000; // the service is a minute ahead of this browser
  ws.from({ t: "paused", on: true, resumes: RESUMES });
  t.mock.timers.tick(RESUMES - NOW - 60_000 - 1);
  assert.equal(r.view().paused, RESUMES, "still paused a moment before, by the service's clock");
  t.mock.timers.tick(1);
  assert.equal(r.view().paused, null);
  r.stop();
});

test("every joined clears it first", (t) => {
  const { r, ws } = pausedRadio(t);
  ws.from({ t: "paused", on: true, resumes: RESUMES });
  ws.from({ t: "joined", v: 1, you: 1, members: [{ id: 1, name: "Me" }], talking: null });
  assert.equal(r.view().paused, null);
  r.stop();
});

test("no Turn goes to /transcribe while paused, and the next one goes once it clears", async (t) => {
  const { r, ws, posts, turn } = pausedRadio(t);
  ws.from({ t: "paused", on: true, resumes: RESUMES });
  await turn();
  assert.equal(posts.length, 0);
  ws.from({ t: "paused", on: false });
  await turn();
  assert.equal(posts.length, 1);
  r.stop();
});

test("talking is unaffected: floor, Frames and end all go while paused", async (t) => {
  const { r, ws, turn } = pausedRadio(t);
  ws.from({ t: "paused", on: true, resumes: RESUMES });
  await turn();
  assert.equal(ws.sent.filter((m) => m.t === "floor").length, 1);
  assert.equal(ws.sent.filter((m) => m.seq !== undefined).length, 1);
  assert.equal(ws.sent.filter((m) => m.t === "end").length, 1);
  r.stop();
});

test("other 429s are still errors", async () => {
  const fetchImpl = async () => ({ status: 429, ok: false, json: async () => ({ error: "Too many" }) });
  await assert.rejects(sendTurn("http://x", "t", "c", { who: 1, spurt: 0, frames: [] }, fetchImpl), /HTTP 429/);
});

test("the paused line: the Transcripts' clock, with tomorrow on the next day", () => {
  assert.equal(pausedLine(RESUMES, NOW), "Transcripts paused until 13:00");
  const nextDay = new Date(2026, 11, 6, 9, 5).getTime();
  assert.equal(pausedLine(nextDay, NOW), "Transcripts paused until 9:05 tomorrow");
});
