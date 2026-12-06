// One register per Account, the directory, and today's Account moved in (#334, spec
// #327, ADR 0002). Through the Worker's HTTP surface, with Access tokens signed here,
// the real directory and registers on Node's SQLite, and stand-in Channel objects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sqlStorage } from "./sql-storage.mjs";
import { world, FIRST, TOKEN } from "./accounts-world.mjs";

const { Account } = await import("../src/account.ts");
const { identify } = await import("../src/identity.ts");
const { accountOf, registerOf } = await import("../src/which-account.ts");

const MAX = Number.MAX_SAFE_INTEGER;
/** A WAV of a second of silence: a Turn's audio. */
function wav() {
  const b = Buffer.alloc(44 + 32000);
  b.write("RIFF", 0);
  b.write("WAVE", 8);
  return b;
}
const json = async (r) => ({ status: r.status, ...(await r.json()) });

/**
 * Today's one Account as the deployed service stores it: made by #203 (`family` and
 * `test`, and its one `moved-in` row), then grown by later versions (`puck-test`, the
 * archive counter, the record of changes) and by Admins' changes from the Portal,
 * scripts and local checks. Its Channels' objects hold Transcripts, an archived
 * Channel's included.
 */
function todaysAccount() {
  const sql = sqlStorage();
  sql.exec("CREATE TABLE channels (ref TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, position INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, object TEXT NOT NULL UNIQUE)");
  sql.exec("CREATE TABLE moves (name TEXT PRIMARY KEY)");
  sql.exec(`INSERT INTO channels VALUES ('${"1".repeat(32)}', 'family', 0, 0, 'family'), ('${"2".repeat(32)}', 'test', 1, 0, 'test')`);
  sql.exec("INSERT INTO moves VALUES ('moved-in')");
  // puck-test, moved in as a later version started.
  sql.exec(`INSERT INTO channels VALUES ('${"3".repeat(32)}', 'puck-test', 2, 0, 'puck-test')`);
  sql.exec("INSERT INTO moves VALUES ('puck-test')");
  const reg = new Account({ storage: { sql } }, {}); // adds the tables of later versions, and Admins make changes
  const kitchen = reg.create("kitchen", "chris@example.com");
  reg.rename(kitchen.ref, "cosy-kitchen", "richard@example.com");
  const old = reg.create("old", "local");
  reg.setArchived(old.ref, true, "service:abc123.access");
  reg.reorder([kitchen.ref, ...reg.list().map((c) => c.ref).filter((r) => r !== kitchen.ref)], "chris@example.com");
  const transcripts = new Map([
    ["family", [{ who: 1, name: "Pop", spurt: 1, text: "Dinner's at six", at: 1000 }, { who: 2, name: "Gran", spurt: 4, text: "See you then", at: 2000 }]],
    ["test", [{ who: 1, name: "Laptop", spurt: 0, text: "testing", at: 1500 }]],
    [kitchen.ref, [{ who: 1, name: "Kit", spurt: 3, text: "kettle's on", at: 3000 }]],
    [old.ref, [{ who: 1, name: "Old", spurt: 9, text: "kept while archived", at: 4000 }]],
  ]);
  return { sql, reg, transcripts, stores: new Map([[FIRST, sql]]) };
}

/** How the service before #334 reached each Channel: the one register, by name, and its object's Transcripts. */
function reachableBefore({ reg, transcripts }) {
  const channels = {};
  for (const c of reg.list()) {
    const found = reg.resolve(c.name);
    channels[c.name] = typeof found === "string" ? { joins: found, transcripts: found } : { joins: found.object, transcripts: transcripts.get(found.object) ?? [] };
  }
  return { list: reg.list(), channels, changes: reg.changes(500) };
}

/** How the service reaches each Channel now: through the Worker, as a Radio with the test token. */
async function reachableAfter(w, names) {
  const channels = {};
  for (const name of names) {
    const joined = await w.join(name);
    const t = await json(await w.call(`/transcripts?channel=${name}&before=${MAX}`, { token: TOKEN }));
    const archived = (s) => (s === "The Channel is archived" ? "archived" : s);
    channels[name] = {
      joins: joined.startsWith("400 ") ? archived(joined.slice(4)) : joined,
      transcripts: t.status === 200 ? t.list : archived(t.error),
    };
  }
  const list = (await json(await w.call("/admin/channels", { token: TOKEN }))).list;
  const changes = (await json(await w.call("/admin/changes?limit=500", { token: TOKEN }))).list;
  return { list, channels, changes };
}

