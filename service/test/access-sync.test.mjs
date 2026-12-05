// Keeping the Access group in step with who's in an Account (#490, spec #327): the
// directory works out the group's emails (every Person in any Account, every email with a
// pending Invite, the Stewards) and sets them, debounced, from its alarm, against a
// stand-in Access group; and Cloudflare's API, with fetch stood in, for the token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, FIRST } from "./accounts-world.mjs";
import { world as pairedWorld, B } from "./paired-world.mjs";
import { beta, APPLICATION, STEWARD } from "./beta-world.mjs";

const DAY = 24 * 60 * 60 * 1000;
const json = async (r) => ({ status: r.status, ...(r.status === 204 || !(r.headers.get("content-type") ?? "").includes("json") ? {} : await r.json()) });

/** The Access group's stand-in: its emails, every setEmails() call, and `up` (false: every call fails). */
function fakeGroup(emails = []) {
  const g = {
    held: [...emails],
    sets: [],
    reads: 0,
    up: true,
    async emails() {
      g.reads++;
      if (!g.up) throw new Error("Cloudflare GET of the Access group: 502");
      return [...g.held];
    },
    async setEmails(list) {
      if (!g.up) throw new Error("Cloudflare PUT of the Access group: 502");
      g.sets.push([...list]);
      g.held = [...list];
    },
  };
  return g;
}

/** The first Account, with a Steward and the stand-in group (holding what #489 starts it with). */
function syncWorld(w = world({ STEWARDS: `${STEWARD} service:steward-script.access` })) {
  const group = fakeGroup(["chris@example.com", "richard@example.com"]);
  w.env.ACCESS_GROUP = group;
  const dir = () => w.env.DIRECTORY.get();
  /** Lets the debounce pass, then runs the directory's alarm, as Cloudflare would. */
  const settle = async () => {
    w.clock.ahead += 10_000;
    await dir().alarm();
  };
  const api = (path, { as = "chris@example.com", ...rest } = {}) => w.call(`/portal/api${path}`, { as, ...rest }).then(json);
  const synced = () => w.directorySql().exec("SELECT * FROM steward_record WHERE action = 'access synced' ORDER BY rowid").toArray();
  return { w, group, dir, settle, api, synced };
}

const sorted = (a) => [...a].sort();

test("with no group (no token or ids), the sync is off: nothing is set, no alarm, and it says so once", async (t) => {
  const logs = [];
  const log = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  t.after(() => void (console.log = log));
  const w = world();
  for (const who of ["nan@example.com", "pop@example.com"]) {
    const r = await w.call("/portal/api/people", { as: "chris@example.com", method: "POST", body: { who, role: "none", channels: [] } });
    assert.equal(r.status, 201);
  }
  assert.equal(w.alarms.directory, null, "no alarm for a sync that is off");
  assert.deepEqual(await w.env.DIRECTORY.get().accessStatus(), { on: false, emails: 0, last: null, retry: null });
  assert.equal(logs.filter((l) => /Access group sync is off/.test(l)).length, 1, "said once");
});

test("the group is everyone in any Account, every pending Invite's email and the Stewards; adding a Person adds them, one entry", async () => {
  const { w, group, settle, api, synced } = syncWorld();
  assert.equal((await api("/people", { method: "POST", body: { who: "Nan@Example.com", role: "none", channels: [] } })).status, 201);
  await settle();
  assert.deepEqual(sorted(group.held), ["chris@example.com", "nan@example.com", "richard@example.com", STEWARD]);
  assert.equal(group.sets.length, 1);
  assert.ok(!group.held.some((e) => e.startsWith("service:")), "a service token is no email");
  const [entry] = synced();
  assert.deepEqual({ by: entry.by, action: entry.action, ...JSON.parse(entry.emails) }, { by: "service", action: "access synced", added: ["nan@example.com", STEWARD], removed: [] });
  // As the Steward record shows it.
  const shown = (await w.call("/portal/api/beta/record", { as: STEWARD }).then(json)).list.find((e) => e.action === "access synced");
  assert.deepEqual({ ...shown, at: undefined }, { at: undefined, by: "service", action: "access synced", added: ["nan@example.com", STEWARD], removed: [] });
  // Nothing more to do: another alarm sets nothing and writes nothing.
  await settle();
  assert.equal(group.sets.length, 1);
  assert.equal(synced().length, 1);
});

