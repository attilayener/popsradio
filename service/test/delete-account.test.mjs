// Deleting an Account (#345, spec #327 "Deleting an Account"): an Owner starts it with a
// typed confirmation; for 30 days the Account is closed (its Radios see every Channel
// closed, its Persons are told when it goes) and an Owner can cancel; then its Channels,
// Transcripts, Radios, Persons' links and Invites are erased, and the directory keeps only
// its id, its dates and who deleted it. Through the real Worker, directory and registers,
// with real Channel objects (fake-channel.mjs) and a stand-in clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world as pairedWorld, B, FIRST, TOKEN, WS } from "./paired-world.mjs";

const STEWARD = "stew@example.com";
const DAY = 86_400_000;
const START = Date.parse("2026-12-05T21:14:00Z");
const ERASES = START + 30 * DAY;
const MAX = Number.MAX_SAFE_INTEGER;

const json = async (r) => ({ status: r.status, ...(r.status === 204 || !(r.headers.get("content-type") ?? "").includes("json") ? {} : await r.json()) });

/**
 * Bea's B with a garden and a shed, Bo its Admin and Bel with no role, a Radio on the
 * garden with a kept Transcript, and a pending Invite; the first Account with its kitchen
 * and Radio, which must never be touched; a Steward; the clock at START.
 */
async function deleteWorld() {
  const w = await pairedWorld();
  w.env.STEWARDS = STEWARD;
  w.clock.at = START;
  await w.make("kitchen");
  await w.make("garden", B);
  await w.make("shed", B);
  await w.seat("bo@example.com", B, "admin");
  await w.seat("bel@example.com", B, "none");
  const garden = w.register(B).resolve("garden").ref;
  const gardenRadio = await w.pair("Garden R1", [garden], B);
  const gardenObject = w.object("garden", B); // found by name now: a closed Account doesn't resolve it
  const shedObject = w.object("shed", B);
  const kitchen = w.register(FIRST).resolve("kitchen").ref;
  const kitchenRadio = await w.pair("Kitchen R1", [kitchen]);
  // A kept Transcript on B's garden, as its object keeps them.
  await gardenObject.ch.ctx.storage.put("transcript:0000000000001000", { who: 1, name: "Bea", spurt: 1, text: "secret in the garden", at: 1000 });
  const invite = await w.call("/portal/api/invites", { method: "POST", as: "bea@example.com", headers: { "Pops-Account": B }, body: { email: "bex@example.com", role: "none", channels: [garden] } });
  assert.equal(invite.status, 201);
  const inviteLink = (await invite.json()).link;

  /** A Portal call as `as` in Account `account`: its status and JSON. */
  const portal = (path, as = "bea@example.com", rest = {}, account = B) => w.call(`/portal/api${path}`, { as, headers: { "Pops-Account": account }, ...rest }).then(json);
  const start = (confirm, as = "bea@example.com") => portal("/account/deletion", as, { method: "POST", body: { confirm } });
  const cancel = (as = "bea@example.com") => portal("/account/deletion", as, { method: "DELETE" });
  const steward = (path, rest = {}) => w.call(`/portal/api/beta${path}`, { as: STEWARD, ...rest }).then(json);
  const joinGarden = async () => {
    const r = await gardenRadio.call(`/ref/${garden}/ws`, { headers: WS });
    return { status: r.status, text: r.status === 101 ? "" : (await r.text()).trim(), socket: gardenObject.sockets.at(-1) };
  };
  const dir = () => w.env.DIRECTORY.get();
  const dirRows = (table) => w.directorySql().exec(`SELECT * FROM ${table} ORDER BY rowid`).toArray();
  return { w, portal, start, cancel, steward, joinGarden, garden, gardenRadio, gardenObject, shedObject, kitchen, kitchenRadio, inviteLink, dir, dirRows };
}

