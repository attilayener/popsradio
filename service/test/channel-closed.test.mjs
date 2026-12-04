// Unit tests for an archived or deleted Channel's object (#203): it refuses joins and
// Transcripts itself, so a join the Worker looked up just before the register changed
// can't get in after its Members were closed (review of PR #233).
import { test } from "node:test";
import assert from "node:assert/strict";
import { channel } from "./fake-channel.mjs";

test("archived: Members are closed, a late join and its Transcripts are refused, until reopen", async () => {
  const stored = new Map();
  const c = await channel(stored);
  const pop = await c.join("Pop");
  await c.ch.closeAll("archived");
  assert.equal(pop.readyState, 3, "the Member on it is closed");

  const late = await c.connect("Late"); // looked up before the register archived it
  assert.equal(late.status, 400);
  assert.equal(late.body, "The Channel is archived\n");
  assert.equal(await c.ch.transcript(1, 0, "words"), "absent", "a Turn's words that arrive now aren't kept");
  assert.equal((await c.ch.transcripts()).length, 0);

  const fresh = await channel(stored);
  assert.equal((await fresh.connect("Later")).status, 400, "it stays closed in a fresh instance");

  await fresh.ch.reopen();
  assert.equal((await fresh.connect("Back")).status, 101, "brought back: joins work again");
});

test("deleted: everything kept goes, and it stays closed for good", async () => {
  const stored = new Map();
  const c = await channel(stored);
  await c.join("Pop");
  assert.equal(await c.ch.transcript(1, 0, "kept"), "sent");
  await c.ch.closeAll("archived");
  await c.ch.erase();

  assert.equal((await c.ch.transcripts()).length, 0, "its Transcripts are gone");
  const late = await c.connect("Late");
  assert.equal(late.status, 400);
  assert.equal(late.body, "No such Channel\n");
  assert.equal(await c.ch.transcript(1, 1, "late words"), "absent", "an in-flight /transcribe writes nothing back");
  assert.equal((await c.ch.transcripts()).length, 0);
  await c.ch.reopen();
  assert.equal((await c.connect("Again")).status, 400, "reopen doesn't bring back a deleted Channel");
});