test("the service owns the group: an email added by hand is put back to the directory's list at the next sync", async () => {
  const { group, settle, api, synced } = syncWorld();
  await settle(); // the first Account moves in
  await settle(); // its first sync
  assert.deepEqual(sorted(group.held), ["chris@example.com", "richard@example.com", STEWARD]);
  group.held.push("stranger@example.com"); // someone edits the group in the dashboard
  await api("/people", { method: "POST", body: { who: "nan@example.com", role: "none", channels: [] } });
  await settle();
  assert.ok(!group.held.includes("stranger@example.com"), "the hand edit is overwritten");
  assert.ok(group.held.includes("nan@example.com"));
  assert.deepEqual(JSON.parse(synced().at(-1).emails), { added: ["nan@example.com"], removed: ["stranger@example.com"] });
});

test("a burst of changes is one call", async () => {
  const { group, settle, api } = syncWorld();
  await settle();
  const was = group.sets.length;
  for (const who of ["a@example.com", "b@example.com", "c@example.com"]) await api("/people", { method: "POST", body: { who, role: "none", channels: [] } });
  await api("/invites", { method: "POST", body: { email: "d@example.com", role: "none", channels: [] } });
  await settle();
  assert.equal(group.sets.length, was + 1);
  for (const e of ["a@example.com", "b@example.com", "c@example.com", "d@example.com"]) assert.ok(group.held.includes(e), e);
});

test("the alarm waits for the debounce: a change is set a few seconds on, not at once", async () => {
  const { w, group, dir, api } = syncWorld();
  await api("/people", { method: "POST", body: { who: "nan@example.com", role: "none", channels: [] } });
  assert.ok(w.alarms.directory > Date.now() && w.alarms.directory <= Date.now() + 10_000, "the alarm is set for a few seconds on");
  await dir().alarm(); // early: nothing yet
  assert.equal(group.sets.length, 0);
});

test("Invites: making one adds its email; revoking it removes it; accepting keeps them in", async () => {
  const { w, group, settle, api } = syncWorld();
  const made = await api("/invites", { method: "POST", body: { email: "Bex@example.com", role: "none", channels: [] } });
  await settle();
  assert.ok(group.held.includes("bex@example.com"));
  assert.equal((await api(`/invites/${made.id}`, { method: "DELETE" })).status, 204);
  await settle();
  assert.ok(!group.held.includes("bex@example.com"), "revoked: out");

  const again = await api("/invites", { method: "POST", body: { email: "bex@example.com", role: "none", channels: [] } });
  await settle();
  const token = new URL(again.link).searchParams.get("invite");
  assert.equal((await api("/invites/accept", { as: "bex@example.com", method: "POST", body: { token } })).status, 200);
  await settle();
  assert.ok(group.held.includes("bex@example.com"), "accepted: still in, as a Person now");
  void w;
});

test("an Invite expiring removes its email, on time, from the alarm", async () => {
  const { w, group, settle, api } = syncWorld();
  const made = await api("/invites", { method: "POST", body: { email: "bex@example.com", role: "none", channels: [] } });
  await settle();
  assert.ok(group.held.includes("bex@example.com"));
  assert.equal(w.alarms.directory, Date.parse(made.expires), "the alarm is set for when it expires");
  w.clock.ahead += 7 * DAY;
  await w.env.DIRECTORY.get().alarm();
  assert.ok(!group.held.includes("bex@example.com"), "expired: out");
});

test("removing a Person, or their leaving, removes them; one in two Accounts stays while they're in either", async () => {
  const { w, group, settle, api } = syncWorld();
  await w.seat("pat@example.com", FIRST, "none");
  await w.seat("nan@example.com", FIRST, "none");
  await w.seat("nan@example.com", "id(other)", "none");
  w.register("id(other)").addPerson("olly@example.com", "owner");
  await settle();
  for (const e of ["pat@example.com", "nan@example.com"]) assert.ok(group.held.includes(e), e);

  assert.equal((await api("/people/pat%40example.com", { method: "DELETE" })).status, 204);
  assert.equal((await api("/people/nan%40example.com", { as: "nan@example.com", method: "DELETE", headers: { "Pops-Account": FIRST } })).status, 204);
  await settle();
  assert.ok(!group.held.includes("pat@example.com"), "removed: out");
  assert.ok(group.held.includes("nan@example.com"), "left one Account, still in the other: in");

  // Leaving their only Account: out.
  assert.equal((await api("/people/nan%40example.com", { as: "nan@example.com", method: "DELETE", headers: { "Pops-Account": "id(other)" } })).status, 204);
  await settle();
  assert.ok(!group.held.includes("nan@example.com"), "left their only Account: out");
});

