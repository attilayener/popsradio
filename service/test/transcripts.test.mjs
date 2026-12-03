// Unit tests for the Channel keeping its Transcripts (#119): one record per Turn
// in the Channel's storage, so a fresh Channel instance still lists them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { channel } from "./fake-channel.mjs";

const listSent = (ws) => ws.sent.find((m) => m.t === "transcripts")?.list;

test("Transcripts survive a fresh Channel instance", async () => {
  const stored = new Map();
  const first = await channel(stored);
  const pop = await first.join("Pop");
  assert.deepEqual(pop.sent.map((m) => m.t), ["joined", "transcripts"]);
  assert.deepEqual(listSent(pop), [], "an empty Channel lists none");

  for (let spurt = 0; spurt < 25; spurt++) assert.equal(await first.ch.transcript(1, spurt, `turn ${spurt}`), "sent");
  const live = pop.sent.filter((m) => m.t === "transcript");
  assert.equal(live.length, 25);
  assert.equal(live[0].name, "Pop");
  assert.ok(Number.isInteger(live[0].at));

  const fresh = await channel(stored);
  const later = await fresh.join("Later");
  assert.deepEqual(later.sent.map((m) => m.t), ["joined", "transcripts"]);
  const list = listSent(later);
  assert.deepEqual(list.map((e) => e.spurt), Array.from({ length: 20 }, (_, i) => i + 5), "the last 20, oldest first");
  assert.deepEqual(list[0], { who: 1, name: "Pop", spurt: 5, text: "turn 5", at: live[5].at }, "shaped like transcript without its t");

  const older = await fresh.ch.transcripts(list[0].at);
  assert.deepEqual(older.map((e) => e.spurt), [0, 1, 2, 3, 4]);
  assert.deepEqual(await fresh.ch.transcripts(older[0].at), []);
});

test("a new Turn adds one record and rewrites none", async () => {
  const stored = new Map();
  const { ch, join } = await channel(stored);
  await join("Pop");
  await ch.transcript(1, 0, "one");
  const before = new Map(stored);
  await ch.transcript(1, 1, "two");
  assert.equal(stored.size, before.size + 1);
  for (const [k, v] of before) assert.equal(stored.get(k), v, `${k} is the same record`);
});

test("two Transcripts in the same millisecond are both kept, in order", async (t) => {
  t.mock.method(Date, "now", () => 1_800_000_000_000);
  const { ch, join } = await channel(new Map());
  await join("Pop");
  await ch.transcript(1, 0, "one");
  await ch.transcript(1, 1, "two");
  const list = await ch.transcripts(Number.MAX_SAFE_INTEGER);
  assert.deepEqual(list.map((e) => [e.text, e.at]), [["one", 1_800_000_000_000], ["two", 1_800_000_000_001]]);
});

test("at is when the Turn ended, not when its words arrived", async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const { ch, join } = await channel(new Map());
  const pop = await join("Pop");
  await ch.webSocketMessage(pop, '{"t":"floor"}');
  await ch.webSocketMessage(pop, new Uint8Array([1, 0, 0, 1, 0, 7, 0, 0, 0, 0]).buffer); // a Frame of spurt 7
  now += 4000;
  await ch.webSocketMessage(pop, '{"t":"end"}');
  const ended = now;
  now += 3000; // Whisper at work
  await ch.webSocketMessage(pop, '{"t":"ping","n":1}'); // the Talker is heard from again meanwhile
  await ch.transcript(1, 7, "seven");
  assert.equal(pop.sent.at(-1).at, ended);
  await ch.transcript(1, 8, "no such Turn");
  assert.equal(pop.sent.at(-1).at, now, "words for a Turn the Channel didn't see are timed as they arrive");
});

test("nothing is kept while the Channel is Private", async () => {
  const stored = new Map();
  const { ch, join } = await channel(stored);
  const pop = await join("Pop");
  await ch.transcript(1, 0, "before");
  await ch.webSocketMessage(pop, '{"t":"private","on":true}');
  assert.equal(await ch.transcript(1, 1, "hush"), "private");
  assert.equal(await ch.transcript(9, 2, "nobody"), "private");
  await ch.webSocketMessage(pop, '{"t":"private","on":false}');
  assert.equal(await ch.transcript(9, 3, "not a Member"), "absent");
  const later = await (await channel(stored)).join("Later");
  assert.deepEqual(listSent(later).map((e) => e.text), ["before"], "Transcripts from before stay listed");
});
