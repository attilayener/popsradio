// Learning that the list changed (#207, RFC 0004): a change that alters a paired Radio's
// answer sends {"t":"channels"} to every connection that Radio has open by reference,
// the Channel it was just taken off included, and to no other.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, KEY } from "./paired-world.mjs";

const { changed } = await import("../src/channel-list.ts");

const OTHER = "x".repeat(43);
const heard = (ws) => ws.sent.filter((m) => m.t === "channels").length;

async function twoRadios() {
  const w = await world();
  const kitchen = await w.make("kitchen");
  const hall = await w.make("hall");
  w.pair("Kitchen R1", [kitchen.ref]);
  w.pair("Hall R1", [hall.ref], OTHER);
  const onKitchen = await w.object(kitchen.ref).join("Kitchen R1", `&radio=radio-${KEY.slice(0, 4)}`);
  const onHall = await w.object(hall.ref).join("Hall R1", `&radio=radio-${OTHER.slice(0, 4)}`);
  const byName = await w.object(kitchen.ref).join("Pop");
  const change = (fn) => changed(w.env, async () => (fn(), new Response(null, { status: 204 })), w.pairing);
  return { w, kitchen, hall, onKitchen, onHall, byName, change };
}

test("renaming a Channel tells the Radios that have it, and no other", async () => {
  const { w, kitchen, onKitchen, onHall, byName, change } = await twoRadios();
  const r = await change(() => w.reg.rename(kitchen.ref, "pantry", "local"));
  assert.equal(r.status, 204, "the change's own answer comes back");
  assert.equal(heard(onKitchen), 1);
  assert.equal(heard(onHall), 0);
  assert.equal(heard(byName), 0, "a join by name never hears it");
});

test("a change no Radio's list shows tells nobody", async () => {
  const { w, onKitchen, onHall, change } = await twoRadios();
  await change(() => w.reg.create("attic", "local"));
  assert.equal(heard(onKitchen) + heard(onHall), 0);
});

test("a Radio taken off a Channel hears it on that Channel", async () => {
  const { w, hall, onKitchen, onHall, change } = await twoRadios();
  await change(() => w.pair("Kitchen R1", [hall.ref]));
  assert.equal(heard(onKitchen), 1, "still on kitchen, which it was taken off");
  assert.equal(heard(onHall), 0);
});

test("a reorder tells only Radios whose order changed", async () => {
  const { w, kitchen, hall, onKitchen, onHall, change } = await twoRadios();
  w.pair("Hall R1", [hall.ref, kitchen.ref], OTHER);
  await change(() => w.reg.reorder(w.reg.list().map((c) => c.ref).reverse(), "local"));
  assert.equal(heard(onHall), 1, "two Channels, swapped");
  assert.equal(heard(onKitchen), 0, "one Channel: the same list");
});

test("with no paired Radios the change goes through and no Channel is asked", async () => {
  const w = await world();
  const asked = [];
  w.env.CHANNEL = { idFromName: (n) => n, get: (n) => (asked.push(n), {}) };
  const r = await changed(w.env, async () => new Response("ok"), w.pairing);
  assert.equal(await r.text(), "ok");
  assert.deepEqual(asked, []);
});
