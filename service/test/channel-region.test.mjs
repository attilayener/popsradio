// Each Channel's region (#414, spec #327 "Regions"): the one its relay was made in. A new
// Channel takes the Account's region, or one an Owner or Admin chose for it; the Portal's
// Channel list names it; its `created` entry names it. Channels made before #414 take the
// Account's region at the time. Through the Worker's HTTP surface, with Access tokens
// signed here, the real directory and registers on Node's SQLite, and stand-in Channel objects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, FIRST } from "./accounts-world.mjs";

const AS = { owner: "chris@example.com", admin: "ada@example.com", none: "pat@example.com" };

async function call(w, path, opts = {}) {
  const r = await w.call(path, opts);
  return { code: r.status, body: (r.headers.get("content-type") ?? "").includes("json") ? await r.json() : await r.text() };
}

/** The first Account (region Oceania), with an Admin (Ada) and a plain Person (Pat). */
async function regionWorld() {
  const w = world();
  await w.seat(AS.admin, FIRST, "admin");
  await w.seat(AS.none, FIRST, "none");
  const reg = w.register(FIRST);
  const make = (body, as = AS.owner) => call(w, "/portal/api/channels", { method: "POST", as, body });
  const listed = async (name) => (await call(w, "/portal/api/channels", { as: AS.owner })).body.list.find((c) => c.name === name);
  const state = () => ({ list: reg.list(), changes: reg.changes(500), placed: w.channelCalls.length });
  return { w, reg, make, listed, state };
}

test("a Channel made with no region is made in the Account's, and the list and its `created` entry say so", async () => {
  const { w, reg, make, listed } = await regionWorld();
  const made = await make({ name: "kitchen" });
  assert.equal(made.code, 201);
  assert.equal(made.body.region, "oc");
  assert.equal((await listed("kitchen")).region, "oc");
  const object = reg.resolve("kitchen").object;
  assert.equal(w.hints.get(object), "oc");
  assert.ok(w.channelCalls.some((c) => c[0] === "place" && c[1] === object && c[2] === "oc"));
  const { at, ...e } = reg.changes(1)[0];
  assert.deepEqual(e, { admin: AS.owner, action: "created", ref: made.body.ref, name: "kitchen", region: "oc" });
});

test("a Channel made with a region is made there, whether by an Owner or an Admin; the Account's region stays", async () => {
  const { w, reg, make, listed } = await regionWorld();
  for (const [name, region, as] of [["garden", "weur", AS.owner], ["shed", "sam", AS.admin]]) {
    const made = await make({ name, region }, as);
    assert.equal(made.code, 201, name);
    assert.equal(made.body.region, region);
    assert.equal((await listed(name)).region, region);
    const object = reg.resolve(name).object;
    assert.equal(w.hints.get(object), region, `${name}'s object is made in ${region}`);
    assert.ok(w.channelCalls.some((c) => c[0] === "place" && c[1] === object && c[2] === region));
    const { at, ...e } = reg.changes(1)[0];
    assert.deepEqual(e, { admin: as, action: "created", ref: made.body.ref, name, region });
  }
  assert.equal(reg.region(), "oc", "the Account's region is still the default");
  assert.equal((await make({ name: "porch" })).body.region, "oc");
});

test("a bad region is 400, and nothing is made or written", async () => {
  const { make, state } = await regionWorld();
  const before = state();
  for (const region of ["mars", "OC", "", null, 3, ["oc"]]) {
    const r = await make({ name: "kitchen", region });
    assert.equal(r.code, 400, JSON.stringify(region));
    assert.match(r.body.error, /wnam/);
  }
  assert.deepEqual(state(), before);
});

test("a plain Person can't make a Channel in any region", async () => {
  const { make, state } = await regionWorld();
  const before = state();
  assert.equal((await make({ name: "kitchen", region: "weur" }, AS.none)).code, 403);
  assert.deepEqual(state(), before);
});

test("changing the Account's region leaves each existing Channel's region as it was", async () => {
  const { w, make, listed } = await regionWorld();
  await make({ name: "kitchen" });
  assert.equal((await call(w, "/portal/api/region", { method: "PUT", as: AS.owner, body: { region: "enam" } })).code, 200);
  assert.equal((await listed("kitchen")).region, "oc");
  assert.equal((await make({ name: "garden" })).body.region, "enam");
});

test("today's Channels, moved into the first Account, are in its region", async () => {
  const { listed } = await regionWorld();
  for (const name of ["family", "test", "puck-test"]) assert.equal((await listed(name)).region, "oc", name);
});

test("Channels made before #414 take the Account's region at the time, once", async () => {
  const { w, make, reg } = await regionWorld();
  await make({ name: "kitchen" });
  await call(w, "/portal/api/region", { method: "PUT", as: AS.owner, body: { region: "weur" } });
  // A register from before #414: its channels table has no region.
  w.stores.get(FIRST).exec("ALTER TABLE channels DROP COLUMN region");
  const after = w.restart();
  const list = (await call(after, "/portal/api/channels", { as: AS.owner })).body.list;
  assert.ok(list.length >= 4);
  for (const c of list) assert.equal(c.region, "weur", c.name);
  // Done once: a later change of the Account's region and another start leave them be.
  await call(after, "/portal/api/region", { method: "PUT", as: AS.owner, body: { region: "apac" } });
  const again = after.restart();
  for (const c of (await call(again, "/portal/api/channels", { as: AS.owner })).body.list) assert.equal(c.region, "weur", c.name);
  assert.ok(reg);
});
