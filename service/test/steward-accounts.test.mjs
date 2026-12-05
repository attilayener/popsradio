// The Steward's Accounts view (#343, spec #327 "Steward area", ADR 0002): each Account's
// usage counts only, its quota, and suspending and restoring it. Through the real Worker,
// directory and registers, with real Channel objects (fake-channel.mjs) and a stand-in clock.
// While an Account is suspended its Radios see every Channel closed (the protocol's
// `archived` answers), and its Persons are refused in the Portal; restoring undoes it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world as pairedWorld, B, FIRST, TOKEN, WS } from "./paired-world.mjs";

const STEWARD = "stew@example.com";
const AUDIO = { "Content-Type": "audio/wav" };
const MAX = Number.MAX_SAFE_INTEGER;
const EVENING = Date.parse("2026-12-05T21:14:00Z");
const DAY = 86_400_000;
const MIDNIGHT = Date.parse("2026-12-06T00:00:00Z");

/** `seconds` of silence as a WAV: 16 kHz mono 16-bit, as a Turn is sent. */
function wav(seconds) {
  const b = Buffer.alloc(44 + seconds * 32000);
  b.write("RIFF", 0);
  b.write("WAVE", 8);
  return b;
}

const json = async (r) => ({ status: r.status, ...(r.status === 204 || !(r.headers.get("content-type") ?? "").includes("json") ? {} : await r.json()) });

/**
 * The first Account with a kitchen and a garden, an Admin and a Person with no role, and a
 * Radio paired on the garden; Bea's B with a shed and its Radio; a Steward; the clock at EVENING.
 */
async function stewardWorld() {
  const w = await pairedWorld();
  w.env.STEWARDS = STEWARD;
  w.clock.at = EVENING;
  await w.make("kitchen");
  await w.make("garden");
  await w.make("shed", B);
  await w.seat("ada@example.com", FIRST, "admin");
  await w.seat("pat@example.com", FIRST, "none");
  const garden = w.register(FIRST).resolve("garden").ref;
  const gardenRadio = await w.pair("Garden R1", [garden]);
  const gardenObject = w.object("garden"); // found by name, which a suspended Account doesn't resolve
  const shed = w.register(B).resolve("shed").ref;
  const shedRadio = await w.pair("Shed R1", [shed], B);
  /** A Turn of `seconds` on the first Account's `channel`, as the test token. */
  const say = (seconds, channel = "kitchen") =>
    w.call(`/transcribe?channel=${channel}&who=1&spurt=1`, { method: "POST", rawBody: wav(seconds), headers: AUDIO, token: TOKEN });
  /** A Steward's call to /portal/api/beta`path` (or `as` someone else): its status and JSON. */
  const steward = (path, { as = STEWARD, ...rest } = {}) => w.call(`/portal/api/beta${path}`, { as, ...rest }).then(json);
  const at = (account) => `/accounts/${encodeURIComponent(account)}`;
  /** Joins the first Account's `channel` by name, as the test token: the answer's status. */
  const joinByName = async (channel = "kitchen") => (await w.call(`/channel/${channel}/ws?name=Pop`, { token: TOKEN, headers: WS })).status;
  /** The garden Radio joins by reference: the answer, and its socket if it got one. */
  const joinGarden = async () => {
    const r = await gardenRadio.call(`/ref/${garden}/ws`, { headers: WS });
    return { status: r.status, text: r.status === 101 ? "" : (await r.text()).trim(), socket: gardenObject.sockets.at(-1) };
  };
  const joinShed = async () => {
    await shedRadio.call(`/ref/${shed}/ws`, { headers: WS });
    return w.object("shed", B).sockets.at(-1);
  };
  /** A Portal call as `as` in Account `account`. */
  const portal = (path, as = "chris@example.com", account = FIRST, rest = {}) => w.call(`/portal/api${path}`, { as, headers: { "Pops-Account": account }, ...rest }).then(json);
  const record = () => w.env.DIRECTORY.get().stewardRecord(500);
  return { w, say, steward, at, joinByName, joinGarden, joinShed, portal, record, garden, gardenRadio, shed, shedRadio };
}

