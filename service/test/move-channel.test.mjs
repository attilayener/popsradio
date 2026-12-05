// Moving a Channel to another region (#415, spec #327 "Regions"): an Owner or Admin
// changes one Channel's region in the Portal. The service makes the Channel's new object
// in that region, copies its kept Transcripts and Private setting across, switches the
// register's row to it, closes its Members so they join again at once, and forgets the old
// object. A move that stops part way can start again, and never loses a Transcript.
//
// Through the Worker's HTTP surface with Access tokens signed here, the real directory and
// registers, and real Channel objects (fake-channel.mjs), made as the service first gets them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { channel } from "./fake-channel.mjs";
import { world as pairedWorld, FIRST, TOKEN, WS } from "./paired-world.mjs";

const { writeHeader } = await import("../src/frame.ts");

const AS = { owner: "chris@example.com", admin: "ada@example.com", none: "pat@example.com" };

/**
 * The first Account (Oceania) with Ada an Admin and Pat a plain Person, `kitchen` made in
 * Oceania. Every Channel object is real, made on its first get(), with the hint it was got
 * with kept in `hints`. `failNext(method)` makes the next call of that method on any
 * Channel object throw, as a move cut short would meet.
 */
async function moveWorld() {
  const w = await pairedWorld();
  await w.seat(AS.admin, FIRST, "admin");
  await w.seat(AS.none, FIRST, "none");
  const reg = w.register(FIRST);
  const hints = new Map();
  const making = new Map();
  const failing = new Set();
  const made = (n) => {
    if (!making.has(n)) making.set(n, w.objects.has(n) ? Promise.resolve(w.objects.get(n)) : channel(new Map(), w.env).then((o) => (w.objects.set(n, o), o)));
    return making.get(n);
  };
  w.env.CHANNEL = {
    idFromName: (n) => n,
    get(n, options) {
      if (!hints.has(n)) hints.set(n, options?.locationHint ?? null);
      return new Proxy(
        {},
        {
          get: (_, method) =>
            method === "then"
              ? undefined
              : async (...args) => {
                  if (failing.delete(method)) throw new Error(`${method} failed`);
                  return (await made(n)).ch[method](...args);
                },
        },
      );
    },
  };
  const made1 = await w.call("/portal/api/channels", { method: "POST", as: AS.owner, body: { name: "kitchen" } });
  assert.equal(made1.status, 201);
  const kitchen = await made1.json();
  const call = async (path, opts) => {
    const r = await w.call(path, opts);
    return { code: r.status, body: (r.headers.get("content-type") ?? "").includes("json") ? await r.json() : await r.text() };
  };
  const move = (region, as = AS.owner, ref = kitchen.ref) => call(`/portal/api/channels/${ref}/region`, { method: "PUT", as, body: { region } });
  /** The object the register has for kitchen now, and its fake-channel. */
  const object = () => reg.resolveRef(kitchen.ref).object;
  const live = () => made(object());
  /** Joins kitchen by name, as a Radio does: its socket on the object it reached. */
  const join = async (name) => {
    const r = await w.call(`/channel/kitchen/ws?name=${name}`, { token: TOKEN, headers: WS });
    assert.equal(r.status, 101, `${name} joins`);
    return (await live()).sockets.at(-1);
  };
  return { w, reg, kitchen, hints, made, failNext: (m) => failing.add(m), call, move, object, live, join };
}

/** Has the Member `ws` speak a Turn: three Transcripts' worth, kept by the object it's on. */
async function keepTranscripts(c, ws, words) {
  const id = ws.attachment.id;
  for (const [i, text] of words.entries()) assert.equal(await c.ch.transcript(id, i + 1, text), "sent");
}

