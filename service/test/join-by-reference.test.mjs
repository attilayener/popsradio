// Joining by reference (#207, RFC 0004 "Joining by reference"): /ref/<ref>/ws, signed as
// RFC 0003 says, through the real Worker. The Member name is the Radio's own, from its
// record; `name` is ignored. The reference is looked up in the Radio's own Account only
// (#334): another Account's reference answers as one in no Account does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, B, FIRST, TOKEN, WS } from "./paired-world.mjs";
import { testRadio } from "./pair-radio.mjs";

const answer = async (r) => `${r.status} ${await r.text()}`;

async function kitchen() {
  const w = await world();
  const c = await w.make("kitchen");
  const radio = await w.pair("Kitchen R1", [c.ref]);
  return { w, kitchen: c, radio };
}

test("a paired Radio joins with the name in its record; a name it sends is ignored", async () => {
  const { w, kitchen: c, radio } = await kitchen();
  const r = await radio.call(`/ref/${c.ref}/ws?name=Someone%20else`, { headers: WS });
  assert.equal(r.status, 101);
  assert.equal(r.headers?.["Sec-WebSocket-Protocol"], "overline.v1");
  const pop = await w.object("kitchen").join("Pop");
  assert.deepEqual(pop.sent[0].members.map((m) => m.name), ["Kitchen R1", "Pop"]);
});

test("the token may come too, as RFC 0004 has it while it lasts", async () => {
  const { kitchen: c, radio } = await kitchen();
  assert.equal((await radio.call(`/ref/${c.ref}/ws`, { headers: WS, token: TOKEN })).status, 101);
});

test("the connection carries the Radio, so it hears channels; a join by name to the same Channel lands beside it", async () => {
  const { w, kitchen: c, radio } = await kitchen();
  assert.equal((await radio.call(`/ref/${c.ref}/ws`, { headers: WS })).status, 101);
  assert.equal((await w.call("/channel/kitchen/ws?name=Pop", { token: TOKEN, headers: WS })).status, 101);
  assert.equal(w.object("kitchen").sockets.length, 2);
  assert.equal(await w.object("kitchen").ch.channels([radio.ref]), 1, "only the connection by reference");
});

test("an unknown reference is 404 No such Channel; an archived one 404 The Channel is archived", async () => {
  const { w, kitchen: c, radio } = await kitchen();
  assert.equal(await answer(await radio.call(`/ref/${"f".repeat(32)}/ws`, { headers: WS })), "404 No such Channel\n");
  w.register(FIRST).setArchived(c.ref, true, "local");
  assert.equal(await answer(await radio.call(`/ref/${c.ref}/ws`, { headers: WS })), "404 The Channel is archived\n");
});

test("another Account's reference answers as one in no Account, and reaches nothing", async () => {
  const { w, radio } = await kitchen();
  const bKitchen = await w.make("kitchen", B);
  const before = w.object("kitchen", B).sockets.length;
  const atB = await answer(await radio.call(`/ref/${bKitchen.ref}/ws`, { headers: WS }));
  const nowhere = await answer(await radio.call(`/ref/${"0".repeat(32)}/ws`, { headers: WS }));
  assert.equal(atB, "404 No such Channel\n");
  assert.equal(atB, nowhere);
  assert.equal(w.object("kitchen", B).sockets.length, before);
});

test("a reference that breaks the syntax is 400 Bad reference", async () => {
  const { radio } = await kitchen();
  for (const bad of ["has.dot", "x".repeat(65), "sp%20ace"]) {
    const r = await radio.call(`/ref/${bad}/ws`, { headers: WS });
    assert.equal(await answer(r), "400 Bad reference\n", bad);
  }
  assert.equal((await radio.call(`/ref/${"Ab-_9".repeat(12)}/ws`, { headers: WS })).status, 404, "letters, digits, - and _ up to 64 are a reference");
});

test("without a Radio's own key: the test token alone 400, a key in no Account 403 Not paired, a removed one 410 Removed, unsigned 400", async () => {
  const { w, kitchen: c, radio } = await kitchen();
  assert.equal((await w.call(`/ref/${c.ref}/ws`, { token: TOKEN, headers: WS })).status, 400);
  assert.equal((await w.call(`/ref/${c.ref}/ws`, { headers: WS })).status, 400);
  assert.equal((await w.call(`/ref/${c.ref}/ws`, { headers: WS, as: "chris@example.com" })).status, 401, "a Person isn't a Radio");
  const stranger = new URL(await (await testRadio()).signUrl("GET", `https://pops-api.chrisbarlow.nz/ref/${c.ref}/ws`));
  assert.equal(await answer(await w.call(stranger.pathname + stranger.search, { headers: WS })), "403 Not paired\n");
  assert.equal((await w.call(`/portal/api/radios/${radio.ref}`, { method: "DELETE", as: "chris@example.com" })).status, 204);
  assert.equal(await answer(await radio.call(`/ref/${c.ref}/ws`, { headers: WS })), "410 Removed\n");
});

test("a bad signature beside the right token is 401, not let in as the token", async () => {
  const { w, kitchen: c, radio } = await kitchen();
  const r = await w.call(`/ref/${c.ref}/ws?token=${TOKEN}&key=${radio.key}&ts=${Date.now()}&nonce=${"A".repeat(22)}&sig=${"A".repeat(86)}`, { headers: WS });
  assert.equal(await answer(r), "401 Bad signature\n");
});

test("not a WebSocket is 426; no Overline version we speak is 400; not GET is 405", async () => {
  const { kitchen: c, radio } = await kitchen();
  assert.equal((await radio.call(`/ref/${c.ref}/ws`)).status, 426);
  const r = await radio.call(`/ref/${c.ref}/ws`, { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "overline.v9" } });
  assert.equal(await answer(r), "400 No supported Overline version\n");
  assert.equal((await radio.call(`/ref/${c.ref}/ws`, { method: "POST", headers: WS })).status, 405);
});
