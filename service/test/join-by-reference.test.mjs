// Joining by reference (#207, RFC 0004 "Joining by reference"): /ref/<ref>/ws, with the
// token while it lasts and the RFC 0003 signature. The Member name is the Radio's own,
// from its record; `name` is ignored. Pairing (#206) is a stand-in here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, SIGNED, TOKEN } from "./paired-world.mjs";

const { joinByReference } = await import("../src/by-reference.ts");

const WS = { Upgrade: "websocket", "Sec-WebSocket-Protocol": "overline.v1" };

function join(w, ref, { token = TOKEN, name = "", headers = WS } = {}) {
  const url = new URL(`https://pops-api.example/ref/${ref}/ws?token=${token}${name && `&name=${name}`}&${SIGNED}`);
  return joinByReference(new Request(url, { headers }), w.env, url, w.pairing);
}

test("a paired Radio joins with the name in its record; a name it sends is ignored", async () => {
  const w = await world();
  const kitchen = await w.make("kitchen");
  w.pair("Kitchen R1", [kitchen.ref]);
  const r = await join(w, kitchen.ref, { name: "Someone%20else" });
  assert.equal(r.status, 101);
  assert.equal(r.headers?.["Sec-WebSocket-Protocol"], "overline.v1");
  const pop = await w.object(kitchen.ref).join("Pop");
  assert.deepEqual(pop.sent[0].members.map((m) => m.name), ["Kitchen R1", "Pop"]);
  assert.equal(w.verified.length, 1, "the signature was checked");
  assert.equal(w.verified[0].body, null, "with no body");
});

test("the Radio's connection hears channels; a join by name to the same Channel lands beside it", async () => {
  const w = await world();
  const family = w.reg.resolve("family");
  w.pair("Kitchen R1", [family.ref]);
  assert.equal((await join(w, family.ref)).status, 101);
  assert.equal(await w.object("family").ch.channels(["radio-11qY"]), 1);
});

test("an unknown reference is 404 No such Channel; an archived one 404 The Channel is archived", async () => {
  const w = await world();
  w.pair("Kitchen R1", []);
  let r = await join(w, "f".repeat(32));
  assert.equal(r.status, 404);
  assert.equal(await r.text(), "No such Channel\n");
  const kitchen = await w.make("kitchen");
  w.reg.setArchived(kitchen.ref, true, "local");
  r = await join(w, kitchen.ref);
  assert.equal(r.status, 404);
  assert.equal(await r.text(), "The Channel is archived\n");
});

test("a reference that breaks the syntax is 400 Bad reference", async () => {
  const w = await world();
  w.pair("Kitchen R1", []);
  for (const bad of ["has.dot", "x".repeat(65), "sp%20ace"]) {
    const r = await join(w, bad);
    assert.equal(r.status, 400, bad);
    assert.equal(await r.text(), "Bad reference\n");
  }
  assert.equal((await join(w, "Ab-_9".repeat(12))).status, 404, "letters, digits, - and _ up to 64 are a reference");
});

test("the token is checked as today, before the signature", async () => {
  const w = await world();
  w.pair("Kitchen R1", []);
  assert.equal((await join(w, w.reg.resolve("family").ref, { token: "wrong" })).status, 401);
  assert.equal(w.verified.length, 0);
});

test("a refused signature: 403 Not paired, 410 Removed, and pairing's 400 or 401 as given", async () => {
  const w = await world();
  const ref = w.reg.resolve("family").ref;
  let r = await join(w, ref);
  assert.equal(r.status, 403);
  assert.equal(await r.text(), "Not paired\n");
  w.refuse({ status: 410, error: "removed" });
  r = await join(w, ref);
  assert.equal(r.status, 410);
  assert.equal(await r.text(), "Removed\n");
  w.refuse({ status: 401, error: "clock" });
  r = await join(w, ref);
  assert.equal(r.status, 401);
  assert.equal(await r.text(), "clock\n");
});

test("not a WebSocket is 426; no Overline version we speak is 400", async () => {
  const w = await world();
  w.pair("Kitchen R1", []);
  const ref = w.reg.resolve("family").ref;
  assert.equal((await join(w, ref, { headers: {} })).status, 426);
  const r = await join(w, ref, { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "overline.v9" } });
  assert.equal(r.status, 400);
  assert.equal(await r.text(), "No supported Overline version\n");
});
