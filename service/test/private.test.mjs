// Unit tests for the Channel's Transcribe / Private mode (#123): the mode is kept
// in the Channel's storage, so a fresh Channel instance (after the old one is
// evicted with everyone off) still has it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { channel } from "./fake-channel.mjs";

test("the mode survives a fresh Channel instance", async () => {
  const stored = new Map();
  const first = await channel(stored);
  const pop = await first.join("Pop");
  const chris = await first.join("Chris");
  assert.equal(pop.sent[0].private, false, "a new Channel starts as Transcribe");
  assert.equal(await first.ch.transcript(1, 0, "before"), "sent");

  await first.ch.webSocketMessage(chris, '{"t":"private","on":true}');
  const told = { t: "private", on: true, who: 2, name: "Chris" };
  assert.deepEqual(pop.sent.at(-1), told);
  assert.deepEqual(chris.sent.at(-1), told);

  const fresh = await channel(stored);
  assert.equal(await fresh.ch.isPrivate(), true, "/transcribe's check, with nobody on");
  const later = await fresh.join("Later");
  assert.equal(later.sent[0].t, "joined");
  assert.equal(later.sent[0].private, true);
  assert.equal(await fresh.ch.transcript(1, 1, "hush"), "private");
  assert.ok(!later.sent.some((m) => m.t === "transcript"));

  await fresh.ch.webSocketMessage(later, '{"t":"private","on":false}');
  assert.deepEqual(later.sent.at(-1), { t: "private", on: false, who: 1, name: "Later" });
  assert.equal(await (await channel(stored)).ch.isPrivate(), false);
});
