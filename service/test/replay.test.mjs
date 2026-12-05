// Hearing a Turn from its start (#314, RFC 0005; protocol, "Hearing a Turn from Its
// Start"): the Channel keeps one Turn's Frames in memory, at most 3,000, until 10 s
// after its `end`. A Radio that joins by reference with `replay=1` gets `joined`,
// `transcripts`, any `paused`, then `replay`, then the kept Frames, then the live ones,
// with nothing doubled or skipped at the join. One that doesn't ask sees no change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { channel } from "./fake-channel.mjs";
import { frame, readHeader } from "./radio.mjs";
import { world, clock, TOKEN, WS } from "./paired-world.mjs";

// After fake-channel.mjs, which lets Node load the Channel.
const { KEPT_FRAMES, KEEP_AFTER_END_MS } = await import("../src/channel.ts");

const REPLAY = "&replay=1";
/** A Frame as the Channel gets it: the bytes in an ArrayBuffer of their own. */
const f = (sender, spurt, seq) => frame(sender, spurt, seq, 40).slice().buffer;
const seqOf = (b) => readHeader(b).seq;
/** What a socket heard, in order: control messages by `t`, Frames as `#<seq>`. */
const heard = (ws) => ws.sent.map((m) => (m instanceof ArrayBuffer ? `#${seqOf(m)}` : m.t));
const framesOf = (ws) => ws.sent.filter((m) => m instanceof ArrayBuffer).map(seqOf);
const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);

/** A Channel with Pop talking: granted, and `n` Frames sent of spurt 7. */
async function talking(n) {
  const c = await channel(new Map());
  const pop = await c.join("Pop");
  await c.ch.webSocketMessage(pop, '{"t":"floor"}');
  const send = async (from, to) => {
    for (const seq of range(from, to)) await c.ch.webSocketMessage(pop, f(1, 7, seq));
  };
  await send(0, n);
  return { ...c, pop, send };
}

test("a Radio joining 1 s into a 3 s Turn, asking, gets every Frame from seq 0, then the live ones, with no gap or repeat", async () => {
  const { join, ch, pop, send } = await talking(50);
  const late = await join("Late", `&radio=r${REPLAY}`);
  assert.equal(late.sent[0].talking, 1, "joined names the Talker");
  assert.deepEqual(late.sent[2], { t: "replay", who: 1, name: "Pop", spurt: 7, frames: 50 });
  assert.deepEqual(heard(late).slice(0, 3), ["joined", "transcripts", "replay"]);
  await send(50, 150);
  await ch.webSocketMessage(pop, '{"t":"end"}');
  assert.deepEqual(framesOf(late), range(0, 150), "every Frame once, in order");
  assert.equal(heard(late).at(-1), "end", "then the Turn's end, as for any Member");
  assert.deepEqual(late.sent.slice(3, 53).map((b) => new Uint8Array(b)), range(0, 50).map((s) => new Uint8Array(f(1, 7, s))), "the kept Frames exactly as forwarded");
});

test("a Radio that doesn't ask gets no replay and only the live Frames", async () => {
  const { join, send } = await talking(50);
  const plain = await join("Plain", "&radio=r");
  const byName = await join("By name");
  await send(50, 150);
  for (const ws of [plain, byName]) {
    assert.ok(!heard(ws).includes("replay"));
    assert.deepEqual(framesOf(ws), range(50, 150));
  }
});

test("with nothing kept, replay says frames: 0 and nothing else", async () => {
  const c = await channel(new Map());
  const late = await c.join("Late", REPLAY);
  assert.deepEqual(late.sent[2], { t: "replay", frames: 0 });
  assert.equal(late.sent.length, 3);
});

test("while the Account's Transcripts are paused, replay comes after paused", async () => {
  const { join } = await talking(3);
  const late = await join("Late", `&paused=1700000000000${REPLAY}`);
  assert.deepEqual(heard(late), ["joined", "transcripts", "paused", "replay", "#0", "#1", "#2"]);
});

test("an ended Turn is kept for 10 s after end, replayed with ended and no end after it; then dropped", async () => {
  const t = clock();
  try {
    const { join, ch, pop } = await talking(20);
    await ch.webSocketMessage(pop, '{"t":"end"}');
    t.tick(KEEP_AFTER_END_MS - 100);
    const soon = await join("Soon", REPLAY);
    assert.deepEqual(soon.sent[2], { t: "replay", who: 1, name: "Pop", spurt: 7, frames: 20, ended: "end" });
    assert.deepEqual(framesOf(soon), range(0, 20));
    assert.equal(soon.sent[0].talking, null);
    t.tick(100);
    const late = await join("Late", REPLAY);
    assert.deepEqual(late.sent.slice(2), [{ t: "replay", frames: 0 }], "10 s after end: nothing kept");
  } finally {
    t.restore();
  }
});