test("after a move the Channel keeps its reference, name, Transcripts and Private, in the new region", async () => {
  const { w, reg, kitchen, hints, move, object, live, join } = await moveWorld();
  const pop = await join("Pop");
  const before = await live();
  await keepTranscripts(before, pop, ["Dinner's at six", "Bring the washing in", "Who has the car?"]);
  await before.ch.webSocketMessage(pop, JSON.stringify({ t: "private", on: true }));
  const old = object();
  const kept = await before.ch.transcripts();
  assert.equal(kept.length, 3);

  const r = await move("weur");
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ...kitchen, region: "weur" });

  // The register: same reference and name, a new object, in Western Europe.
  const listed = reg.list().find((c) => c.ref === kitchen.ref);
  assert.deepEqual(listed, { ...kitchen, region: "weur" });
  assert.notEqual(object(), old, "a new object");
  assert.equal(hints.get(object()), "weur", "made in the region it moved to");

  // Everything kept came across.
  const after = await live();
  assert.deepEqual(await after.ch.transcripts(), kept);
  assert.equal(await after.ch.isPrivate(), true);

  // The old object is forgotten: nothing of the Channel is left in it.
  const gone = w.objects.get(old);
  assert.deepEqual(await gone.ch.transcripts(), []);
  assert.equal(await gone.ch.isPrivate(), false);

  // One `region changed` entry for the Channel, naming the region before and after.
  const { at, ...e } = reg.changes(1)[0];
  assert.deepEqual(e, { admin: AS.owner, action: "region changed", ref: kitchen.ref, name: "kitchen", from: "oc", region: "weur" });
  assert.equal(reg.region(), "oc", "the Account's region stays");
});

test("a Radio on the Channel is closed so it joins again at once, then rejoins at the new object and is heard", async () => {
  const { move, live, join } = await moveWorld();
  const pop = await join("Pop");
  const nan = await join("Nan");
  assert.equal((await move("enam", AS.admin)).code, 200, "an Admin can move it too");
  // Closed as a drop, not as archived or deleted: a Radio waits its usual second and joins again (docs/protocol.md "Reconnecting").
  for (const ws of [pop, nan]) {
    assert.equal(ws.readyState, 3);
    assert.equal(ws.closedWith[0], 1012);
    assert.ok(!["archived", "deleted", "removed"].includes(ws.closedWith[1]));
  }
  const pop2 = await join("Pop");
  const nan2 = await join("Nan");
  const c = await live();
  assert.equal(c.sockets.length, 2, "both joined the new object");
  await c.ch.webSocketMessage(pop2, JSON.stringify({ t: "floor" }));
  assert.deepEqual(pop2.sent.at(-1), { t: "granted" });
  const frame = new Uint8Array(8 + 640);
  frame.set(writeHeader({ codec: 0, sender: pop2.attachment.id, spurt: 1, seq: 0 }));
  await c.ch.webSocketMessage(pop2, frame.buffer);
  assert.equal(nan2.sent.at(-1), frame.buffer, "Nan hears Pop's Frame");
});

for (const step of ["keptForMove", "takeOver", "moveOut", "erase"]) {
  test(`a move cut short at ${step} can start again, and nothing is lost`, async () => {
    const { w, reg, kitchen, move, object, live, join, failNext, call } = await moveWorld();
    const pop = await join("Pop");
    await keepTranscripts(await live(), pop, ["One", "Two"]);
    const kept = await (await live()).ch.transcripts();
    const old = object();

    failNext(step);
    const cut = await move("weur");
    assert.equal(cut.code, 503, JSON.stringify(cut.body));
    assert.match(cut.body.error, /again/);

    // Meanwhile the Channel is on the air, with every Transcript, wherever the register points.
    const nan = await join("Nan");
    assert.ok(nan, "a Radio can join");
    assert.deepEqual(await (await live()).ch.transcripts(), kept);
    // It can't be archived, or moved elsewhere, until the move is finished.
    assert.equal((await call(`/portal/api/channels/${kitchen.ref}`, { method: "PATCH", as: AS.owner, body: { archived: true } })).code, 409);
    const elsewhere = await move("apac");
    assert.equal(elsewhere.code, 409);
    assert.match(elsewhere.body.error, /Western Europe|weur/);

    const again = await move("weur");
    assert.equal(again.code, 200, JSON.stringify(again.body));
    assert.equal(again.body.region, "weur");
    assert.notEqual(object(), old);
    assert.deepEqual(await (await live()).ch.transcripts(), kept, "every Transcript, once");
    assert.deepEqual(await w.objects.get(old).ch.transcripts(), [], "the old object is forgotten");
    assert.equal(reg.changes(500).filter((e) => e.action === "region changed").length, 1, "one entry");
    assert.equal(reg.channelObjects().filter((o) => o === old).length, 0);
    // And now it can be archived again.
    assert.equal((await call(`/portal/api/channels/${kitchen.ref}`, { method: "PATCH", as: AS.owner, body: { archived: true } })).code, 200);
  });
}

