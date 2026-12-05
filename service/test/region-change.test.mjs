// An Owner changes the Account's region (#344, spec #327 "Regions"): new Channels are made
// in the new region; existing Channels stay where they are. Only an Owner may change it;
// one `region changed` entry (from → to) is written; a refused change writes none.
// Through the Worker's HTTP surface, with Access tokens signed here, the real directory
// and registers on Node's SQLite, and stand-in Channel objects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, FIRST } from "./accounts-world.mjs";

const AS = { owner: "chris@example.com", admin: "ada@example.com", none: "pat@example.com" };

/** A call: its HTTP status as `code`, and its JSON as `body`. */
async function call(w, path, opts = {}) {
  const r = await w.call(path, opts);
  return { code: r.status, body: (r.headers.get("content-type") ?? "").includes("json") ? await r.json() : await r.text() };
}

/** The first Account (region Oceania) with an Admin (Ada) and a plain Person (Pat), and one Channel made before any change. */
async function regionWorld() {
  const w = world();
  await w.seat(AS.admin, FIRST, "admin");
  await w.seat(AS.none, FIRST, "none");
  assert.equal((await call(w, "/portal/api/channels", { method: "POST", as: AS.owner, body: { name: "kitchen" } })).code, 201);
  const reg = w.register(FIRST);
  const state = () => ({ region: reg.region(), changes: reg.changes(500) });
  const setRegion = (region, as = AS.owner) => call(w, "/portal/api/region", { method: "PUT", as, body: { region } });
  return { w, reg, state, setRegion };
}

test("the Account's region: an Owner or Admin sees it; a plain Person can't", async () => {
  const { w } = await regionWorld();
  assert.deepEqual(await call(w, "/portal/api/region", { as: AS.owner }), { code: 200, body: { region: "oc" } });
  assert.deepEqual(await call(w, "/portal/api/region", { as: AS.admin }), { code: 200, body: { region: "oc" } });
  assert.equal((await call(w, "/portal/api/region", { as: AS.none })).code, 403);
});

test("an Owner changes the region: the next new Channel is made there, and existing Channels stay where they are", async () => {
  const { w, reg, setRegion } = await regionWorld();
  const kitchen = reg.resolve("kitchen").object;
  assert.equal(w.hints.get(kitchen), "oc");
  const placedBefore = w.channelCalls.filter((c) => c[0] === "place").length;

  assert.deepEqual(await setRegion("weur"), { code: 200, body: { region: "weur" } });
  assert.equal(reg.region(), "weur");
  assert.deepEqual(await call(w, "/portal/api/region", { as: AS.owner }), { code: 200, body: { region: "weur" } });
  // Nothing moves: no Channel's object is placed again.
  assert.equal(w.channelCalls.filter((c) => c[0] === "place").length, placedBefore, "no existing Channel is placed again");
  assert.equal(w.hints.get(kitchen), "oc");

  // The next new Channel is made in the new region, and placed there.
  assert.equal((await call(w, "/portal/api/channels", { method: "POST", as: AS.owner, body: { name: "garden" } })).code, 201);
  const garden = reg.resolve("garden").object;
  assert.equal(w.hints.get(garden), "weur");
  assert.ok(w.channelCalls.some((c) => c[0] === "place" && c[1] === garden && c[2] === "weur"));
  // Made by an Admin, too.
  assert.equal((await call(w, "/portal/api/channels", { method: "POST", as: AS.admin, body: { name: "shed" } })).code, 201);
  assert.equal(w.hints.get(reg.resolve("shed").object), "weur");
});

test("changing the region writes one `region changed` entry, by the Owner, from and to", async () => {
  const { w, reg, setRegion } = await regionWorld();
  const was = reg.changes(500).length;
  await setRegion("sam");
  const list = reg.changes(500);
  assert.equal(list.length, was + 1);
  const { at, ...e } = list[0];
  assert.deepEqual(e, { admin: AS.owner, action: "region changed", ref: null, name: null, from: "oc", region: "sam" });
  // And the Portal's record shows it.
  const seen = await call(w, "/portal/api/changes?limit=1", { as: AS.owner });
  const { at: seenAt, ...shown } = seen.body.list[0];
  assert.deepEqual(shown, e);
});

test("an Admin or a plain Person can't change the region, and nothing is written", async () => {
  const { state, setRegion } = await regionWorld();
  const before = state();
  for (const as of [AS.admin, AS.none]) {
    const r = await setRegion("weur", as);
    assert.equal(r.code, 403, as);
    assert.deepEqual(state(), before, `${as} changed something`);
  }
});

test("a bad region, no region, or the region it has already is refused, and nothing is written", async () => {
  const { w, state, setRegion } = await regionWorld();
  const before = state();
  for (const region of ["mars", "OC", "", null, 3]) {
    const r = await setRegion(region);
    assert.equal(r.code, 400, String(region));
    assert.match(r.body.error, /wnam/);
  }
  const bare = await call(w, "/portal/api/region", { method: "PUT", as: AS.owner, rawBody: "not json", headers: { "Content-Type": "application/json" } });
  assert.equal(bare.code, 400);
  const same = await setRegion("oc");
  assert.equal(same.code, 409);
  assert.match(same.body.error, /already/);
  assert.deepEqual(state(), before);
});

test("in a suspended Account the region can't be changed, and nothing is written", async () => {
  const { reg, state, setRegion } = await regionWorld();
  reg.setSuspended(true, "stew@example.com");
  const before = state();
  const r = await setRegion("weur");
  assert.equal(r.code, 403);
  assert.equal(r.body.suspended, true);
  assert.deepEqual(state(), before);
});
