// A closed Account on the browser Radio (RFC 0008; docs/protocol.md "Closed Accounts";
// docs/client-behaviour.md "Account closed"; #449). Run: node --test talk/talk-closed.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Radio, STATES } from "./talk-radio.js";
import { AccountClosed, AccountIsClosed, CLOSED_LINE, closedWait, steadyLine } from "./talk-closed.js";
import { sendTurn, postTurn, fetchOlder } from "./talk-transcript.js";
import { RadioService } from "./talk-pairing.js";
import { fakeService } from "./fake-radio-service.mjs";
import { readFrame, PCM_BYTES } from "./talk-wire.js";

class FakeWS {
  static made = [];
  constructor(url) { Object.assign(this, { url, protocol: "", readyState: 0, sent: [] }); FakeWS.made.push(this); }
  send(d) { this.sent.push(typeof d === "string" ? JSON.parse(d) : readFrame(d.buffer)); }
  close() { this.readyState = 3; }
  open() { this.protocol = "overline.v1"; this.readyState = 1; this.onopen?.(); }
  from(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
  join(you = 1) { this.open(); this.from({ t: "joined", v: 1, you, members: [{ id: you, name: "Me" }], talking: null }); }
  shut(code = 1000, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }); }
}
const last = () => FakeWS.made.at(-1);
const flush = () => new Promise((r) => setImmediate(r));

/** A Radio joined by name, on mocked time, with the screens it showed. */
function byName(t, opts = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  FakeWS.made = [];
  const source = { push: null, start(p) { this.push = p; }, stop() { this.push = null; } };
  const states = [];
  const r = new Radio({ base: "http://x", token: "t", channel: "kitchen", name: "Me", source, WebSocketImpl: FakeWS, onChange: (v) => states.push(v.state), ...opts });
  r.start();
  last().join();
  states.length = 0;
  return { r, source, states };
}

test("the gate: closed waits its time, a later answer never shortens it, and opened clears it", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const g = new AccountClosed();
  assert.equal(g.waitLeft(), 0);
  assert.equal(g.closed(60_000), 60_000);
  assert.equal(g.closed(10_000), 60_000, "a shorter Retry-After doesn't put the check sooner");
  t.mock.timers.tick(30_000);
  assert.equal(g.waitLeft(), 30_000);
  g.opened();
  assert.equal(g.isClosed, false);
  assert.equal(g.waitLeft(), 0);
});

test("the gate: a press checks once the wait is over, and at most once a minute", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const g = new AccountClosed();
  assert.equal(g.pressChecks(), false, "open: a press is an ordinary press");
  g.closed(60_000);
  assert.equal(g.pressChecks(), false, "never before Retry-After");
  t.mock.timers.tick(60_000);
  assert.equal(g.pressChecks(), true);
  t.mock.timers.tick(59_999);
  assert.equal(g.pressChecks(), false, "at most once a minute");
  t.mock.timers.tick(1);
  assert.equal(g.pressChecks(), true);
});

test("a 423's Retry-After is the wait, and never under a minute", () => {
  assert.equal(closedWait(120), 120_000);
  assert.equal(closedWait(5), 60_000);
  assert.equal(closedWait(0), 60_000);
  assert.equal(closedWait(undefined), 60_000);
});

test("the steady line: closed before paused, and the docs' words", () => {
  assert.equal(CLOSED_LINE, "This Account isn't open just now. Ask its Owner.");
  assert.equal(steadyLine({ closed: true, paused: Date.now() + 3600_000 }, Date.now()), CLOSED_LINE);
  assert.match(steadyLine({ closed: false, paused: Date.now() + 3600_000 }, Date.now()), /^Transcripts paused until/);
  assert.equal(steadyLine({ closed: false, paused: null }, Date.now()), null);
});

test("closed with `closed`: CLOSED at once, quietly, and no join for 60 s", (t) => {
  const { r, states } = byName(t);
  const ws = last();
  ws.shut(1000, "closed");
  assert.equal(r.view().state, STATES.CLOSED, "not the 2 s of the old screen, and not CONNECTING");
  assert.equal(r.view().closed, true);
  assert.equal(r.view().note, "", "never a reason");
  assert.equal(r.view().channel, "kitchen", "the Channel name stays");
  assert.equal(r.view().members.length, 0);
  t.mock.timers.tick(59_999);
  assert.equal(FakeWS.made.length, 1, "nothing asked for 60 s");
  assert.ok(!states.includes(STATES.CONNECTING) && !states.includes(STATES.NOT_CONNECTED), `showed ${states}`);
  t.mock.timers.tick(1);
  assert.equal(FakeWS.made.length, 2, "then it joins again");
  assert.equal(r.view().state, STATES.CLOSED, "still CLOSED while it tries");
  r.stop();
});

