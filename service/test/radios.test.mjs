// Unit tests for the Account's Radios (#206, RFC 0003): registering, the Pairing code,
// the Admin's claim, removal and the limits. The tables are real SQLite (fake-sql.mjs)
// and the clock is the test's, so a code's ten minutes and the hourly limits take none.
// The smoke checks pair a scripted Radio end to end under `wrangler dev`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Radios, CODE_ALPHABET, CODE_MS } from "../src/radios.ts";
import { fakeSql } from "./fake-sql.mjs";

const MIN = 60_000;

/** A register with two Channels in use and one archived, a clock at `t`, and its record of changes. */
function setUp() {
  const sql = fakeSql();
  sql.exec("CREATE TABLE channels (ref TEXT PRIMARY KEY, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0)");
  sql.exec("INSERT INTO channels VALUES ('c1', 'family', 0), ('c2', 'kitchen', 0), ('c3', 'old', 1)");
  const clock = { t: Date.UTC(2026, 11, 5) };
  const changes = [];
  const radios = new Radios(sql, (admin, action, c) => changes.push([admin, action, c.name]), () => clock.t);
  let n = 0;
  /** One poll from `key`, two seconds after the last so the per-key limit isn't met. */
  const poll = (key, { ip = "ip-a", model = "R1", nonce = `n${n++}`, wait = 2000 } = {}) => {
    clock.t += wait;
    return radios.pair(key, nonce, model, ip);
  };
  return { sql, clock, changes, radios, poll };
}

test("a new key is registered and waits with a code from the alphabet, for ten minutes", () => {
  const { radios, clock, poll } = setUp();
  const a = poll("key-a");
  assert.equal(a.status, 200);
  assert.equal(a.body.state, "waiting");
  assert.match(a.body.code, new RegExp(`^[${CODE_ALPHABET}]{6}$`));
  assert.equal(a.body.expires, clock.t + CODE_MS);
  assert.equal(a.body.qr, `https://popsradio.chrisbarlow.nz/portal/add?code=${a.body.code}`);
  assert.deepEqual(radios.peek(a.body.code), { model: "R1", name: null, registered: new Date(clock.t).toISOString() });
});

test("asking again gives the same code while it's live, and a new one once it has expired", () => {
  const { poll } = setUp();
  const first = poll("key-a").body;
  assert.deepEqual(poll("key-a").body, first);
  const later = poll("key-a", { wait: CODE_MS }).body;
  assert.notEqual(later.code, first.code);
  assert.ok(later.expires > first.expires);
});

test("the same nonce twice is 401 Replayed; polling inside 2 s is 429 with Retry-After", () => {
  const { poll } = setUp();
  poll("key-a", { nonce: "same" });
  assert.deepEqual(poll("key-a", { nonce: "same" }), { status: 401, body: { error: "Replayed" } });
  assert.equal(poll("key-a").status, 200);
  const quick = poll("key-a", { wait: 500 });
  assert.equal(quick.status, 429);
  assert.deepEqual(quick.body, { error: "Too many" });
  assert.ok(quick.retryAfter >= 1 && quick.retryAfter <= 2, `Retry-After ${quick.retryAfter}`);
});

test("an Admin adds the Radio with a name and Channels in order, and the Radio hears it is paired", () => {
  const { radios, changes, poll } = setUp();
  const { code } = poll("key-a").body;
  const added = radios.claim(code, "Kitchen R1", ["c2", "c1"], "chris@example.com");
  assert.equal(added.name, "Kitchen R1");
  assert.equal(added.model, "R1");
  assert.deepEqual(added.channels, [{ ref: "c2", name: "kitchen" }, { ref: "c1", name: "family" }]);
  assert.equal(added.addedBy, "chris@example.com");
  assert.deepEqual(radios.list(), [added]);
  assert.deepEqual(poll("key-a"), { status: 200, body: { state: "paired", name: "Kitchen R1" } });
  assert.deepEqual(changes, [["chris@example.com", "added Radio", "Kitchen R1"]]);
});

test("a code can be typed in either case, with spaces or a hyphen", () => {
  const { radios, poll } = setUp();
  const { code } = poll("key-a").body;
  const typed = `${code.slice(0, 3).toLowerCase()} -${code.slice(3)}`;
  assert.equal(radios.claim(typed, "Kitchen R1", ["c1"], "a").name, "Kitchen R1");
});