test("a change while a sync's call is out is synced after it, even one that puts the list back as it was", async () => {
  const { w, group, dir, settle, api } = syncWorld();
  await settle();
  await settle();
  const made = await api("/invites", { method: "POST", body: { email: "bex@example.com", role: "none", channels: [] } });
  // The sync's read waits until Bex's Invite is revoked.
  const read = group.emails;
  let release;
  group.emails = async () => (await new Promise((r) => (release = r)), read());
  w.clock.ahead += 10_000;
  const syncing = dir().alarm();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal((await api(`/invites/${made.id}`, { method: "DELETE" })).status, 204);
  release();
  await syncing;
  group.emails = read;
  assert.ok(group.held.includes("bex@example.com"), "the sync in flight set the list it started with");
  await settle();
  assert.ok(!group.held.includes("bex@example.com"), "then the revoke is synced");
});

test("an Account erased removes its people, but not one also in another Account", async () => {
  const w = await pairedWorld();
  const { group, settle, dir } = syncWorld(w);
  w.env.STEWARDS = STEWARD;
  await w.seat("bo@example.com", B, "admin");
  await w.seat("chris@example.com", B, "admin"); // in the first Account too
  await settle();
  for (const e of ["bea@example.com", "bo@example.com"]) assert.ok(group.held.includes(e), e);
  const started = await w.call("/portal/api/account/deletion", { method: "POST", as: "bea@example.com", headers: { "Pops-Account": B }, body: { confirm: B } });
  assert.equal(started.status, 200);
  await settle();
  assert.ok(group.held.includes("bo@example.com"), "still in while the Account is being deleted");
  w.clock.ahead += 31 * DAY;
  await dir().alarm(); // erases B
  await settle();
  assert.ok(!group.held.includes("bea@example.com") && !group.held.includes("bo@example.com"), "erased: out");
  assert.ok(group.held.includes("chris@example.com"), "in another Account: in");
});

test("the beta: inviting an applicant adds them; revoking removes them; resending an expired one adds them again; joining keeps them", async () => {
  const b = beta();
  const { w, group, settle } = syncWorld(b.w);
  assert.equal((await b.apply()).status, 201);
  const [{ id }] = (await b.steward("/applications")).list;
  await b.steward(`/applications/${id}`, { method: "PATCH", body: { status: "approved" } });
  const pat = APPLICATION.email.toLowerCase();
  await b.steward(`/applications/${id}/invite`, { method: "POST" });
  await settle();
  assert.ok(group.held.includes(pat), "invited: in");
  await b.steward(`/applications/${id}/invite`, { method: "DELETE" });
  await settle();
  assert.ok(!group.held.includes(pat), "revoked: out");

  await b.steward(`/applications/${id}/invite`, { method: "POST" });
  w.clock.ahead += 8 * DAY;
  await settle();
  assert.ok(!group.held.includes(pat), "expired: out");
  const resent = await b.steward(`/applications/${id}/invite/resend`, { method: "POST" });
  assert.equal(resent.status, 200);
  await settle();
  assert.ok(group.held.includes(pat), "resent: in again");

  const token = new URL(resent.link).searchParams.get("invite");
  const joined = await w.call("/portal/api/invites/accept", { method: "POST", as: pat, body: { token, name: "Pat's family", region: "oc" } });
  assert.equal(joined.status, 201);
  await settle();
  assert.ok(group.held.includes(pat), "joined: in, as an Owner");
});

