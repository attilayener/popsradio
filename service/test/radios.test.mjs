// An Admin changes a paired Radio's Channels, renames it, or removes it (#280): the
// routes, over the real Account register (on Node's SQLite) and its record of changes.
//
// TEMPORARY(#206, #207): the Radio records are a stand-in store for #206's, and the
// Radio's connections stand-ins that note what they were asked: `changed` for #207's
// changed() (which sends {"t":"channels"} to each Radio whose list it altered), and
// `close` for closing a removed Radio on every Channel. When both land, these run over
// theirs, and the list's ETag, the `channels` message on a real connection, the 410 and
// the closed connection are checked end to end.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./fake-channel.mjs"; // lets Node load the service's .ts files
import { sqlStorage } from "./sql-storage.mjs";

const { Account } = await import("../src/account.ts");
const { radioRoutes, memberRoutes } = await import("../src/radios.ts");
const { admin } = await import("../src/admin.ts");
crypto.subtle.timingSafeEqual ??= (a, b) => Buffer.from(a).equals(Buffer.from(b));

const KEY = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
const MOVED_IN = ["family", "test", "puck-test"]; // the Channels every Account starts with

/** A stand-in for #206's store of Radio records. */
function memoryStore(...radios) {
  const all = new Map(radios.map((r) => [r.ref, structuredClone(r)]));
  return {
    byRef: (ref) => (all.has(ref) ? structuredClone(all.get(ref)) : undefined),
    byName: (name) => structuredClone([...all.values()].find((r) => r.name === name && r.state !== "removed")),
    save: (r) => void all.set(r.ref, structuredClone(r)),
    paired: () => [...all.values()].filter((r) => r.state === "paired").map((r) => structuredClone(r)),
  };
}

/** An Account with three Channels and two paired Radios, and the routes over it. */
function world() {
  const reg = new Account({ storage: { sql: sqlStorage() } }, {});
  const [kitchen, garage, shed] = ["kitchen", "garage", "shed"].map((n) => reg.create(n, "local").ref);
  const radio = { ref: "a".repeat(32), key: KEY, name: "Kitchen R1", channels: [kitchen, garage], state: "paired", model: "R1" };
  const other = { ref: "b".repeat(32), key: "x".repeat(43), name: "Puck", channels: [garage], state: "paired", model: "puck" };
  const store = memoryStore(radio, other);
  reg.radioStore = store;
  const setup = reg.changes(500).length;
  const told = [];
  const on = new Map(); // a Channel's object → the Radios on it now
  const env = { ACCOUNT: { idFromName: (n) => n, get: () => reg } };
  const links = {
    // As #207's changed(): the Radios whose record the change altered are told.
    async changed(change) {
      const before = new Map(store.paired().map((r) => [r.ref, JSON.stringify(r)]));
      const answer = await change();
      const altered = store.paired().filter((r) => before.get(r.ref) !== JSON.stringify(r));
      if (altered.length) told.push(["channels", altered.map((r) => r.ref)]);
      return answer;
    },
    async close(ref, objects) {
      told.push(["close", ref, [...objects].sort()]);
    },
    // Which Radios are on a Channel's object now, by reference.
    async on(object) {
      return on.get(object) ?? [];
    },
  };
  const answer = async (r) => ({ status: r.status, body: r.status === 204 ? null : await r.json() });
  const request = (method, body) => ({ method, json: async () => body });
  const call = async (method, path, body) => answer(await radioRoutes(request(method, body), env, path, "local", links));
  const members = async (method, channel, path = "") => answer(await memberRoutes(request(method), env, channel, path, "local", links));
  // The record of changes since the setup, oldest first.
  const recorded = () => reg.changes(500).reverse().slice(setup);
  return { reg, store, call, members, told, on, recorded, radio, other, kitchen, garage, shed };
}

test("changing a Radio's Channels and their order: saved, one entry, and the Radio told", async () => {
  const w = world();
  const r = await w.call("PATCH", `/${w.radio.ref}`, { channels: [w.shed, w.kitchen] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ref: w.radio.ref, name: "Kitchen R1", model: "R1", channels: [w.shed, w.kitchen] });
  assert.deepEqual(w.store.byRef(w.radio.ref).channels, [w.shed, w.kitchen]);
  const [e, ...more] = w.recorded();
  assert.deepEqual(more, []);
  assert.deepEqual({ ...e, at: undefined }, {
    at: undefined, admin: "local", action: "channels changed", radio: true, ref: w.radio.ref, name: "Kitchen R1", order: ["shed", "kitchen"],
  });
  assert.deepEqual(w.told, [["channels", [w.radio.ref]]]);
});

