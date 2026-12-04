// Learning that the list changed (#207, RFC 0004): an Admin's change that alters a paired
// Radio's answer sends {"t":"channels"} to every connection that Radio has open by
// reference, the Channel it was just taken off included, and to no other. All within the
// Account the change is in (#334): no other Account's Radios hear it, and none of its
// Channels is asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, B, FIRST, TOKEN, WS } from "./paired-world.mjs";

const { changed } = await import("../src/channel-list.ts");

const heard = (ws) => ws.sent.filter((m) => m.t === "channels").length;

/** Joins `radio` to the Channel `ref` by reference; its connection. */
async function joinByRef(w, radio, name, ref, account = FIRST) {
  const r = await radio.call(`/ref/${ref}/ws`, { headers: WS });
  assert.equal(r.status, 101, `${name} joins by reference`);
  return w.object(name, account).sockets.at(-1);
}

async function twoRadios() {
  const w = await world();
  const kitchen = await w.make("kitchen");
  const hall = await w.make("hall");
  const kRadio = await w.pair("Kitchen R1", [kitchen.ref]);
  const hRadio = await w.pair("Hall R1", [hall.ref]);
  const onKitchen = await joinByRef(w, kRadio, "kitchen", kitchen.ref);
  const onHall = await joinByRef(w, hRadio, "hall", hall.ref);
  const byName = await w.object("kitchen").join("Pop");
  // Bea's Account: a Radio on her own kitchen, which A's changes must never reach.
  const bKitchen = await w.make("kitchen", B);
  const bRadio = await w.pair("Bea's R1", [bKitchen.ref], B);
  const onB = await joinByRef(w, bRadio, "kitchen", bKitchen.ref, B);
  const admin = (path, method, body) => w.call(`/admin/channels${path}`, { method, body, token: TOKEN });
  return { w, kitchen, hall, kRadio, hRadio, onKitchen, onHall, byName, bKitchen, onB, admin };
}

test("renaming a Channel tells the Radios that have it, and no other", async () => {
  const { kitchen, onKitchen, onHall, byName, onB, admin } = await twoRadios();
  const r = await admin(`/${kitchen.ref}`, "PATCH", { name: "pantry" });
  assert.equal(r.status, 200, "the change's own answer comes back");
  assert.equal(heard(onKitchen), 1);
  assert.equal(heard(onHall), 0);
  assert.equal(heard(byName), 0, "a join by name never hears it");
  assert.equal(heard(onB), 0, "nor another Account's Radio");
});

test("a change no Radio's list shows tells nobody", async () => {
  const { onKitchen, onHall, admin } = await twoRadios();
  assert.equal((await admin("", "POST", { name: "attic" })).status, 201);
  assert.equal(heard(onKitchen) + heard(onHall), 0);
});

test("a Radio taken off a Channel hears it on that Channel", async () => {
  const { w, hall, kRadio, onKitchen, onHall } = await twoRadios();
  // Changing a paired Radio's Channels is #280's, through the RadioStore seam.
  await changed(w.env, FIRST, async () => {
    const store = w.register(FIRST).radioStore();
    store.save({ ...store.byRef(kRadio.ref), channels: [hall.ref] });
    return new Response(null, { status: 204 });
  });
  assert.equal(heard(onKitchen), 1, "still on kitchen, which it was taken off");
  assert.equal(heard(onHall), 0);
});

// Since #280 a removed Radio's connections are closed (RFC 0003, "Removal"), so it
// reconnects and meets 410, rather than hearing channels and fetching a 410 list.
test("removing a Radio through the Portal closes its connections, and no other Radio hears anything", async () => {
  const { w, kRadio, onKitchen, onHall } = await twoRadios();
  assert.equal((await w.call(`/portal/api/radios/${kRadio.ref}`, { method: "DELETE", as: "chris@example.com" })).status, 204);
  assert.equal(onKitchen.readyState, 3);
  assert.equal(onHall.readyState, 1);
  assert.equal(heard(onHall), 0);
});

test("a reorder tells only Radios whose order changed", async () => {
  const { w, kitchen, hall, hRadio, onKitchen, onHall, admin } = await twoRadios();
  const store = w.register(FIRST).radioStore();
  store.save({ ...store.byRef(hRadio.ref), channels: [hall.ref, kitchen.ref] });
  const refs = w.register(FIRST).list().map((c) => c.ref).reverse();
  assert.equal((await admin("/order", "PUT", { refs })).status, 200);
  assert.equal(heard(onHall), 1, "two Channels, swapped");
  assert.equal(heard(onKitchen), 0, "one Channel: the same list");
});

test("a change in another Account tells only that Account's Radios, and asks none of A's Channels", async () => {
  const { w, bKitchen, onKitchen, onHall, onB } = await twoRadios();
  const asked = [];
  const real = w.env.CHANNEL;
  w.env.CHANNEL = { idFromName: real.idFromName, get: (n) => (asked.push(n), real.get(n)) };
  const r = await w.call(`/portal/api/channels/${bKitchen.ref}`, { method: "PATCH", as: "bea@example.com", body: { name: "scullery" } });
  assert.equal(r.status, 200);
  assert.equal(heard(onB), 1);
  assert.equal(heard(onKitchen) + heard(onHall), 0);
  const aObjects = new Set(w.register(FIRST).list().map((c) => w.register(FIRST).resolveRef(c.ref)).filter((f) => typeof f !== "string").map((f) => f.object));
  assert.deepEqual(asked.filter((n) => aObjects.has(n)), [], "no Channel of A's was asked");
});

test("with no paired Radios the change goes through and no Channel is asked", async () => {
  const w = await world();
  const asked = [];
  w.env.CHANNEL = { idFromName: (n) => n, get: (n) => (asked.push(n), {}) };
  const r = await changed(w.env, FIRST, async () => new Response("ok"));
  assert.equal(await r.text(), "ok");
  assert.deepEqual(asked, []);
});