const row = (list, account) => list.find((a) => a.account === account);

test("a Steward lists every Account's usage counts: Radios, Channels, Persons, Turns and minutes, and its quota", async () => {
  const { w, say, steward } = await stewardWorld();
  await say(30);
  await say(45, "garden");
  const r = await steward("/accounts");
  assert.equal(r.status, 200);
  assert.deepEqual(r.list.map((a) => a.account).sort(), [FIRST, B].sort());
  const first = row(r.list, FIRST);
  assert.deepEqual(first, {
    account: FIRST,
    created: first.created,
    suspended: false,
    deleting: null,
    radios: 1,
    channels: 5, // family, test and puck-test moved in, then kitchen and garden
    archived: 0,
    persons: 4, // Chris and Richard from the config, Ada and Pat
    today: { turns: 2, seconds: 75 },
    week: { turns: 2, seconds: 75 },
    quota: { minutes: 15, usedSeconds: 75, paused: false, resumes: MIDNIGHT },
  });
  assert.deepEqual({ ...row(r.list, B), created: undefined }, {
    account: B, created: undefined, suspended: false, deleting: null, radios: 1, channels: 1, archived: 0, persons: 1,
    today: { turns: 0, seconds: 0 }, week: { turns: 0, seconds: 0 }, quota: { minutes: 15, usedSeconds: 0, paused: false, resumes: MIDNIGHT },
  });
  // An archived Channel is counted apart.
  w.register(FIRST).setArchived(w.register(FIRST).resolve("garden").ref, true, "chris@example.com");
  const after = row((await steward("/accounts")).list, FIRST);
  assert.equal(after.channels, 4);
  assert.equal(after.archived, 1);
});

test("Turns and minutes: today's start again at 00:00 UTC; the last 7 days' go on", async () => {
  const { w, say, steward } = await stewardWorld();
  await say(30);
  w.clock.at = MIDNIGHT + 60_000;
  await say(10);
  let first = row((await steward("/accounts")).list, FIRST);
  assert.deepEqual([first.today, first.week], [{ turns: 1, seconds: 10 }, { turns: 2, seconds: 40 }]);
  assert.equal(first.quota.usedSeconds, 10, "the quota counts today only");
  w.clock.at = MIDNIGHT + 6 * DAY + 60_000; // the 12th: the 6th is still one of the last 7 days
  first = row((await steward("/accounts")).list, FIRST);
  assert.deepEqual([first.today, first.week], [{ turns: 0, seconds: 0 }, { turns: 1, seconds: 10 }]);
  w.clock.at = MIDNIGHT + 7 * DAY + 60_000;
  first = row((await steward("/accounts")).list, FIRST);
  assert.deepEqual(first.week, { turns: 0, seconds: 0 });
});

test("the Accounts view never holds a Channel name, Transcript, Radio name or Person's email", async () => {
  const { say, steward, at } = await stewardWorld();
  await say(30);
  await say(5, "garden");
  const answers = [
    await steward("/accounts"),
    await steward(`${at(FIRST)}/suspend`, { method: "POST" }),
    await steward(`${at(FIRST)}/restore`, { method: "POST" }),
    await steward(`${at(B)}/quota`, { method: "PUT", body: { minutes: 20 } }),
    await steward("/record"),
  ];
  for (const a of answers) assert.equal(a.status, 200);
  const text = JSON.stringify(answers);
  const secrets = ["kitchen", "garden", "shed", "family", "puck-test", "Dinner's at six", "Garden R1", "Shed R1", "chris@example.com", "richard@example.com", "ada@example.com", "pat@example.com", "bea@example.com"];
  for (const s of secrets) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `the Steward's answers hold ${s}`);
  // The only email in them is the Steward's own, in the record, as who did it.
  assert.deepEqual([...new Set(text.match(/[\w.+-]+@[\w.-]+/g))], [STEWARD]);
});