test("today's Account moves in: every Channel, Radio and Transcript is reachable the same way, and the record of changes is intact", async () => {
  const today = todaysAccount();
  const before = reachableBefore(today);
  assert.deepEqual(Object.keys(before.channels).sort(), ["cosy-kitchen", "family", "old", "puck-test", "test"]);

  const w = world({}, today);
  const after = await reachableAfter(w, Object.keys(before.channels));
  // Each takes the Account's region as it moves in (#414): before, the register had none.
  const inOc = before.list.map((c) => ({ ...c, region: "oc" }));
  assert.deepEqual(after.list, inOc, "the same Channels, references, order and archived flags, now in region oc");
  assert.deepEqual(after.channels, before.channels, "each name joins the same object and lists the same Transcripts; the archived one refuses as before");

  // The record of changes: all of it as it was, and the move on top as one entry.
  assert.deepEqual(after.changes.slice(1), before.changes);
  assert.deepEqual({ ...after.changes[0], at: undefined }, { at: undefined, admin: "system", action: "moved in", ref: null, name: null });

  // Its Owners from the config, and region oc.
  const reg = w.register(FIRST);
  assert.equal(reg.region(), "oc");
  assert.deepEqual(reg.people(), [
    { who: "chris@example.com", role: "owner", channels: [] },
    { who: "richard@example.com", role: "owner", channels: [] },
  ]);

  // A Radio already on `family` before the deploy is a socket in family's object, which the
  // move doesn't touch: its next Turn, sent after the move, reaches that same object.
  const said = await w.call("/transcribe?channel=family&who=1&spurt=5", { method: "POST", token: TOKEN, headers: { "Content-Type": "audio/wav" }, rawBody: wav() });
  assert.equal(said.status, 200);
  assert.deepEqual(w.channelCalls.filter((c) => c[0] === "transcript"), [["transcript", "family", 1, 5, "Dinner's at six"]]);

  // Each Owner, through the Portal, reaches the same Account, whatever the case of their email.
  assert.deepEqual((await json(await w.call("/portal/api/channels", { as: "chris@example.com" }))).list, inOc);
  assert.deepEqual((await json(await w.call("/portal/api/changes?limit=500", { as: "Richard@Example.com" }))).list, after.changes);
});

test("a fresh service's first Account moves in with today's Channels; a deleted one isn't brought back by a restart", async () => {
  const w = world();
  const list = (await json(await w.call("/admin/channels", { token: TOKEN }))).list;
  assert.deepEqual(list.map((c) => c.name), ["family", "test", "puck-test"]);
  for (const name of ["family", "test", "puck-test"]) assert.equal(await w.join(name), name, `${name} joins the object it has always had`);

  const test = list[1];
  await w.call(`/admin/channels/${test.ref}`, { method: "PATCH", body: { archived: true }, token: TOKEN });
  assert.equal((await w.call(`/admin/channels/${test.ref}`, { method: "DELETE", token: TOKEN })).status, 204);
  const again = w.restart();
  assert.deepEqual((await json(await again.call("/admin/channels", { token: TOKEN }))).list.map((c) => c.name), ["family", "puck-test"]);
});

test("the move is once only: a restart writes no second entry, and a move that failed part way is tried again", async () => {
  const today = todaysAccount();
  const w = world({}, today);
  // The register's first answer fails: the directory doesn't name the Account yet.
  const reg = w.register(FIRST);
  const moveIn = reg.moveIn.bind(reg);
  reg.moveIn = () => {
    reg.moveIn = moveIn;
    throw new Error("the register was away");
  };
  await assert.rejects(w.call("/admin/channels", { token: TOKEN }), /the register was away/);
  assert.equal((await w.call("/portal/api/channels", { as: "chris@example.com" })).status, 200, "the next request moves it in");

  const again = w.restart();
  assert.equal((await again.call("/admin/channels", { token: TOKEN })).status, 200);
  const moves = (await json(await again.call("/admin/changes?limit=500", { token: TOKEN }))).list.filter((e) => e.action === "moved in");
  assert.equal(moves.length, 1);
});

test("an Owner named in the config later is added once, with one entry; one already in the Account writes none", async () => {
  const w = world();
  await w.call("/admin/channels", { token: TOKEN });
  assert.equal((await w.call("/portal/api/channels", { as: "nan@example.com" })).status, 404);

  const later = w.restart({ FIRST_ACCOUNT_OWNERS: "chris@example.com richard@example.com nan@example.com", FIRST_ACCOUNT_SCRIPTS: "service:abc123.access" });
  assert.equal((await later.call("/portal/api/channels", { as: "nan@example.com" })).status, 200);
  const made = await later.call("/portal/api/channels", { method: "POST", body: { name: "scripted" }, as: "service:abc123.access" });
  assert.equal(made.status, 201, "a script's Access service token is in the Account too");

  const third = later.restart({ FIRST_ACCOUNT_OWNERS: "chris@example.com richard@example.com nan@example.com", FIRST_ACCOUNT_SCRIPTS: "service:abc123.access" });
  const record = (await json(await third.call("/admin/changes", { token: TOKEN }))).list.reverse().map((e) => `${e.admin} ${e.action} ${e.name ?? ""}`.trim());
  assert.deepEqual(record, ["system moved in", "system added nan@example.com", "system added service:abc123.access", "service:abc123.access created scripted"]);
});