test("still closed, it keeps CLOSED and tries again every 60 s, then a join that succeeds carries on quietly", (t) => {
  const { r, states } = byName(t);
  last().shut(1000, "closed");
  t.mock.timers.tick(60_000);
  last().shut(1006); // refused before the upgrade: a browser sees only that it failed
  assert.equal(r.view().state, STATES.CLOSED);
  assert.equal(r.view().note, "");
  t.mock.timers.tick(59_999);
  assert.equal(FakeWS.made.length, 2, "not sooner than a minute: longer than the 30 s the backoff tops out at");
  t.mock.timers.tick(1);
  assert.equal(FakeWS.made.length, 3);
  last().join();
  assert.equal(r.view().state, STATES.READY);
  assert.equal(r.view().closed, false, "the line goes");
  assert.ok(!states.includes(STATES.CONNECTING), `showed ${states}`);
  r.stop();
});

test("a press while closed shows CLOSED and sends nothing; by name, a join is the check, so none comes sooner than a minute after the last", (t) => {
  const { r } = byName(t);
  last().shut(1000, "closed");
  r.press();
  assert.equal(r.view().state, STATES.CLOSED, "not NOT CONNECTED");
  r.release();
  assert.equal(FakeWS.made.length, 1, "no check before the 60 s");
  t.mock.timers.tick(60_000);
  last().shut(1006); // the check at 60 s: still closed
  assert.equal(FakeWS.made.length, 2);
  t.mock.timers.tick(1000);
  r.press();
  r.release();
  assert.equal(FakeWS.made.length, 2, "a press a second after that check doesn't make another");
  t.mock.timers.tick(59_000);
  assert.equal(FakeWS.made.length, 3, "the next check, a minute after the last");
  r.stop();
});

test("joined by reference, a press while closed asks for the list once the wait is up, at most once a minute", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const stale = [];
  const gate = new AccountClosed();
  gate.closed(60_000);
  const r = new Radio({ base: "http://x", token: "t", channel: "kitchen", name: "Nana's laptop", WebSocketImpl: FakeWS, gate, connectUrl: async () => "ws://x/ref/abc/ws", onListStale: (why) => stale.push(why) });
  r.start();
  stale.length = 0;
  r.press();
  r.release();
  assert.deepEqual(stale, [], "never before Retry-After");
  t.mock.timers.tick(60_000); // the page's list didn't answer: still closed as far as it knows
  r.press();
  r.release();
  r.press();
  r.release();
  assert.deepEqual(stale, ["press"], "once, and not again within the minute");
  r.stop();
});

test("a Radio started while closed (left and joined again) waits for the gate too", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  FakeWS.made = [];
  const gate = new AccountClosed();
  gate.closed(60_000);
  t.mock.timers.tick(20_000);
  const r = new Radio({ base: "http://x", token: "t", channel: "kitchen", name: "Me", WebSocketImpl: FakeWS, gate });
  r.start();
  assert.equal(r.view().state, STATES.CLOSED);
  assert.equal(FakeWS.made.length, 0, "no join before Retry-After");
  t.mock.timers.tick(40_000);
  assert.equal(FakeWS.made.length, 1, "then it joins");
  r.stop();
  const stale = [];
  const byRef = new Radio({ base: "http://x", token: "t", channel: "kitchen", name: "Nana's laptop", WebSocketImpl: FakeWS, gate: Object.assign(new AccountClosed(), { isClosed: true, notBefore: Date.now() + 5000 }), connectUrl: async () => "ws://x/ref/abc/ws", onListStale: (why) => stale.push(why) });
  byRef.start();
  assert.equal(FakeWS.made.length, 1, "by reference, no join: the list is asked for, through the page's gate");
  assert.deepEqual(stale, ["closed"]);
  byRef.stop();
});

test("the network coming back while closed doesn't join before the wait", (t) => {
  const { r } = byName(t);
  last().shut(1000, "closed");
  r.networkUp();
  assert.equal(FakeWS.made.length, 1);
  r.stop();
});

