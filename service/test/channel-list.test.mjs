// A paired Radio's Channel list (#207, RFC 0004 "The Channel list"): GET /radio/channels,
// signed as RFC 0003 says, over the real Account. Pairing (#206) is a stand-in here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, SIGNED } from "./paired-world.mjs";

const { radioChannels } = await import("../src/channel-list.ts");

const fetchList = (w, headers = {}, method = "GET") => {
  const url = new URL(`https://pops-api.example/radio/channels?${SIGNED}`);
  return radioChannels(new Request(url, { method, headers }), w.env, url, w.pairing);
};

test("a paired key gets its Channels in the Account's order, with its name and an ETag", async () => {
  const w = await world();
  const kitchen = await w.make("kitchen");
  const family = w.reg.resolve("family");
  w.pair("Kitchen R1", [family.ref, kitchen.ref]);
  w.reg.reorder([kitchen.ref, ...w.reg.list().map((c) => c.ref).filter((r) => r !== kitchen.ref)], "local");

  const r = await fetchList(w);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("Content-Type"), /application\/json/);
  assert.match(r.headers.get("ETag"), /^"[^"]+"$/, "a strong ETag");
  assert.deepEqual(await r.json(), {
    radio: "Kitchen R1",
    list: [
      { ref: kitchen.ref, name: "kitchen" },
      { ref: family.ref, name: "family" },
    ],
  });
});

test("the same ETag in If-None-Match gives 304 with no body", async () => {
  const w = await world();
  w.pair("Kitchen R1", [w.reg.resolve("family").ref]);
  const tag = (await fetchList(w)).headers.get("ETag");
  const r = await fetchList(w, { "If-None-Match": tag });
  assert.equal(r.status, 304);
  assert.equal(r.headers.get("ETag"), tag);
  assert.equal(await r.text(), "");
  assert.equal((await fetchList(w, { "If-None-Match": '"something-else"' })).status, 200);
});

test("renaming, reordering, archiving and renaming the Radio each change the ETag", async () => {
  const w = await world();
  const kitchen = await w.make("kitchen");
  const family = w.reg.resolve("family");
  w.pair("Kitchen R1", [family.ref, kitchen.ref]);
  const seen = new Set();
  const tag = async () => {
    const t = (await fetchList(w)).headers.get("ETag");
    assert.ok(!seen.has(t), `a new ETag each time (${[...seen].length} before)`);
    seen.add(t);
  };
  await tag();
  w.reg.rename(kitchen.ref, "pantry", "local");
  await tag();
  w.reg.reorder(w.reg.list().map((c) => c.ref).reverse(), "local");
  await tag();
  w.reg.setArchived(kitchen.ref, true, "local");
  await tag();
  w.pair("Pantry R1", [family.ref, kitchen.ref]);
  await tag();
});

test("archived Channels are left out", async () => {
  const w = await world();
  const kitchen = await w.make("kitchen");
  w.pair("Kitchen R1", [kitchen.ref, w.reg.resolve("family").ref]);
  w.reg.setArchived(kitchen.ref, true, "local");
  assert.deepEqual((await (await fetchList(w)).json()).list.map((c) => c.name), ["family"]);
});

test("a paired key with no Channels gets an empty list", async () => {
  const w = await world();
  w.pair("Kitchen R1", []);
  const r = await fetchList(w);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { radio: "Kitchen R1", list: [] });
});

test("a refused signature is answered as pairing says, as JSON", async () => {
  const w = await world();
  let r = await fetchList(w);
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: "not paired" });
  w.refuse({ status: 410, error: "removed" });
  r = await fetchList(w);
  assert.equal(r.status, 410);
  assert.deepEqual(await r.json(), { error: "removed" });
});

test("more than one list a second for a key is 429 with Retry-After", async () => {
  const w = await world();
  w.pair("Kitchen R1", []);
  w.pairing.allow = async () => false;
  const r = await fetchList(w);
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get("Retry-After")) >= 1);
});

test("anything but GET is 405", async () => {
  const w = await world();
  assert.equal((await fetchList(w, {}, "POST")).status, 405);
});