/**
 * Two Accounts: the first, today's, and a second (Bea's), set up in the directory's
 * storage since this ticket can't make Accounts yet. Each has a Channel; Bea's has a
 * Radio key.
 */
async function twoAccounts() {
  const w = world({ STEWARDS: "steward@example.com" });
  const first = await json(await w.call("/admin/channels", { method: "POST", body: { name: "kitchen" }, token: TOKEN }));
  const B = "id(bea)";
  const dir = w.directorySql();
  dir.exec("INSERT INTO accounts (id, created) VALUES (?, 0)", B);
  await w.seat("bea@example.com", B, "owner");
  dir.exec("INSERT INTO radio_keys (key, account) VALUES ('bea-radio-key', ?)", B);
  const garden = w.register(B).create("garden", "bea@example.com");
  const entries = () => [FIRST, B].map((id) => w.register(id).changes(500).length);
  return { w, B, kitchen: first, garden, entries };
}

test("a Person's requests reach their own Account, and only it", async () => {
  const { w, B, kitchen, garden, entries } = await twoAccounts();
  const names = async (as) => (await json(await w.call("/portal/api/channels", { as }))).list.map((c) => c.name);
  assert.deepEqual(await names("chris@example.com"), ["family", "test", "puck-test", "kitchen"]);
  assert.deepEqual(await names("bea@example.com"), ["garden"]);

  const was = entries();
  // Bea aims at the first Account's Channel by its reference: it isn't in her Account.
  assert.equal((await w.call(`/portal/api/channels/${kitchen.ref}`, { method: "PATCH", body: { name: "mine" }, as: "bea@example.com" })).status, 404);
  assert.equal((await w.call(`/portal/api/channels/${garden.ref}`, { method: "PATCH", body: { name: "mine" }, as: "chris@example.com" })).status, 404);
  assert.deepEqual(entries(), was, "refused requests write nothing in either Account");

  // A change she makes is in her record of changes only.
  assert.equal((await w.call("/portal/api/channels", { method: "POST", body: { name: "kitchen" }, as: "bea@example.com" })).status, 201, "a name is unique within an Account only");
  assert.deepEqual(entries(), [was[0], was[1] + 1]);
  assert.equal(w.register(B).changes(1)[0].admin, "bea@example.com");
});

test("a Person or Steward in no Account gets 404 on every Portal route, and nothing is written", async () => {
  const { w, entries } = await twoAccounts();
  const was = entries();
  for (const as of ["stranger@example.com", "steward@example.com", "service:unknown.access"]) {
    for (const [path, method, body] of [
      ["/portal/api/channels", "GET"],
      ["/portal/api/channels", "POST", { name: "intruder" }],
      [`/portal/api/channels/order`, "PUT", { refs: [] }],
      ["/portal/api/changes", "GET"],
    ]) {
      const r = await json(await w.call(path, { method, body, as }));
      assert.deepEqual(r, { status: 404, error: "No such Account" }, `${as} ${method} ${path}`);
    }
  }
  assert.deepEqual(entries(), was);
});

test("a Radio key's requests reach the Account the directory has it in; a key in no Account, none", async () => {
  const { w, B } = await twoAccounts();
  // A stand-in for the Account's pairing (#206), which knows both keys' signatures.
  const pairing = { verify: async (request, url) => ({ radio: { key: url.searchParams.get("key") } }) };
  const signed = (key) => new Request(`https://pops-api.chrisbarlow.nz/transcripts?key=${key}&ts=1&nonce=n&sig=good`);

  const bea = await identify(signed("bea-radio-key"), w.env, { pairing });
  assert.equal(await accountOf(bea, w.env), B);
  assert.deepEqual(registerOf(w.env, B).list().map((c) => c.name), ["garden"]);

  const stray = await identify(signed("unknown-key"), w.env, { pairing });
  assert.equal(stray.kind, "radio");
  assert.equal(await accountOf(stray, w.env), null);

  // TEMPORARY(hack day): the test token acts for the first Account; nobody for none.
  assert.equal(await accountOf({ kind: "radio", key: null }, w.env), FIRST);
  assert.equal(await accountOf({ kind: "nobody" }, w.env), null);
});

test("the test token's Radio joins and transcribes in the first Account only", async () => {
  const { w, kitchen } = await twoAccounts();
  assert.equal(await w.join("kitchen"), kitchen.ref);
  assert.equal(await w.join("garden"), "400 No such Channel", "Bea's Channel isn't in the first Account");
  assert.equal((await w.call(`/transcripts?channel=garden&before=${MAX}`, { token: TOKEN })).status, 400);
  assert.equal(await w.join("garden", "Pop", "wrong"), "401 Unauthorised");
});