test("today's other close reasons reconnect as before, and an unknown reason is a drop", (t) => {
  for (const reason of ["", "bye", "archived", "deleted", "removed", "suspended", "Closed"]) {
    t.mock.timers.reset();
    const { r } = byName(t);
    last().shut(1000, reason);
    assert.notEqual(r.view().state, STATES.CLOSED, `${reason || "no reason"} is not a closed Account`);
    t.mock.timers.tick(2000);
    assert.equal(r.view().state, STATES.CONNECTING, `${reason || "no reason"}: CONNECTING after the 2 s`);
    assert.match(r.view().note, /Trying again in \d s/);
    t.mock.timers.tick(31_000);
    assert.equal(FakeWS.made.length, 2, `${reason || "no reason"}: rejoined with the backoff`);
    r.stop();
  }
});

test("joined by reference, closed leaves the checking to the Channel list, and joins only when told it's open", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  FakeWS.made = [];
  const stale = [];
  const gate = new AccountClosed();
  const r = new Radio({
    base: "http://x", token: "t", channel: "kitchen", name: "Nana's laptop", WebSocketImpl: FakeWS, gate,
    connectUrl: async () => "ws://x/ref/abc/ws", onListStale: (why) => stale.push(why),
  });
  r.start();
  return flush().then(async () => {
    last().join();
    last().shut(1000, "closed");
    assert.deepEqual(stale, ["closed"], "the list is asked for, through the gate");
    assert.equal(gate.waitLeft(), 60_000);
    assert.equal(r.view().state, STATES.CLOSED);
    t.mock.timers.tick(120_000);
    await flush();
    assert.equal(FakeWS.made.length, 1, "it never joins by itself while closed");
    r.accountClosed(closedWait(300)); // the list answered 423 with Retry-After: 300
    assert.equal(gate.waitLeft(), 300_000);
    assert.deepEqual(stale, ["closed", "closed"]);
    gate.opened(); // then a list came
    r.reopen();
    await flush();
    assert.equal(FakeWS.made.length, 2, "told it's open, it joins at once");
    assert.equal(r.view().state, STATES.CLOSED, "CLOSED until the join succeeds");
    last().join();
    assert.equal(r.view().state, STATES.READY);
    r.stop();
  });
});

test("a 423 from /transcribe shows the line, not an HTTP error, and the Turn is not sent again", async (t) => {
  const { r, source } = byName(t);
  const posts = [];
  const errors = [];
  const fetchImpl = async (url) => {
    posts.push(url);
    return { status: 423, ok: false, headers: new Headers({ "Retry-After": "120" }), json: async () => ({ error: "Account closed" }) };
  };
  r.onSent = (turn) => sendTurn("http://x", "t", "kitchen", turn, fetchImpl).catch((e) => {
    if (e instanceof AccountIsClosed) r.accountClosed(closedWait(e.retryAfter));
    else errors.push(e.message);
  });
  const ws = last();
  r.press();
  ws.from({ t: "granted" });
  source.push(new Uint8Array(PCM_BYTES));
  r.release();
  ws.from({ t: "end", who: 1, reason: "end" });
  await flush();
  assert.equal(posts.length, 1);
  assert.deepEqual(errors, [], "no (No Transcript: HTTP 423)");
  assert.equal(r.view().state, STATES.CLOSED);
  assert.equal(steadyLine(r.view(), Date.now()), CLOSED_LINE);
  await flush();
  assert.equal(posts.length, 1, "never sent again");
  r.stop();
});

test("postTurn and fetchOlder name a 423 for what it is, with its Retry-After", async () => {
  const answer = (h) => async () => ({ status: 423, ok: false, headers: new Headers(h), json: async () => ({ error: "Account closed" }) });
  await assert.rejects(postTurn("http://x/transcribe", new Uint8Array(44), answer({ "Retry-After": "90" })), (e) => e instanceof AccountIsClosed && e.retryAfter === 90);
  await assert.rejects(fetchOlder("http://x/transcripts", answer({})), (e) => e instanceof AccountIsClosed && e.retryAfter === 0);
});

test("the Channel list answering 423 is a closed Account, with its Retry-After, and keeps the key", async () => {
  const svc = fakeService();
  let kept;
  const store = { get: async () => kept, set: async (v) => { kept = v; } };
  const service = new RadioService({ base: "http://svc", store, fetchImpl: svc.fetch });
  const first = await service.pair();
  svc.claim(first.code, "Nana's laptop", [{ ref: "abc", name: "kitchen" }], "acct1");
  const { pub } = await service.key();
  svc.close("acct1");
  const got = await service.channels();
  assert.deepEqual(got, { state: "closed", retryAfter: 60 });
  assert.equal((await service.key()).pub, pub, "the same key: never the pairing screen");
});
