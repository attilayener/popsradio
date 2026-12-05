// The browser Radio joined by reference (RFC 0004), against a fake WebSocket: a fresh
// signed URL for every join, and the moments its Channel list may be out of date.
// Run: node --test talk/talk-radio-ref.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { Radio } from "./talk-radio.js";

class FakeWS {
  static made = [];
  constructor(url, protocols) { Object.assign(this, { url, protocols, protocol: "", readyState: 0, sent: [] }); FakeWS.made.push(this); }
  send(d) { this.sent.push(d); }
  close() { this.readyState = 3; }
  open() { this.protocol = "overline.v1"; this.readyState = 1; this.onopen?.(); }
  from(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
  shut(code = 1006, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }); }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function byRef(opts = {}) {
  FakeWS.made = [];
  let n = 0;
  const stale = [];
  const r = new Radio({
    base: "http://x", token: "t", channel: "kitchen", name: "Nana's laptop", WebSocketImpl: FakeWS,
    connectUrl: async () => `ws://x/ref/abc/ws?signed=${++n}`,
    onListStale: (why) => stale.push(why),
    ...opts,
  });
  return { r, stale };
}

test("each join by reference uses a freshly signed URL", async () => {
  const { r } = byRef();
  r.start();
  await tick();
  assert.equal(FakeWS.made[0].url, "ws://x/ref/abc/ws?signed=1");
  FakeWS.made[0].open();
  FakeWS.made[0].from({ t: "joined", v: 1, you: 2, members: [{ id: 2, name: "Nana's laptop" }] });
  FakeWS.made[0].shut(1006);
  r.networkUp(); // reconnect now rather than after the backoff
  await tick();
  assert.equal(FakeWS.made[1].url, "ws://x/ref/abc/ws?signed=2");
  r.stop();
});

test("the channels message says the list changed", async () => {
  const { r, stale } = byRef();
  r.start();
  await tick();
  const ws = FakeWS.made[0];
  ws.open();
  ws.from({ t: "joined", v: 1, you: 2, members: [] });
  ws.from({ t: "channels" });
  assert.deepEqual(stale, ["channels"]);
  r.stop();
});

test("a join that fails before joined may be a refusal the browser can't read, so the list is fetched", async () => {
  const { r, stale } = byRef();
  r.start();
  await tick();
  FakeWS.made[0].shut(1006);
  assert.deepEqual(stale, ["refused"]);
  r.stop();
});

test("archived or deleted: the list is fetched again", async () => {
  const { r, stale } = byRef();
  r.start();
  await tick();
  const ws = FakeWS.made[0];
  ws.open();
  ws.from({ t: "joined", v: 1, you: 2, members: [] });
  ws.shut(1000, "archived");
  assert.deepEqual(stale, ["archived"]);
  r.stop();
});

test("removed: an Admin removed this Radio, so the list is fetched (it answers 410)", async () => {
  const { r, stale } = byRef();
  r.start();
  await tick();
  const ws = FakeWS.made[0];
  ws.open();
  ws.from({ t: "joined", v: 1, you: 2, members: [] });
  ws.shut(1000, "removed");
  assert.deepEqual(stale, ["removed"]);
  r.stop();
});

test("a drop after joined, for another reason, just reconnects", async () => {
  const { r, stale } = byRef();
  r.start();
  await tick();
  const ws = FakeWS.made[0];
  ws.open();
  ws.from({ t: "joined", v: 1, you: 2, members: [] });
  ws.shut(1006);
  assert.deepEqual(stale, []);
  r.stop();
});

test("stopped while the URL is being signed: no socket is opened", async () => {
  const { r } = byRef();
  r.start();
  r.stop();
  await tick();
  assert.equal(FakeWS.made.length, 0);
});

test("a rename changes only the label", async () => {
  const { r } = byRef();
  const seen = [];
  r.onChange = (v) => seen.push(v.channel);
  r.start();
  await tick();
  r.relabel("kitchen-upstairs");
  assert.equal(r.view().channel, "kitchen-upstairs");
  assert.equal(FakeWS.made.length, 1, "no new join");
  r.stop();
});

test("joined by name, nothing about lists is said", async () => {
  FakeWS.made = [];
  const stale = [];
  const r = new Radio({ base: "http://x", token: "t", channel: "family", name: "A", WebSocketImpl: FakeWS, onListStale: (w) => stale.push(w) });
  r.start();
  assert.match(FakeWS.made[0].url, /\/channel\/family\/ws\?token=t&name=A$/);
  FakeWS.made[0].shut(1006);
  assert.deepEqual(stale, []);
  r.stop();
});
