// Pairing a Radio, per Account (#206 on #334): the real Worker, directory and registers
// (test/accounts-world.mjs), and a Radio with its own Ed25519 key (test/pair-radio.mjs).
// A key waits for an Admin in the directory, in no Account; an Admin adding it puts it in
// the Account they're acting in, and from then on it reaches that Account and no other.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { world, FIRST } from "./accounts-world.mjs";
import { testRadio } from "./pair-radio.mjs";

const { identify } = await import("../src/identity.ts");
const { accountOf } = await import("../src/which-account.ts");

const B = "id(bea)";
const HOST = "https://pops-api.chrisbarlow.nz";
const UPGRADE = { Upgrade: "websocket", "Sec-WebSocket-Protocol": "overline.v1" };

/** A signed request from `radio`, through the Worker. */
async function signed(w, radio, method, path, body) {
  const text = body === undefined ? "" : JSON.stringify(body);
  const [p, q = ""] = path.split("?");
  const url = new URL(await radio.signUrl(method, HOST + p, text, { query: q }));
  const headers = body !== undefined ? { "Content-Type": "application/json" } : path.startsWith("/channel/") ? UPGRADE : {};
  return w.call(url.pathname + url.search, { method, headers, ...(body !== undefined && { rawBody: text }) });
}

/** Who the seam says a signed GET from `radio` is, and the Account it acts for. */
async function who(w, radio) {
  const id = await identify(new Request(await radio.signUrl("GET", `${HOST}/transcripts`, "", { query: "channel=kitchen&before=1" })), w.env);
  return { id, account: await accountOf(id, w.env) };
}

async function twoAccounts() {
  const w = world();
  await w.seat("bea@example.com", B, "owner");
  const kitchen = w.register(FIRST).create("kitchen", "chris@example.com");
  const garden = w.register(B).create("garden", "bea@example.com");
  return { w, kitchen, garden };
}

const pair = async (w, radio) => {
  const r = await signed(w, radio, "POST", "/radio/pair", { alg: "Ed25519", model: "R1" });
  return { status: r.status, body: await r.json() };
};

test("a key waits in no Account: not paired (403), and no Account lists it, until an Admin adds it in theirs", async () => {
  const { w, kitchen, garden } = await twoAccounts();
  const radio = await testRadio();
  const waiting = await pair(w, radio);
  assert.equal(waiting.body.state, "waiting");
  const { code } = waiting.body;

  assert.deepEqual((await who(w, radio)).id, { kind: "nobody", refused: { status: 403, error: "Not paired" } });
  assert.equal((await signed(w, radio, "GET", "/channel/kitchen/ws?name=Pop")).status, 401);
  for (const id of [FIRST, B]) assert.deepEqual(w.register(id).listRadios(), []);
  // Any Admin may look the code up: the code is what proves the Radio is in front of them.
  assert.equal((await (await w.call(`/portal/api/radios/code/${code}`, { as: "bea@example.com" })).json()).model, "R1");

  // Chris adds it in A, with A's kitchen. B's garden is no Channel of A's.
  const bad = await w.call("/portal/api/radios", { method: "POST", as: "chris@example.com", body: { code, name: "Kitchen R1", channels: [garden.ref] } });
  assert.equal(bad.status, 400);
  const added = await w.call("/portal/api/radios", { method: "POST", as: "chris@example.com", body: { code, name: "Kitchen R1", channels: [kitchen.ref] } });
  assert.equal(added.status, 201);
  const radioRef = (await added.json()).ref;

  assert.deepEqual(w.register(FIRST).listRadios().map((r) => r.name), ["Kitchen R1"]);
  assert.deepEqual(w.register(B).listRadios(), []);
  assert.equal(w.register(FIRST).changes(1)[0].action, "added Radio");
  assert.ok(!w.register(B).changes(500).some((c) => c.action === "added Radio"));
  assert.deepEqual(w.directorySql().exec("SELECT key, account FROM radio_keys").toArray().map((r) => [r.key, r.account]), [[radio.key, FIRST]]);

  // Its code is used: Bea can't add it in B, or look it up.
  const late = await w.call("/portal/api/radios", { method: "POST", as: "bea@example.com", body: { code, name: "Mine", channels: [garden.ref] } });
  assert.equal(late.status, 404);
  assert.equal((await w.call(`/portal/api/radios/code/${code}`, { as: "bea@example.com" })).status, 404);

  // From now on the key is A's Radio: it joins A's kitchen, and B's garden is as a Channel in no Account.
  const seen = await who(w, radio);
  assert.equal(seen.id.kind, "radio");
  assert.equal(seen.id.radio.ref, radioRef);
  assert.equal(seen.account, FIRST);
  assert.equal(await (await signed(w, radio, "GET", "/channel/kitchen/ws?name=Pop")).text(), `joined ${w.register(FIRST).resolve("kitchen").object}`);
  for (const channel of ["garden", "nowhere"]) {
    const r = await signed(w, radio, "GET", `/channel/${channel}/ws?name=Pop`);
    assert.equal(`${r.status} ${await r.text()}`, "400 No such Channel\n", channel);
  }

  // Its next poll (RFC 0003: no more than one every 2 s) hears it was added, from A.
  await sleep(2100);
  assert.deepEqual(await pair(w, radio), { status: 200, body: { state: "paired", name: "Kitchen R1" } });

  // Bea can't remove A's Radio; Chris can, and then its key is refused for good.
  assert.equal((await w.call(`/portal/api/radios/${radioRef}`, { method: "DELETE", as: "bea@example.com" })).status, 404);
  assert.equal((await w.call(`/portal/api/radios/${radioRef}`, { method: "DELETE", as: "chris@example.com" })).status, 204);
  assert.deepEqual((await who(w, radio)).id, { kind: "nobody", refused: { status: 410, error: "Removed" } });
  assert.equal((await pair(w, radio)).status, 410);
});