test("a Turn whose Talker left is replayed with ended: left and the Talker's name", async () => {
  const { join, ch, pop } = await talking(5);
  await ch.webSocketClose(pop, 1000, "bye");
  const late = await join("Late", REPLAY);
  assert.deepEqual(late.sent[2], { t: "replay", who: 1, name: "Pop", spurt: 7, frames: 5, ended: "left" });
});

test("a new granted drops the last Turn's Frames at once: only one Turn is kept", async () => {
  const { join, ch, pop } = await talking(10);
  await ch.webSocketMessage(pop, '{"t":"end"}');
  const chris = await join("Chris");
  await ch.webSocketMessage(chris, '{"t":"floor"}');
  const late = await join("Late", REPLAY);
  assert.deepEqual(late.sent[2], { t: "replay", frames: 0 }, "granted, no Frame yet");
  for (const seq of range(0, 4)) await ch.webSocketMessage(chris, f(2, 3, seq));
  const later = await join("Later", REPLAY);
  assert.deepEqual(later.sent[2], { t: "replay", who: 2, name: "Chris", spurt: 3, frames: 4 });
});

test("at most 3,000 Frames are kept, and none past that; the live ones still go out", async () => {
  const { join, send } = await talking(KEPT_FRAMES + 100);
  const late = await join("Late", REPLAY);
  assert.equal(KEPT_FRAMES, 3_000);
  assert.equal(late.sent[2].frames, KEPT_FRAMES);
  assert.deepEqual(framesOf(late), range(0, KEPT_FRAMES));
  await send(KEPT_FRAMES + 100, KEPT_FRAMES + 105);
  assert.deepEqual(framesOf(late).slice(KEPT_FRAMES), range(KEPT_FRAMES + 100, KEPT_FRAMES + 105));
});

test("the Floor doesn't change: the late Member is a listener and is denied while the Turn goes on", async () => {
  const { join, ch } = await talking(5);
  const late = await join("Late", REPLAY);
  await ch.webSocketMessage(late, '{"t":"floor"}');
  assert.deepEqual(late.sent.at(-1), { t: "denied", who: 1 });
});

test("a Private Channel keeps the Turn too", async () => {
  const c = await channel(new Map());
  const pop = await c.join("Pop");
  await c.ch.webSocketMessage(pop, '{"t":"private","on":true}');
  await c.ch.webSocketMessage(pop, '{"t":"floor"}');
  await c.ch.webSocketMessage(pop, f(1, 1, 0));
  const late = await c.join("Late", REPLAY);
  assert.equal(late.sent.find((m) => m.t === "replay")?.frames, 1);
});

test("by reference, replay=1 reaches the Channel; another value is 400; the join by name ignores it", async () => {
  const w = await world();
  const c = await w.make("kitchen");
  const radio = await w.pair("Kitchen R1", [c.ref]);
  const kitchen = w.object("kitchen");
  assert.equal((await radio.call(`/ref/${c.ref}/ws?replay=1`, { headers: WS })).status, 101);
  assert.deepEqual(kitchen.sockets.at(-1).sent.find((m) => m.t === "replay"), { t: "replay", frames: 0 });
  for (const bad of ["replay=0", "replay=2", "replay=true", "replay=", "replay=1&replay=1"]) {
    const r = await radio.call(`/ref/${c.ref}/ws?${bad}`, { headers: WS });
    assert.equal(r.status, 400, bad);
  }
  assert.equal((await radio.call(`/ref/${c.ref}/ws`, { headers: WS })).status, 101);
  assert.ok(!kitchen.sockets.at(-1).sent.some((m) => m.t === "replay"), "not asked, not sent");
  assert.equal((await w.call("/channel/kitchen/ws?name=Pop&replay=1", { token: TOKEN, headers: WS })).status, 101);
  assert.ok(!kitchen.sockets.at(-1).sent.some((m) => m.t === "replay"), "by name, ignored");
  assert.equal((await w.call("/channel/kitchen/ws?name=Pop&replay=2", { token: TOKEN, headers: WS })).status, 101, "by name, any value is ignored");
});