test("an Owner starts deleting the Account by typing its id (it has no name): it closes for 30 days, with one entry", async () => {
  const { w, start, portal, joinGarden } = await deleteWorld();
  const { socket: on } = await joinGarden();
  const r = await start(B);
  assert.equal(r.status, 200);
  assert.deepEqual(r, { status: 200, started: new Date(START).toISOString(), erases: new Date(ERASES).toISOString() });
  // Its Radios see every Channel closed, as a suspended Account's do (the protocol has no answer of its own).
  assert.deepEqual(on.closedWith, [1000, "archived"]);
  const again = await joinGarden();
  assert.equal(`${again.status} ${again.text}`, "404 The Channel is archived");
  // One `deletion started` entry, by the Owner.
  const [entry] = w.register(B).changes(1);
  assert.deepEqual({ ...entry, at: undefined }, { at: undefined, admin: "bea@example.com", action: "deletion started", ref: null, name: null });
  // Everyone in it is told when it goes, and that an Owner can cancel; every other route is refused.
  for (const as of ["bea@example.com", "bo@example.com", "bel@example.com"]) {
    const listed = (await portal("/accounts", as)).list.find((a) => a.account === B);
    assert.deepEqual(listed.deleting, { started: new Date(START).toISOString(), erases: new Date(ERASES).toISOString() }, as);
    const refused = await portal(as === "bel@example.com" ? "/me" : "/channels", as);
    assert.equal(refused.status, 403, as);
    assert.match(refused.error, /being deleted/);
    assert.match(refused.error, /4 January 2027 at 21:14 UTC/);
    assert.match(refused.error, /An Owner can cancel/);
    assert.deepEqual(refused.deleting, listed.deleting);
  }
  // The last-Owner rule still holds: Bea can't leave (nothing in a closed Account changes).
  assert.equal((await portal(`/people/${encodeURIComponent("bea@example.com")}`, "bea@example.com", { method: "DELETE" })).status, 403);
  // The first Account is untouched.
  assert.equal((await portal("/channels", "chris@example.com", {}, FIRST)).status, 200);
  assert.equal((await portal("/accounts", "chris@example.com", {}, FIRST)).list[0].deleting, undefined);
});

test("a named Account is confirmed by its name; a wrong confirmation, an Admin and a Person with no role are refused, writing nothing", async () => {
  const { w, start, dirRows } = await deleteWorld();
  w.stores.get(B).exec("INSERT INTO settings (key, value) VALUES ('name', 'The Bees')");
  const before = { changes: w.register(B).changes(500), accounts: dirRows("accounts"), record: dirRows("steward_record") };
  for (const confirm of [B, "the bees", "", undefined, 42]) {
    const r = await start(confirm);
    assert.equal(r.status, 400, String(confirm));
    assert.match(r.error, /The Bees/, "it says what to type");
  }
  for (const as of ["bo@example.com", "bel@example.com"]) {
    const r = await start("The Bees", as);
    assert.equal(r.status, 403, as);
  }
  // Someone in no Account here, a Steward included, finds no such Account.
  assert.equal((await start("The Bees", "chris@example.com")).status, 404);
  assert.equal((await start("The Bees", STEWARD)).status, 404);
  assert.deepEqual({ changes: w.register(B).changes(500), accounts: dirRows("accounts"), record: dirRows("steward_record") }, before);
  assert.equal(w.register(B).closed(), false);
  // Spaces round it are forgiven.
  assert.equal((await start("  The Bees ")).status, 200);
  // Starting it again is 409, and writes nothing.
  const n = w.register(B).changes(500).length;
  assert.equal((await start("The Bees")).status, 409);
  assert.equal(w.register(B).changes(500).length, n);
});

