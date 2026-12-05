// A paired Radio's Channel list (#207, RFC 0004 "The Channel list"): GET /radio/channels,
// signed as RFC 0003 says, from the Radio's own Account (#334), through the real Worker.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { world, clock, B, FIRST, TOKEN } from "./paired-world.mjs";
import { testRadio } from "./pair-radio.mjs";

let time;
afterEach(() => time?.restore());

/** The Radio's list, a second after its last, as a Radio fetches it. */
async function list(radio, headers = {}, method = "GET") {
  time.tick();
  return radio.call("/radio/channels", { method, headers });
}

async function kitchenAndFamily() {
  time = clock();
  const w = await world();
  const kitchen = await w.make("kitchen");
  const family = w.register(FIRST).resolve("family");
  const radio = await w.pair("Kitchen R1", [family.ref, kitchen.ref]);
  return { w, kitchen, family, radio };
}

test("a paired key gets its Channels in its Account's order, with its name and an ETag", async () => {
  const { w, kitchen, family, radio } = await kitchenAndFamily();
  w.register(FIRST).reorder([kitchen.ref, ...w.register(FIRST).list().map((c) => c.ref).filter((r) => r !== kitchen.ref)], "local");
  const r = await list(radio);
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
  const { radio } = await kitchenAndFamily();
  const tag = (await list(radio)).headers.get("ETag");
  const r = await list(radio, { "If-None-Match": tag });
  assert.equal(r.status, 304);
  assert.equal(r.headers.get("ETag"), tag);
  assert.equal(await r.text(), "");
  assert.equal((await list(radio, { "If-None-Match": '"something-else"' })).status, 200);
});

test("renaming, reordering, archiving and renaming the Radio each change the ETag", async () => {
  const { w, kitchen, radio } = await kitchenAndFamily();
  const reg = w.register(FIRST);
  const seen = new Set();
  const tag = async () => {
    const t = (await list(radio)).headers.get("ETag");
    assert.ok(!seen.has(t), `a new ETag each time (${[...seen].length} before)`);
    seen.add(t);
  };
  await tag();
  reg.rename(kitchen.ref, "pantry", "local");
  await tag();
  reg.reorder(reg.list().map((c) => c.ref).reverse(), "local");
  await tag();
  reg.setArchived(kitchen.ref, true, "local");
  await tag();
  const store = reg.radioStore();
  store.save({ ...store.byRef(radio.ref), name: "Pantry R1" });
  await tag();
});

test("archived Channels are left out, and with none left the list is empty", async () => {
  const { w, kitchen, family, radio } = await kitchenAndFamily();
  w.register(FIRST).setArchived(kitchen.ref, true, "local");
  assert.deepEqual((await (await list(radio)).json()).list.map((c) => c.name), ["family"]);
  w.register(FIRST).setArchived(family.ref, true, "local");
  assert.deepEqual(await (await list(radio)).json(), { radio: "Kitchen R1", list: [] });
});

test("the list is the Radio's own Account's: another Account's Channels of the same name never show", async () => {
  const { w, radio } = await kitchenAndFamily();
  await w.make("kitchen", B);
  const bRadio = await w.pair("Bea's R1", [w.register(B).resolve("kitchen").ref], B);
  const mine = await (await list(radio)).json();
  const bea = await (await list(bRadio)).json();
  assert.deepEqual(bea, { radio: "Bea's R1", list: [{ ref: w.register(B).resolve("kitchen").ref, name: "kitchen" }] });
  assert.ok(!mine.list.some((c) => c.ref === bea.list[0].ref), "B's kitchen isn't on A's Radio's list");
});

test("a key in no Account is 403 not paired; a removed one 410 removed; a malformed one 400", async () => {
  time = clock();
  const w = await world();
  const radio = await w.pair("Kitchen R1", [w.register(FIRST).resolve("family").ref]);
  assert.equal((await w.call("/portal/api/radios/" + radio.ref, { method: "DELETE", as: "chris@example.com" })).status, 204);
  const stranger = new URL(await (await testRadio()).signUrl("GET", "https://pops-api.chrisbarlow.nz/radio/channels"));
  let r = await w.call(stranger.pathname + stranger.search);
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: "Not paired" });
  r = await list(radio);
  assert.equal(r.status, 410);
  assert.deepEqual(await r.json(), { error: "Removed" });
  r = await w.call(`/radio/channels?key=${"x".repeat(43)}&ts=${Date.now()}&nonce=${"A".repeat(22)}&sig=${"s".repeat(86)}`);
  assert.equal(r.status, 400);
  r = await w.call("/radio/channels", { token: TOKEN });
  assert.equal(r.status, 400, "the test token alone is a signature missing");
  assert.equal((await w.call("/radio/channels")).status, 400, "unsigned: a signature missing (RFC 0003, check 1)");
  assert.equal((await w.call("/radio/channels", { as: "chris@example.com" })).status, 401, "a Person isn't a Radio");
});

test("more than one list a second for a key is 429 with Retry-After", async () => {
  const { radio } = await kitchenAndFamily();
  assert.equal((await list(radio)).status, 200);
  const r = await radio.call("/radio/channels");
  assert.equal(r.status, 429);
  assert.deepEqual(await r.json(), { error: "Too many" });
  assert.ok(Number(r.headers.get("Retry-After")) >= 1);
});

test("anything but GET is 405", async () => {
  const { radio } = await kitchenAndFamily();
  assert.equal((await list(radio, {}, "POST")).status, 405);
});

// talk.html lists from the site (#284), as it pairs: the same CORS as /radio/pair.
const SITE = "https://popsradio.chrisbarlow.nz";

test("the site's preflight is 204 with Allow-Origin, GET and If-None-Match; another origin gets none", async () => {
  const { w } = await kitchenAndFamily();
  const pre = await w.call("/radio/channels", { method: "OPTIONS", headers: { Origin: SITE, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "if-none-match" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.match(pre.headers.get("Access-Control-Allow-Methods"), /GET/);
  assert.match(pre.headers.get("Access-Control-Allow-Headers"), /If-None-Match/i);
  const elsewhere = await w.call("/radio/channels", { method: "OPTIONS", headers: { Origin: "https://example.com" } });
  assert.equal(elsewhere.headers.get("Access-Control-Allow-Origin"), null);
});

test("every answer to the site carries Allow-Origin and exposes the ETag, a 304 and a refusal included", async () => {
  const { w, radio } = await kitchenAndFamily();
  const r = await list(radio, { Origin: SITE });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.match(r.headers.get("Access-Control-Expose-Headers"), /ETag/);
  const same = await list(radio, { Origin: SITE, "If-None-Match": r.headers.get("ETag") });
  assert.equal(same.status, 304);
  assert.equal(same.headers.get("Access-Control-Allow-Origin"), SITE);
  const refused = await w.call("/radio/channels", { headers: { Origin: SITE } });
  assert.equal(refused.status, 400);
  assert.equal(refused.headers.get("Access-Control-Allow-Origin"), SITE);
});