test("only a Steward sees the Accounts, suspends or restores: anyone else gets 404, and nothing is written", async () => {
  const { w, steward, at, record } = await stewardWorld();
  const before = { first: w.register(FIRST).changes(500), b: w.register(B).changes(500), record: await record() };
  for (const as of ["chris@example.com", "ada@example.com", "pat@example.com", "bea@example.com"]) {
    for (const [path, method] of [["/accounts", "GET"], [`${at(FIRST)}/suspend`, "POST"], [`${at(B)}/suspend`, "POST"], [`${at(FIRST)}/restore`, "POST"]]) {
      const r = await w.call(`/portal/api/beta${path}`, { as, method });
      assert.equal(`${r.status} ${await r.text()}`, "404 Not found\n", `${method} ${path} as ${as}`);
    }
  }
  for (const [path, method] of [["/accounts", "GET"], [`${at(FIRST)}/suspend`, "POST"]]) {
    assert.equal((await w.call(`/portal/api/beta${path}`, { method, token: TOKEN })).status, 404, "a Radio");
    assert.equal((await w.call(`/portal/api/beta${path}`, { method })).status, 404, "nobody");
  }
  // A Steward's own refusals write nothing either: no such Account, and the wrong method.
  assert.equal((await steward(`${at("id(nowhere)")}/suspend`, { method: "POST" })).status, 404);
  assert.equal((await steward(`${at("id(nowhere)")}/restore`, { method: "POST" })).status, 404);
  assert.equal((await steward(`${at(FIRST)}/suspend`)).status, 405);
  assert.equal((await steward("/accounts", { method: "POST" })).status, 405);
  assert.deepEqual({ first: w.register(FIRST).changes(500), b: w.register(B).changes(500), record: await record() }, before);
});

test("suspending an Account closes its Radios' connections and refuses their joins; another Account's carry on", async () => {
  const { w, steward, at, joinByName, joinGarden, joinShed, say, gardenRadio, garden, record } = await stewardWorld();
  const { socket: on } = await joinGarden();
  const kitchen = w.object("kitchen");
  assert.equal(await joinByName(), 101);
  const byName = kitchen.sockets.at(-1);
  const theirs = await joinShed();

  const r = await steward(`${at(FIRST)}/suspend`, { method: "POST" });
  assert.equal(r.status, 200);
  assert.equal(r.suspended, true);
  // Every connection is closed as for an archived Channel (docs/protocol.md): 1000 `archived`.
  assert.deepEqual(on.closedWith, [1000, "archived"]);
  assert.deepEqual(byName.closedWith, [1000, "archived"]);
  assert.equal(theirs.closedWith, undefined, "B's Radio is still on");
  assert.equal(w.object("shed", B).sockets.length, 1);

  // Joins are refused with the archived answers: by reference 404, by name 400.
  const again = await joinGarden();
  assert.equal(`${again.status} ${again.text}`, "404 The Channel is archived");
  assert.equal(await joinByName(), 400);
  // So are Transcripts, both ways, and a Turn with no Channel, as from a Radio in no Account.
  assert.equal((await say(5)).status, 400);
  const bare = await w.call("/transcribe", { method: "POST", rawBody: wav(5), headers: AUDIO, token: TOKEN });
  assert.equal(bare.status, 404);
  assert.equal(row((await steward("/accounts")).list, FIRST).today.turns, 0, "and nothing is counted");
  assert.equal((await w.call(`/transcripts?channel=kitchen&before=${MAX}`, { token: TOKEN })).status, 400);
  assert.equal((await gardenRadio.call(`/transcripts?ref=${garden}&before=${MAX}`)).status, 404);
  // A join that the Worker let through just before is refused by the Channel's object itself.
  const late = await kitchen.connect("Late", WS);
  assert.equal(`${late.status} ${(await late.text()).trim()}`, "400 The Channel is archived");

  // One `suspended` entry in each record.
  const [mine] = w.register(FIRST).changes(1);
  assert.deepEqual({ ...mine, at: undefined }, { at: undefined, admin: STEWARD, action: "suspended", ref: null, name: null });
  const [entry] = await record();
  assert.deepEqual({ ...entry, at: undefined }, { at: undefined, by: STEWARD, action: "suspended", account: FIRST });
  // Suspending it again is 409, and writes nothing.
  const n = { mine: w.register(FIRST).changes(500).length, record: (await record()).length };
  const twice = await steward(`${at(FIRST)}/suspend`, { method: "POST" });
  assert.equal(twice.status, 409);
  assert.deepEqual({ mine: w.register(FIRST).changes(500).length, record: (await record()).length }, n);
  assert.equal(row((await steward("/accounts")).list, FIRST).suspended, true);
});