test("an Owner cancels within the 30 days: it opens again, with one entry; cancelling an open one is 409; an Admin can't", async () => {
  const { w, start, cancel, portal, joinGarden } = await deleteWorld();
  assert.equal((await cancel()).status, 409, "it isn't being deleted");
  await start(B);
  w.clock.at = ERASES - 60_000;
  assert.equal((await cancel("bo@example.com")).status, 403);
  const n = w.register(B).changes(500).length;
  const r = await cancel();
  assert.equal(r.status, 200);
  assert.equal(w.register(B).changes(500).length, n + 1);
  const [entry] = w.register(B).changes(1);
  assert.deepEqual({ ...entry, at: undefined }, { at: undefined, admin: "bea@example.com", action: "deletion cancelled", ref: null, name: null });
  assert.equal((await joinGarden()).status, 101);
  assert.equal((await portal("/channels")).status, 200);
  assert.equal((await portal("/accounts")).list.find((a) => a.account === B).deleting, undefined);
  // And when the 30 days would have ended, nothing is erased.
  w.clock.at = ERASES + DAY;
  await w.env.DIRECTORY.get().alarm();
  assert.equal((await portal("/channels")).list.length, 2);
});

test("a Steward's suspension and an Owner's deletion are apart: undoing one leaves the other closed", async () => {
  const { start, cancel, steward, joinGarden, shedObject } = await deleteWorld();
  const at = `/accounts/${encodeURIComponent(B)}`;
  // Suspended, then deleting: the Steward restoring it leaves it closed for the deletion.
  assert.equal((await steward(`${at}/suspend`, { method: "POST" })).status, 200);
  assert.equal((await start(B)).status, 200, "an Owner can still delete a suspended Account");
  assert.equal((await steward(`${at}/restore`, { method: "POST" })).status, 200);
  assert.equal((await joinGarden()).status, 404, "still closed: it's being deleted");
  const late = await shedObject.connect("Late", WS);
  assert.equal(late.status, 400, "and its Channels' objects still refuse joins");
  // Deleting, then suspended: cancelling the deletion leaves it suspended.
  assert.equal((await steward(`${at}/suspend`, { method: "POST" })).status, 200);
  assert.equal((await cancel()).status, 200, "an Owner can cancel while suspended");
  assert.equal((await joinGarden()).status, 404, "still closed: it's suspended");
  assert.equal((await shedObject.connect("Late", WS)).status, 400);
  // Restored, it opens.
  assert.equal((await steward(`${at}/restore`, { method: "POST" })).status, 200);
  assert.equal((await joinGarden()).status, 101);
});

test("while it's being deleted, its Invites can't be used; cancelled, they can", async () => {
  const { w, start, cancel, inviteLink } = await deleteWorld();
  const token = new URL(inviteLink).searchParams.get("invite");
  await start(B);
  const r = await w.call("/portal/api/invites/accept", { method: "POST", as: "bex@example.com", body: { token } }).then(json);
  assert.equal(r.status, 403, "refused as the Account's routes are");
  assert.match(r.error, /being deleted/);
  assert.ok(r.deleting);
  assert.equal(w.register(B).roleOf("bex@example.com"), null);
  await cancel();
  assert.equal((await w.call("/portal/api/invites/accept", { method: "POST", as: "bex@example.com", body: { token } })).status, 200);
});