test("a Person with no role can't add a Radio, and the code still waits", async () => {
  const { w, kitchen } = await twoAccounts();
  w.register(FIRST).addPerson("pat@example.com", "none");
  w.directorySql().exec("INSERT INTO persons (who, account, role) VALUES ('pat@example.com', ?, 'none')", FIRST);
  const { body } = await pair(w, await testRadio());
  const r = await w.call("/portal/api/radios", { method: "POST", as: "pat@example.com", body: { code: body.code, name: "Mine", channels: [kitchen.ref] } });
  assert.equal(r.status, 403);
  assert.equal((await w.call(`/portal/api/radios/code/${body.code}`, { as: "chris@example.com" })).status, 200);
});

test("an Account that refuses the key after the directory handed it over puts it back to waiting", async () => {
  const { w, kitchen } = await twoAccounts();
  const radio = await testRadio();
  const { body } = await pair(w, radio);
  const dir = w.env.DIRECTORY.get();
  const handed = await dir.claimCode(body.code, FIRST);
  assert.equal(await dir.accountOfKey(radio.key), FIRST);
  assert.equal(w.register(FIRST).adopt(handed, "", [kitchen.ref], "chris@example.com"), "bad name");
  await dir.unclaim(handed);
  assert.equal(await dir.accountOfKey(radio.key), null);
  assert.equal((await dir.peekCode(body.code)).model, "R1");
  assert.deepEqual(w.register(FIRST).listRadios(), []);
});

test("a Radio paired in today's Account before the directory is that Account's when it moves in", async () => {
  const w = world();
  const a = w.register(FIRST);
  const kitchen = a.create("kitchen", "chris@example.com");
  // As #206 on main paired it: registered and added in the one Account's own store.
  const radio = await testRadio();
  const now = Date.now();
  w.stores
    .get(FIRST)
    .exec(
      "INSERT INTO radios (ref, key, model, name, channels, state, registered, last_pair, added_by, added_at) VALUES ('00112233445566778899aabbccddeeff', ?, 'R1', 'Old R1', ?, 'paired', ?, 0, 'chris@example.com', ?)",
      radio.key,
      JSON.stringify([kitchen.ref]),
      now,
      now,
    );
  const seen = await who(w, radio);
  assert.equal(seen.id.kind, "radio");
  assert.equal(seen.account, FIRST);
});