test("renaming a Radio: its new name is the Member name it joins with next, one entry, and the Radio told", async () => {
  const w = world();
  const r = await w.call("PATCH", `/${w.radio.ref}`, { name: "Nana's R1" });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, "Nana's R1");
  assert.equal(w.store.byRef(w.radio.ref).name, "Nana's R1");
  assert.deepEqual(w.recorded().map(({ at, ...e }) => e), [
    { admin: "local", action: "renamed", radio: true, ref: w.radio.ref, name: "Nana's R1", from: "Kitchen R1" },
  ]);
  assert.deepEqual(w.told, [["channels", [w.radio.ref]]]);
});

test("removing a Radio: removed for good, one entry, and closed on every Channel in use", async () => {
  const w = world();
  w.reg.setArchived(w.shed, true, "local");
  const before = w.recorded().length;
  const r = await w.call("DELETE", `/${w.radio.ref}`);
  assert.equal(r.status, 204);
  assert.equal(w.store.byRef(w.radio.ref).state, "removed");
  assert.deepEqual(w.recorded().slice(before).map(({ at, ...e }) => e), [
    { admin: "local", action: "removed", radio: true, ref: w.radio.ref, name: "Kitchen R1" },
  ]);
  // Every Channel in use, not only its own, since the token lets it onto any; not the
  // archived shed, which has closed everyone already. A moved-in Channel's object is its name.
  const inUse = w.reg.list().filter((c) => !c.archived).map((c) => (MOVED_IN.includes(c.name) ? c.name : c.ref));
  assert.deepEqual(w.told, [["close", w.radio.ref, inUse.sort()]]);
  // Removed is for good: no more changes, and removing again is 404.
  assert.equal((await w.call("PATCH", `/${w.radio.ref}`, { name: "Back" })).status, 404);
  assert.equal((await w.call("DELETE", `/${w.radio.ref}`)).status, 404);
  assert.equal(w.recorded().length, before + 1);
});

test("refused changes write no entry and tell no Radio", async () => {
  const w = world();
  w.reg.setArchived(w.shed, true, "local");
  const before = w.recorded().length;
  const cases = [
    ["PATCH", `/${"c".repeat(32)}`, { name: "Nobody" }, 404],
    ["DELETE", `/${"c".repeat(32)}`, undefined, 404],
    ["PATCH", `/${w.radio.ref}`, { name: "Puck" }, 409], // the other Radio's name
    ["PATCH", `/${w.radio.ref}`, { name: "" }, 400],
    ["PATCH", `/${w.radio.ref}`, { name: "x".repeat(33) }, 400],
    ["PATCH", `/${w.radio.ref}`, { name: "bell\u0007" }, 400],
    ["PATCH", `/${w.radio.ref}`, { channels: ["d".repeat(32)] }, 400], // no such Channel
    ["PATCH", `/${w.radio.ref}`, { channels: [w.kitchen, w.kitchen] }, 400], // twice
    ["PATCH", `/${w.radio.ref}`, { channels: [w.kitchen, w.shed] }, 400], // archived, and it isn't on it
    ["PATCH", `/${w.radio.ref}`, { channels: "kitchen" }, 400],
    ["PATCH", `/${w.radio.ref}`, { name: "A", channels: [] }, 400], // both
    ["PATCH", `/${w.radio.ref}`, {}, 400], // neither
    ["PUT", `/${w.radio.ref}`, {}, 405],
  ];
  for (const [method, path, body, status] of cases) {
    assert.equal((await w.call(method, path, body)).status, status, `${method} ${path} ${JSON.stringify(body)}`);
  }
  assert.equal(w.recorded().length, before);
  assert.deepEqual(w.told, []);
});

test("a change that changes nothing writes no entry and tells no Radio", async () => {
  const w = world();
  assert.equal((await w.call("PATCH", `/${w.radio.ref}`, { name: "Kitchen R1" })).status, 200);
  assert.equal((await w.call("PATCH", `/${w.radio.ref}`, { channels: [w.kitchen, w.garage] })).status, 200);
  assert.deepEqual(w.recorded(), []);
  assert.deepEqual(w.told, []);
});

test("an archived Channel a Radio is on may stay on its list; taking every Channel off leaves it paired with none", async () => {
  const w = world();
  w.reg.setArchived(w.garage, true, "local");
  const before = w.recorded().length;
  assert.equal((await w.call("PATCH", `/${w.radio.ref}`, { channels: [w.garage, w.kitchen] })).status, 200);
  assert.equal((await w.call("PATCH", `/${w.radio.ref}`, { channels: [] })).status, 200);
  assert.equal(w.store.byRef(w.radio.ref).state, "paired");
  assert.deepEqual(w.recorded().slice(before).map((e) => e.order), [["garage", "kitchen"], []]);
});

test("GET the Radios: every paired Radio, by name, never its key", async () => {
  const w = world();
  w.store.save({ ref: "c".repeat(32), key: "y".repeat(43), name: "Gone", channels: [], state: "removed" });
  const r = await w.call("GET", "");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    list: [
      { ref: w.radio.ref, name: "Kitchen R1", model: "R1", channels: [w.kitchen, w.garage] },
      { ref: w.other.ref, name: "Puck", model: "puck", channels: [w.garage] },
    ],
  });
});