test("a wrong, expired or used code is refused, and a character outside the alphabet is a bad code", () => {
  const { radios, poll } = setUp();
  const { code } = poll("key-a").body;
  const wrong = [...CODE_ALPHABET].find((c) => c !== code[0]) + code.slice(1);
  assert.equal(radios.claim(wrong, "Kitchen R1", ["c1"], "a"), "no code");
  for (const bad of ["K7P2X0", "K7P2XO", "K7P2X", "K7P2XMM", "K7P2XU"]) assert.equal(radios.claim(bad, "Kitchen R1", ["c1"], "a"), "bad code", bad);
  assert.equal(radios.peek(wrong), "no code");

  const { code: other } = poll("key-b").body;
  poll("key-c", { wait: CODE_MS }); // ten minutes go by
  assert.equal(radios.claim(other, "Kitchen R1", ["c1"], "a"), "no code", "expired");
  assert.equal(radios.peek(other), "no code");

  const { code: live } = poll("key-d").body;
  radios.claim(live, "Hall R1", ["c1"], "a");
  assert.equal(radios.claim(live, "Hall R1 again", ["c1"], "a"), "no code", "used once");
});

test("a name another Radio has, a bad name, or bad Channels are refused and add nothing", () => {
  const { radios, poll } = setUp();
  radios.claim(poll("key-a").body.code, "Kitchen R1", ["c1"], "a");
  const { code } = poll("key-b").body;
  assert.equal(radios.claim(code, "Kitchen R1", ["c1"], "a"), "taken");
  assert.equal(radios.claim(code, "", ["c1"], "a"), "bad name");
  assert.equal(radios.claim(code, "x".repeat(33), ["c1"], "a"), "bad name");
  for (const channels of [[], ["nope"], ["c3"], ["c1", "c1"]]) assert.equal(radios.claim(code, "Hall R1", channels, "a"), "bad channels", JSON.stringify(channels));
  assert.equal(radios.list().length, 1);
  assert.equal(poll("key-b").body.code, code, "still waiting, with the same code");
});

test("a removed Radio's key is refused for good with 410, and its name is free again", () => {
  const { radios, changes, poll } = setUp();
  const { ref } = radios.claim(poll("key-a").body.code, "Kitchen R1", ["c1"], "a");
  assert.equal(radios.remove(ref, "richard@example.com"), true);
  assert.deepEqual(radios.list(), []);
  assert.deepEqual(poll("key-a"), { status: 410, body: { error: "Removed" } });
  assert.deepEqual(poll("key-a", { wait: 2 * 60 * MIN }), { status: 410, body: { error: "Removed" } }, "still, hours later");
  assert.equal(radios.remove(ref, "a"), "unknown");
  assert.equal(radios.claim(poll("key-new").body.code, "Kitchen R1", ["c1"], "a").name, "Kitchen R1", "a new key may take the name");
  assert.deepEqual(changes.map((c) => c.slice(1)), [["added Radio", "Kitchen R1"], ["removed Radio", "Kitchen R1"], ["added Radio", "Kitchen R1"]]);
});

test("a paired Radio left with no Channels waits again, and claiming it updates that Radio", () => {
  const { sql, radios, poll } = setUp();
  const first = radios.claim(poll("key-a").body.code, "Kitchen R1", ["c2"], "a");
  sql.exec("UPDATE channels SET archived = 1 WHERE ref = 'c2'"); // an archived Channel is off every Radio
  assert.deepEqual(radios.list()[0].channels, []);
  const again = poll("key-a");
  assert.equal(again.body.state, "waiting");
  assert.deepEqual(radios.peek(again.body.code).name, "Kitchen R1");
  const updated = radios.claim(again.body.code, "Kitchen R1", ["c1"], "a");
  assert.equal(updated.ref, first.ref);
  assert.equal(radios.list().length, 1);
});

test("a deleted Channel comes off every Radio", () => {
  const { radios, poll } = setUp();
  radios.claim(poll("key-a").body.code, "Kitchen R1", ["c1", "c2"], "a");
  radios.dropChannel("c1");
  assert.deepEqual(radios.list()[0].channels, [{ ref: "c2", name: "kitchen" }]);
});

test("the 11th new key in an hour from one address is 429; another address, or an hour later, is fine", () => {
  const { poll } = setUp();
  for (let i = 0; i < 10; i++) assert.equal(poll(`key-${i}`).status, 200);
  const over = poll("key-10");
  assert.equal(over.status, 429);
  assert.deepEqual(over.body, { error: "Too many" });
  assert.ok(over.retryAfter > 0);
  assert.equal(poll("key-10", { ip: "ip-b" }).status, 200);
  assert.equal(poll("key-11", { wait: 60 * MIN }).status, 200);
});