test("a failed call never blocks the Portal, is kept as the status, and is retried from the alarm with backoff", async (t) => {
  const errors = [];
  const error = console.error;
  console.error = (...a) => errors.push(a.join(" "));
  t.after(() => void (console.error = error));
  const { w, group, dir, settle, api } = syncWorld();
  group.up = false;
  assert.equal((await api("/people", { method: "POST", body: { who: "nan@example.com", role: "none", channels: [] } })).status, 201, "the Portal action goes through");
  await settle();
  let status = await dir().accessStatus();
  assert.equal(status.on, true);
  assert.equal(status.last.ok, false);
  assert.match(status.last.error, /502/);
  const first = Date.parse(status.retry);
  assert.equal(w.alarms.directory, first, "the alarm is set for the retry");
  // A second failure waits longer.
  w.clock.ahead = first - Date.now();
  await dir().alarm();
  status = await dir().accessStatus();
  const second = Date.parse(status.retry);
  assert.ok(second - first > 60_000, "the second wait is longer than the first");
  // Before the retry is due, nothing is tried.
  group.up = true;
  const reads = group.reads;
  await dir().alarm();
  assert.equal(group.reads, reads, "not before its time");
  w.clock.ahead = second - Date.now();
  await dir().alarm();
  assert.ok(group.held.includes("nan@example.com"));
  status = await dir().accessStatus();
  assert.equal(status.last.ok, true);
  assert.equal(status.retry, null);
  assert.equal(status.emails, group.held.length);
  // As a Steward reads it, for the Portal (#491).
  const shown = await w.call("/portal/api/beta/access", { as: STEWARD }).then(json);
  assert.deepEqual({ ...shown, last: { ...shown.last, at: undefined } }, { status: 200, on: true, emails: group.held.length, last: { at: undefined, ok: true, error: null }, retry: null });
  void settle;
});

test("Cloudflare's API: one GET and one PUT that rebuilds the whole include list, keeping the group's name; the token is in no log, entry or status", async (t) => {
  const TOKEN_VALUE = "cf-secret-token-0123456789";
  const w = world({ STEWARDS: STEWARD, CF_ACCESS_API_TOKEN: TOKEN_VALUE, CF_ACCOUNT_ID: "acct123", ACCESS_GROUP_ID: "grp456" });
  const calls = [];
  let group = { id: "grp456", name: "Pop's Radio people", include: [{ email: { email: "Chris@Example.com" } }, { email_domain: { domain: "example.org" } }], exclude: [], require: [] };
  let refuse = true;
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).startsWith("https://api.cloudflare.com/")) return real(url, init);
    calls.push({ url: String(url), method: init.method, auth: init.headers?.Authorization, body: init.body && JSON.parse(init.body) });
    if (refuse) return Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }], messages: [], result: null }, { status: 403 });
    if (init.method === "PUT") group = { id: "grp456", ...JSON.parse(init.body) };
    return Response.json({ success: true, errors: [], messages: [], result: group });
  };
  const said = [];
  const [log, error] = [console.log, console.error];
  console.log = (...a) => said.push(a.map(String).join(" "));
  console.error = (...a) => said.push(a.map(String).join(" "));
  t.after(() => {
    globalThis.fetch = real;
    [console.log, console.error] = [log, error];
  });
  const dir = () => w.env.DIRECTORY.get();
  const r = await w.call("/portal/api/people", { as: "chris@example.com", method: "POST", body: { who: "nan@example.com", role: "none", channels: [] } });
  assert.equal(r.status, 201);
  w.clock.ahead += 10_000;
  await dir().alarm();
  assert.equal((await dir().accessStatus()).last.ok, false, "refused");
  w.clock.ahead += 2 * 60 * 60 * 1000;
  refuse = false;
  calls.length = 0;
  await dir().alarm();
  assert.deepEqual(calls.map((c) => [c.method ?? "GET", c.url]), [
    ["GET", "https://api.cloudflare.com/client/v4/accounts/acct123/access/groups/grp456"],
    ["PUT", "https://api.cloudflare.com/client/v4/accounts/acct123/access/groups/grp456"],
  ]);
  assert.ok(calls.every((c) => c.auth === `Bearer ${TOKEN_VALUE}`));
  const put = calls[1].body;
  assert.equal(put.name, "Pop's Radio people");
  assert.deepEqual(put.include.map((r) => Object.keys(r)), put.include.map(() => ["email"]), "only email rules: a rule added by hand is gone");
  assert.deepEqual(sorted(put.include.map((r) => r.email.email)), ["chris@example.com", "nan@example.com", "richard@example.com", STEWARD]);
  const [entry] = w.directorySql().exec("SELECT * FROM steward_record WHERE action = 'access synced'").toArray();
  assert.deepEqual(JSON.parse(entry.emails), { added: ["nan@example.com", "richard@example.com", STEWARD], removed: ['rule:{"email_domain":{"domain":"example.org"}}'] });
  // Nowhere the token: logs, the Steward record, the status, the directory's storage.
  const everything = [said.join("\n"), JSON.stringify(await dir().stewardRecord(500)), JSON.stringify(await dir().accessStatus()), JSON.stringify(w.directorySql().exec("SELECT * FROM access_sync").toArray())].join("\n");
  assert.ok(said.some((s) => /Authentication error/.test(s)), "the refusal is logged, in Cloudflare's words");
  assert.ok(!everything.includes(TOKEN_VALUE), "no token anywhere");
});