/** Everything of B's that must be gone once it is erased, and the first Account's, which must not. */
async function erasedChecks({ w, portal, gardenRadio, gardenObject, shedObject, kitchenRadio, kitchen, dirRows }) {
  // The register holds nothing: no Channels, Radios, Persons or record of changes.
  const reg = w.register(B);
  assert.deepEqual([reg.list(), reg.listRadios(), reg.people(), reg.changes(500)], [[], [], [], []]);
  // Every Channel's object: its Transcripts gone, and closed for good.
  for (const o of [gardenObject, shedObject]) assert.deepEqual(await o.ch.transcripts(), []);
  assert.equal((await gardenObject.connect("Late", WS)).status, 400);
  // The directory: no Persons' links, Radio keys or Invites of B's.
  assert.deepEqual(dirRows("persons").filter((p) => p.account === B), []);
  assert.deepEqual(dirRows("radio_keys").filter((k) => k.account === B), []);
  assert.deepEqual(dirRows("invites").filter((i) => i.account === B), []);
  // Only its id, dates, and who deleted it.
  const row = dirRows("accounts").find((a) => a.id === B);
  assert.deepEqual({ ...row }, { id: B, created: 0, deletion_started: START, deleted_by: "bea@example.com", erased: row.erased });
  assert.ok(row.erased >= ERASES);
  // One `erased` entry in the Steward record, by `service`.
  const [entry] = await w.env.DIRECTORY.get().stewardRecord(1);
  assert.deepEqual({ ...entry, at: undefined }, { at: undefined, by: "service", action: "erased", account: B });
  // Its Radios are as keys in no Account: 403 Not paired, and they may register again.
  const list = await gardenRadio.call("/radio/channels");
  assert.equal(`${list.status} ${await list.text()}`, '403 {"error":"Not paired"}');
  // Its Persons have no such Account.
  for (const as of ["bea@example.com", "bo@example.com", "bel@example.com"]) {
    assert.deepEqual((await portal("/accounts", as)).list, [], as);
    assert.equal((await portal("/channels", as)).status, 404, as);
  }
  // The first Account is as it was.
  assert.equal((await portal("/channels", "chris@example.com", {}, FIRST)).list.some((c) => c.ref === kitchen), true);
  assert.equal((await kitchenRadio.call("/radio/channels")).status, 200);
}

test("after 30 days the alarm erases it: Channels, Transcripts, Radios, Persons' links and Invites; the directory keeps only id, dates and who", async () => {
  const ctx = await deleteWorld();
  const { w, start, dir } = ctx;
  await start(B);
  assert.equal(w.alarms.directory, ERASES, "the directory's alarm is set for the end of the 30 days");
  w.clock.at = ERASES - 1;
  await dir().alarm();
  assert.equal(w.register(B).list().length, 2, "not a moment early");
  w.clock.at = ERASES;
  await dir().alarm();
  await erasedChecks(ctx);
  // Erasing once only: another alarm writes nothing more.
  const n = (await dir().stewardRecord(500)).length;
  await dir().alarm();
  assert.equal((await dir().stewardRecord(500)).length, n);
});

test("if the alarm hasn't run, the next look at the directory erases it all the same", async () => {
  const ctx = await deleteWorld();
  const { w, start } = ctx;
  await start(B);
  w.clock.at = ERASES + 5 * DAY;
  // No alarm: a Radio's request, the first thing to ask, already finds no such key.
  const r = await ctx.gardenRadio.call(`/transcripts?ref=${ctx.garden}&before=${MAX}`);
  assert.equal(r.status, 403);
  await erasedChecks(ctx);
});

test("an erasure that stopped after the register was erased is finished by the next try", async () => {
  const ctx = await deleteWorld();
  const { w, start, dir, gardenObject, shedObject } = ctx;
  await start(B);
  // As if the directory went away after the register erased itself, before its own part.
  for (const o of [gardenObject, shedObject]) await o.ch.erase();
  assert.equal(w.register(B).erase(ERASES), true);
  w.clock.at = ERASES;
  await dir().alarm();
  await erasedChecks(ctx);
});

test("a Channel's object that fails stops neither lookups nor a later erasure", async () => {
  const ctx = await deleteWorld();
  const { w, start, dir, gardenObject, portal } = ctx;
  await start(B);
  w.clock.at = ERASES;
  const erase = gardenObject.ch.erase.bind(gardenObject.ch);
  gardenObject.ch.erase = async () => {
    throw new Error("not answering");
  };
  // A lookup goes on: the first Account's Owner is answered, and B is still there, closed.
  assert.equal((await portal("/channels", "chris@example.com", {}, FIRST)).status, 200);
  assert.equal(w.register(B).list().length, 2);
  // The alarm tries again once it answers.
  gardenObject.ch.erase = erase;
  w.clock.at = ERASES + 60_000; // the alarm's next try, a minute on
  await dir().alarm();
  await erasedChecks(ctx);
});