test("with 100 keys waiting, a new key registers and the one registered longest ago is forgotten", () => {
  const { radios, poll } = setUp();
  const codes = [];
  for (let i = 0; i < 100; i++) codes.push(poll(`key-${i}`, { ip: `ip-${i}` }).body.code);
  assert.equal(poll("key-new", { ip: "ip-new" }).body.state, "waiting");
  assert.equal(radios.peek(codes[0]), "no code", "the oldest is forgotten");
  assert.equal(radios.peek(codes[1]).model, "R1", "the next oldest stays");
  assert.equal(poll("key-0", { ip: "ip-0" }).body.state, "waiting", "the forgotten Radio is registered again on its next poll");
});

test("a waiting key is forgotten an hour after its code expired, then registered again as new", () => {
  const { sql, poll } = setUp();
  poll("key-a");
  const ref = sql.exec("SELECT ref FROM radios").one().ref;
  poll("key-b", { wait: CODE_MS + 60 * MIN + 1 });
  assert.equal(sql.exec("SELECT 1 FROM radios WHERE ref = ?", ref).toArray().length, 0);
  assert.equal(poll("key-a").body.state, "waiting");
});

test("an Admin can forget every waiting key; paired Radios stay", () => {
  const { radios, poll } = setUp();
  radios.claim(poll("key-a").body.code, "Kitchen R1", ["c1"], "a");
  const { code } = poll("key-b").body;
  poll("key-c");
  assert.equal(radios.forgetWaiting(), 2);
  assert.equal(radios.peek(code), "no code");
  assert.equal(radios.list().length, 1);
});

test("admit, for #207's signed routes: unknown and waiting keys 403, removed 410, paired let in once per nonce", () => {
  const { radios, poll } = setUp();
  assert.deepEqual(radios.admit("key-x", "n1"), { status: 403, error: "Not paired" }, "unknown");
  const { code } = poll("key-a").body;
  assert.deepEqual(radios.admit("key-a", "n1"), { status: 403, error: "Not paired" }, "waiting");
  const { ref } = radios.claim(code, "Kitchen R1", ["c2", "c1"], "a");
  assert.deepEqual(radios.admit("key-a", "n1"), { radio: { ref, key: "key-a", name: "Kitchen R1", channels: ["c2", "c1"] }, person: null });
  assert.deepEqual(radios.admit("key-a", "n1"), { status: 401, error: "Replayed" });
  radios.remove(ref, "a");
  assert.deepEqual(radios.admit("key-a", "n2"), { status: 410, error: "Removed" });
});

test("a waiting key taken by its key, to sign in instead (#320): it stops waiting; put back, it waits with its code; a key that never waited goes nowhere", () => {
  const { radios, poll, sql } = setUp();
  const { code } = poll("key-a").body;
  assert.equal(radios.takeKey("key-x"), null, "unknown");
  const w = radios.takeKey("key-a");
  assert.equal(w.key, "key-a");
  assert.equal(w.code, code);
  assert.equal(w.model, "R1");
  assert.equal(w.nonces.length, 1);
  assert.equal(radios.peek(code), "no code", "taken: no longer waiting");
  assert.equal(radios.takeKey("key-a"), null);
  radios.restore(w);
  assert.equal(radios.peek(code).model, "R1", "put back, it waits with the same code");
  radios.restore({ ref: "r-new", key: "key-new", model: null, code: null, expires: null, registered: 0, lastPair: 0, nonces: [] });
  assert.equal(sql.exec("SELECT COUNT(*) AS n FROM radios WHERE key = 'key-new'").one().n, 0);
});

test("the RadioStore seam (#280): whole records, and saving one as removed refuses its key", () => {
  const { radios, poll } = setUp();
  const { ref } = radios.claim(poll("key-a").body.code, "Kitchen R1", ["c1"], "a");
  poll("key-b");
  const store = radios.store();
  const rec = store.byRef(ref);
  assert.deepEqual(rec, { ref, key: "key-a", name: "Kitchen R1", channels: ["c1"], state: "paired", model: "R1" });
  assert.deepEqual(store.byName("Kitchen R1"), rec);
  assert.deepEqual(store.paired(), [rec], "waiting Radios are left out");
  store.save({ ...rec, name: "Hall R1", channels: ["c2", "c1"] });
  assert.deepEqual(radios.list()[0].channels.map((c) => c.name), ["kitchen", "family"]);
  assert.equal(store.byName("Kitchen R1"), undefined);
  store.save({ ...store.byRef(ref), state: "removed" });
  assert.equal(store.byName("Hall R1"), undefined, "a removed Radio has no name");
  assert.deepEqual(poll("key-a"), { status: 410, body: { error: "Removed" } });
});