// From the Channel's side: its Members are the Radios linked to it.

test("a Channel's Members: the paired Radios on its list, and which are on it now", async () => {
  const w = world();
  w.on.set(w.garage, [w.other.ref]);
  const r = await w.members("GET", w.garage);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    list: [
      { ref: w.radio.ref, name: "Kitchen R1", model: "R1", on: false },
      { ref: w.other.ref, name: "Puck", model: "puck", on: true },
    ],
  });
  assert.deepEqual((await w.members("GET", w.shed)).body, { list: [] });
  assert.equal((await w.members("GET", "d".repeat(32))).status, 404);
});

test("adding a Radio to a Channel puts the Channel last on its list: one entry, and the Radio told", async () => {
  const w = world();
  const r = await w.members("PUT", w.shed, `/${w.other.ref}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.channels, [w.garage, w.shed]);
  assert.deepEqual(w.recorded().map((e) => [e.action, e.name, e.order]), [["channels changed", "Puck", ["garage", "shed"]]]);
  assert.deepEqual(w.told, [["channels", [w.other.ref]]]);
  // Already a Member: nothing changes.
  assert.equal((await w.members("PUT", w.shed, `/${w.other.ref}`)).status, 200);
  assert.equal(w.recorded().length, 1);
});

test("taking a Radio off a Channel removes it from its list and keeps the rest in order: one entry, and the Radio told", async () => {
  const w = world();
  const r = await w.members("DELETE", w.kitchen, `/${w.radio.ref}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.channels, [w.garage]);
  assert.deepEqual(w.recorded().map((e) => [e.action, e.name, e.order]), [["channels changed", "Kitchen R1", ["garage"]]]);
  assert.deepEqual(w.told, [["channels", [w.radio.ref]]]);
  // Not a Member: nothing changes.
  assert.equal((await w.members("DELETE", w.kitchen, `/${w.radio.ref}`)).status, 200);
  assert.equal(w.recorded().length, 1);
});

test("refused Member changes write no entry and tell no Radio", async () => {
  const w = world();
  w.reg.setArchived(w.shed, true, "local");
  const before = w.recorded().length;
  assert.equal((await w.members("PUT", "d".repeat(32), `/${w.radio.ref}`)).status, 404); // no such Channel
  assert.equal((await w.members("PUT", w.kitchen, `/${"c".repeat(32)}`)).status, 404); // no such Radio
  assert.equal((await w.members("PUT", w.shed, `/${w.radio.ref}`)).status, 400); // archived
  assert.equal((await w.members("POST", w.kitchen, `/${w.radio.ref}`)).status, 405);
  assert.equal(w.recorded().length, before);
  assert.deepEqual(w.told, []);
});

test("/admin/radios and a Channel's /members are reached through the local admin route, and closing asks each Channel's object", async () => {
  const w = world();
  const asked = [];
  const env = {
    ADMIN_PLACEHOLDER: "on",
    TEST_TOKEN: "t",
    ACCOUNT: { idFromName: (n) => n, get: () => w.reg },
    CHANNEL: {
      idFromName: (n) => n,
      get: (object) => ({
        radiosOn: async () => (object === w.kitchen ? [w.radio.ref] : []),
        closeRadio: async (ref) => (asked.push([object, ref]), 0),
      }),
    },
  };
  const go = async (method, path, body) => {
    const r = await admin({ method, json: async () => body }, env, new URL(`http://x${path}?token=t`));
    return { status: r.status, body: r.status === 204 || r.status === 404 && !r.headers.get("content-type") ? null : await r.json() };
  };
  assert.equal((await go("GET", "/admin/radios")).body.list.length, 2);
  assert.deepEqual((await go("GET", `/admin/channels/${w.kitchen}/members`)).body.list.map((m) => [m.name, m.on]), [["Kitchen R1", true]]);
  assert.equal((await go("PUT", `/admin/channels/${w.shed}/members/${w.other.ref}`)).status, 200);
  assert.equal((await go("PATCH", `/admin/radios/${w.radio.ref}`, { name: "Den R1" })).status, 200);
  assert.equal((await go("DELETE", `/admin/radios/${w.radio.ref}`)).status, 204);
  assert.ok(asked.some(([o, r]) => o === w.kitchen && r === w.radio.ref));
  assert.deepEqual(w.recorded().map((e) => e.action), ["channels changed", "renamed", "removed"]);
  // Off without the placeholder, as /admin/channels is.
  const off = await admin({ method: "GET" }, { ...env, ADMIN_PLACEHOLDER: undefined }, new URL("http://x/admin/radios?token=t"));
  assert.equal(off.status, 404);
});