test("two moves sent at once both end well: the Channel stays Private with every Transcript", async () => {
  const { move, live, join, object } = await moveWorld();
  const pop = await join("Pop");
  await keepTranscripts(await live(), pop, ["One", "Two"]);
  await (await live()).ch.webSocketMessage(pop, JSON.stringify({ t: "private", on: true }));
  const kept = await (await live()).ch.transcripts();
  const old = object();
  const answers = await Promise.all([move("weur"), move("weur")]);
  assert.ok(answers.some((r) => r.code === 200), JSON.stringify(answers));
  assert.notEqual(object(), old);
  // Sent once more, it is in that region already, and changes nothing.
  assert.equal((await move("weur")).code, 409);
  assert.equal(await (await live()).ch.isPrivate(), true, "an erased object's copy never wrote over Private");
  assert.deepEqual(await (await live()).ch.transcripts(), kept);
});

test("an erased object hands over nothing, so a move sent again after its erase can't write over the new one", async () => {
  const { live } = await moveWorld();
  const c = await live();
  await c.ch.erase();
  assert.equal(await c.ch.keptForMove(), null);
  assert.equal(await c.ch.moveOut(), null);
});

test("a Radio that reached the old object after its Members were closed is closed as a drop too, not as deleted", async () => {
  const { live, join } = await moveWorld();
  const c = await live();
  await c.ch.moveOut();
  const late = await join("Late");
  await c.ch.erase(true);
  assert.equal(late.closedWith[0], 1012);
});

test("Transcripts kept at the old object after the copy, before its Members were closed, follow it", async () => {
  const { kitchen, move, live, join, reg, failNext } = await moveWorld();
  const pop = await join("Pop");
  await keepTranscripts(await live(), pop, ["Before"]);
  const old = await live();
  // Cut short after the switch: the old object still has Pop, who speaks once more.
  failNext("moveOut");
  assert.equal((await move("weur")).code, 503);
  assert.equal(reg.list().find((c) => c.ref === kitchen.ref).region, "weur", "switched already");
  await keepTranscripts(old, pop, ["After"]);
  assert.equal((await move("weur")).code, 200);
  const texts = (await (await live()).ch.transcripts()).map((t) => t.text);
  assert.deepEqual(texts.sort(), ["After", "Before"]);
});

test("a move to the region it's in, of an archived Channel, or to a bad region is refused, and nothing changes", async () => {
  const { w, reg, kitchen, move, call } = await moveWorld();
  const state = () => ({ list: reg.list(), changes: reg.changes(500), objects: [...w.objects.keys()] });
  let before = state();
  assert.equal((await move("oc")).code, 409);
  for (const region of ["mars", "OC", "", null, 3]) assert.equal((await move(region)).code, 400, JSON.stringify(region));
  assert.equal((await call(`/portal/api/channels/${kitchen.ref}/region`, { method: "PUT", as: AS.owner, body: {} })).code, 400);
  assert.equal((await move("weur", AS.owner, "0123456789abcdef0123456789abcdef")).code, 404);
  assert.equal((await move("weur", AS.none)).code, 403, "a plain Person can't");
  assert.deepEqual(state(), before);
  await call(`/portal/api/channels/${kitchen.ref}`, { method: "PATCH", as: AS.owner, body: { archived: true } });
  before = state();
  const archived = await move("weur");
  assert.equal(archived.code, 409);
  assert.match(archived.body.error, /Bring/);
  assert.deepEqual(state(), before);
});

test("while a move is unfinished, the Account's objects include its new one, so suspending or erasing the Account reaches it", async () => {
  const { reg, move, object, failNext } = await moveWorld();
  const old = object();
  failNext("takeOver");
  assert.equal((await move("weur")).code, 503);
  const objects = reg.channelObjects();
  assert.ok(objects.includes(old));
  assert.equal(objects.length, new Set(objects).size, "each once");
  assert.ok(objects.some((o) => o !== old && !["family", "test", "puck-test"].includes(o)), "the new object too");
});
