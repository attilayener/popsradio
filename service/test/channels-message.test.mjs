// The Channel's object and joins by reference (#207, RFC 0004): a Member that joined by
// reference carries its Radio, hears {"t":"channels"} when its Radio's list changes, and
// a closed Channel refuses a join by reference with 404 rather than the name URL's 400.
import { test } from "node:test";
import assert from "node:assert/strict";
import { channel } from "./fake-channel.mjs";

const said = (ws) => ws.sent.map((m) => m.t);

test("channels reaches every connection of the Radios named, and no other", async () => {
  const c = await channel(new Map());
  const kitchen = await c.join("Kitchen R1", "&radio=r1");
  const hall = await c.join("Hall R1", "&radio=r2");
  const browser = await c.join("Pop");
  const before = [kitchen, hall, browser].map((ws) => ws.sent.length);

  assert.equal(await c.ch.channels(["r1"]), 1, "it says how many connections it told");
  assert.deepEqual(kitchen.sent.at(-1), { t: "channels" });
  assert.equal(hall.sent.length, before[1], "another Radio hears nothing");
  assert.equal(browser.sent.length, before[2], "a join by name never hears it");
  assert.equal(await c.ch.channels(["nobody"]), 0);
});

test("a join by reference looks like any other on the Channel", async () => {
  const c = await channel(new Map());
  const pop = await c.join("Pop");
  const kitchen = await c.join("Kitchen R1", "&radio=r1");
  assert.deepEqual(kitchen.sent[0].members, [
    { id: 1, name: "Pop" },
    { id: 2, name: "Kitchen R1" },
  ]);
  assert.deepEqual(pop.sent.at(-1), { t: "member", id: 2, name: "Kitchen R1", present: true }, "nothing says which way it came");
  assert.deepEqual(said(kitchen), ["joined", "transcripts"]);
});

test("closed, a join by reference is 404 with the same words; by name it stays 400", async () => {
  const stored = new Map();
  const c = await channel(stored);
  await c.ch.setArchived(true, 1);
  let r = await c.connect("Kitchen R1", {}, "&radio=r1");
  assert.equal(r.status, 404);
  assert.equal(await r.text(), "The Channel is archived\n");
  assert.equal((await c.connect("Pop")).status, 400);
  await c.ch.erase();
  r = await c.connect("Kitchen R1", {}, "&radio=r1");
  assert.equal(r.status, 404);
  assert.equal(await r.text(), "No such Channel\n");
});