test("restoring it undoes that: joins and Transcripts work again, with one `restored` entry each; restoring an open one is 409", async () => {
  const { w, steward, at, joinByName, joinGarden, say, record } = await stewardWorld();
  const n = (await record()).length;
  assert.equal((await steward(`${at(FIRST)}/restore`, { method: "POST" })).status, 409, "it isn't suspended");
  assert.equal((await record()).length, n, "a refused restore writes nothing");
  await steward(`${at(FIRST)}/suspend`, { method: "POST" });
  const r = await steward(`${at(FIRST)}/restore`, { method: "POST" });
  assert.equal(r.status, 200);
  assert.equal(r.suspended, false);
  assert.equal(await joinByName(), 101);
  assert.equal((await joinGarden()).status, 101);
  assert.equal((await say(5)).status, 200);
  const [mine] = w.register(FIRST).changes(1);
  assert.equal(mine.action, "restored");
  assert.equal(mine.admin, STEWARD);
  const [entry] = await record();
  assert.deepEqual({ ...entry, at: undefined }, { at: undefined, by: STEWARD, action: "restored", account: FIRST });
});

test("while suspended its Persons are refused in the Portal; its Owners are told it's suspended", async () => {
  const { steward, at, portal } = await stewardWorld();
  await steward(`${at(FIRST)}/suspend`, { method: "POST" });
  const owner = await portal("/channels");
  assert.equal(owner.status, 403);
  assert.equal(owner.suspended, true);
  assert.match(owner.error, /suspended/);
  for (const as of ["ada@example.com", "pat@example.com"]) {
    for (const path of ["/channels", "/me"]) {
      const r = await portal(path, as);
      assert.equal(r.status, 403, `${path} as ${as}`);
      assert.equal(r.suspended, undefined, "only an Owner is told why");
    }
  }
  // A change is refused too, and writes nothing.
  assert.equal((await portal("/channels", "chris@example.com", FIRST, { method: "POST", body: { name: "fresh" } })).status, 403);
  // The Account list says so to its Owners only; B, with its Owner, is untouched.
  const chris = await portal("/accounts");
  assert.equal(chris.list.find((a) => a.account === FIRST).suspended, true);
  const ada = await portal("/accounts", "ada@example.com");
  assert.equal(ada.list.find((a) => a.account === FIRST).suspended, undefined);
  assert.equal((await portal("/channels", "bea@example.com", B)).status, 200);
  // Restored, they're back in.
  await steward(`${at(FIRST)}/restore`, { method: "POST" });
  assert.equal((await portal("/channels")).status, 200);
  assert.equal((await portal("/me", "pat@example.com")).status, 200);
  assert.equal((await portal("/accounts")).list.find((a) => a.account === FIRST).suspended, false);
});

test("a Steward still sets a suspended Account's quota, from the view", async () => {
  const { steward, at } = await stewardWorld();
  await steward(`${at(B)}/suspend`, { method: "POST" });
  assert.equal((await steward(`${at(B)}/quota`, { method: "PUT", body: { minutes: 40 } })).status, 200);
  assert.equal(row((await steward("/accounts")).list, B).quota.minutes, 40);
});

test("the local Steward (/admin/beta, hack day) lists and suspends only the first Account", async () => {
  const { w, at } = await stewardWorld();
  const local = (path, method = "GET") => w.call(`/admin/beta${path}`, { method, token: TOKEN }).then(json);
  const list = await local("/accounts");
  assert.deepEqual(list.list.map((a) => a.account), [FIRST]);
  assert.equal((await local(`${at(B)}/suspend`, "POST")).status, 404);
  assert.equal((await local("/accounts/first/suspend", "POST")).status, 200);
  assert.equal((await local("/accounts/first/restore", "POST")).status, 200);
  assert.equal(w.register(FIRST).changes(1)[0].admin, "local");
});