// Whether each Person and pending Invite of an Account can sign in yet (#491): the Portal's
// People tab asks GET /portal/api/sign-in, Owners and Admins, and an Owner can make a failed
// sync try again at once with POST /portal/api/sign-in/retry.

test("sign-in status: off without a group; nobody waits", async () => {
  const w = world();
  await w.call("/portal/api/people", { as: "chris@example.com", method: "POST", body: { who: "nan@example.com", role: "none", channels: [] } });
  assert.deepEqual(await w.call("/portal/api/sign-in", { as: "chris@example.com" }).then(json), { status: 200, on: false, failed: false, waiting: [] });
});

test("sign-in status: a Person or Invite waits until the group has taken their email; only this Account's are named", async () => {
  const { settle, api } = syncWorld();
  await settle(); // the first Account moves in
  await settle(); // its first sync
  assert.deepEqual(await api("/sign-in"), { status: 200, on: true, failed: false, waiting: [] });
  await api("/people", { method: "POST", body: { who: "Nan@Example.com", role: "admin", channels: [] } });
  await api("/invites", { method: "POST", body: { email: "Bex@Example.com", role: "none", channels: [] } });
  const before = await api("/sign-in");
  assert.deepEqual(before, { status: 200, on: true, failed: false, waiting: ["bex@example.com", "nan@example.com"] });
  // An Admin sees it too; a Person with no role doesn't.
  assert.equal((await api("/sign-in", { as: "nan@example.com" })).status, 200);
  await api("/people", { method: "POST", body: { who: "pat@example.com", role: "none", channels: [] } });
  assert.equal((await api("/sign-in", { as: "pat@example.com" })).status, 403);
  await settle();
  assert.deepEqual(await api("/sign-in"), { status: 200, on: true, failed: false, waiting: [] });
});

test("sign-in status: a failed sync says so, without Cloudflare's words; an Owner's retry tries at once, an Admin's is refused", async (t) => {
  const error = console.error;
  console.error = () => {};
  t.after(() => void (console.error = error));
  const { w, group, dir, settle, api } = syncWorld();
  await settle();
  await settle();
  await api("/people", { method: "POST", body: { who: "ada@example.com", role: "admin", channels: [] } });
  await settle(); // Ada is in the group
  group.up = false;
  await api("/people", { method: "POST", body: { who: "nan@example.com", role: "none", channels: [] } });
  await settle();
  const failed = await api("/sign-in");
  assert.deepEqual(failed, { status: 200, on: true, failed: true, waiting: ["nan@example.com"] });
  assert.ok(!JSON.stringify(failed).includes("502"), "Cloudflare's error is for Stewards");
  const at = () => Date.now() + w.clock.ahead;
  assert.ok(Date.parse((await dir().accessStatus()).retry) > at() + 30_000, "the alarm's own retry is a while off");

  assert.equal((await api("/sign-in/retry", { as: "ada@example.com", method: "POST" })).status, 403, "only an Owner");
  group.up = true;
  const asked = await api("/sign-in/retry", { method: "POST" });
  assert.deepEqual(asked, { status: 200, on: true, failed: true, waiting: ["nan@example.com"] }, "the status, its try still to come");
  assert.ok(w.alarms.directory <= at() + 1000, "the alarm is brought forward to now");
  await dir().alarm();
  assert.ok(group.held.includes("nan@example.com"));
  assert.deepEqual(await api("/sign-in"), { status: 200, on: true, failed: false, waiting: [] });
});