test("the directory takes the register's word: a cancel it missed, or an Owner asking again, is put right", async () => {
  const { w, start, cancel, dir, dirRows } = await deleteWorld();
  await w.seat("ben@example.com", B, "owner");
  await start(B);
  // Another Owner asks again: 409, and the directory still names who started it.
  assert.equal((await start(B, "ben@example.com")).status, 409);
  assert.equal(dirRows("accounts").find((a) => a.id === B).deleted_by, "bea@example.com");
  // The register cancelled, the directory not told: the alarm at the end erases nothing, and forgets it.
  w.register(B).cancelDeletion("bea@example.com", START + DAY);
  w.clock.at = ERASES;
  await dir().alarm();
  assert.equal(w.register(B).list().length, 2);
  assert.deepEqual(
    (({ deletion_started, deleted_by, erased }) => ({ deletion_started, deleted_by, erased }))(dirRows("accounts").find((a) => a.id === B)),
    { deletion_started: null, deleted_by: null, erased: null },
  );
  // And a cancel asked again (409) puts the directory right too.
  await start(B);
  w.register(B).cancelDeletion("bea@example.com", ERASES + 1);
  assert.equal((await cancel()).status, 409);
  assert.equal(dirRows("accounts").find((a) => a.id === B).deletion_started, null);
});

test("erasing keeps the Application alarm: the next one is whichever comes first", async () => {
  const { w, start, cancel } = await deleteWorld();
  await start(B);
  assert.equal(w.alarms.directory, ERASES);
  await cancel();
  // Nothing left to erase: an alarm set earlier fires and finds nothing.
  await w.env.DIRECTORY.get().alarm();
  assert.equal(w.register(B).list().length, 2);
});

test("Stewards see it being deleted and erased: counts and dates only, never who", async () => {
  const { w, start, steward } = await deleteWorld();
  await start(B);
  let r = await steward("/accounts");
  const b = r.list.find((a) => a.account === B);
  assert.deepEqual(b.deleting, { started: new Date(START).toISOString(), erases: new Date(ERASES).toISOString() });
  assert.equal(b.suspended, false, "a Steward's suspension is its own");
  assert.equal(r.list.find((a) => a.account === FIRST).deleting, null);
  assert.deepEqual(r.erased, []);
  w.clock.at = ERASES;
  await w.env.DIRECTORY.get().alarm();
  r = await steward("/accounts");
  assert.equal(r.list.some((a) => a.account === B), false);
  assert.deepEqual(r.erased, [{ account: B, created: new Date(0).toISOString(), deletionStarted: new Date(START).toISOString(), erased: new Date(ERASES).toISOString() }]);
  assert.ok(!JSON.stringify(r).includes("bea@example.com"), "who deleted it stays in the directory");
  // An erased Account is no Account to a Steward's changes.
  for (const [path, method, body] of [["/suspend", "POST"], ["/restore", "POST"], ["/quota", "PUT", { minutes: 5 }]]) {
    assert.equal((await steward(`/accounts/${encodeURIComponent(B)}${path}`, { method, body })).status, 404, path);
  }
});

test("the local Owner (/admin, hack day) starts and cancels deleting the first Account only", async () => {
  const { w } = await deleteWorld();
  const local = (method, confirm) => w.call("/admin/account/deletion", { method, token: TOKEN, ...(confirm !== undefined && { body: { confirm } }) }).then(json);
  assert.equal((await local("POST", B)).status, 400, "B's id is no confirmation for the first Account");
  assert.equal((await local("POST", FIRST)).status, 200);
  assert.equal(w.register(FIRST).changes(1)[0].admin, "local");
  assert.equal(w.register(B).closed(), false);
  assert.equal((await local("DELETE")).status, 200);
  assert.equal(w.register(FIRST).closed(), false);
});
