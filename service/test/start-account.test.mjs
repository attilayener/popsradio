// Accepting an Invite to start a new Account (#336, spec #327 "Starting and owning an
// Account" and "Regions"): the invited applicant signs in, names the Account and confirms
// its region, and becomes its Owner. The Invite is used once only; the Application is
// joined, keeping only what's needed; new Channels in the Account are made in its region.
// Through the Worker's HTTP surface, with Access tokens signed here, the outbox's
// recording stand-in and a stand-in clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FIRST } from "./accounts-world.mjs";
import { beta, APPLICATION, STEWARD } from "./beta-world.mjs";

const DAY = 24 * 60 * 60 * 1000;
const PAT = "pat@example.com";
const NZ = { continent: "OC", country: "NZ", longitude: "174.77" };

/** A call: its HTTP status as `code`, and its JSON as `body`. */
async function call(b, path, opts = {}) {
  const r = await b.w.call(path, opts);
  return { code: r.status, body: (r.headers.get("content-type") ?? "").includes("json") ? await r.json() : await r.text() };
}

const tokenOf = (link) => new URL(link).searchParams.get("invite");
const open = (b, token, as = PAT, cf) => call(b, "/portal/api/invites/open", { method: "POST", as, cf, body: { token } });
const accept = (b, token, { as = PAT, name = "The Examples", region = "oc", ...more } = {}) =>
  call(b, "/portal/api/invites/accept", { method: "POST", as, body: { token, name, region, ...more } });

/** Pat applies, a Steward approves and invites: the Application's id and the Invite's token. */
async function invited(b, answers = {}) {
  assert.equal((await b.apply({ ...APPLICATION, ...answers })).status, 201);
  const [{ id }] = (await b.steward("/applications")).list;
  await b.steward(`/applications/${id}`, { method: "PATCH", body: { status: "approved" } });
  const made = await call(b, `/portal/api/beta/applications/${id}/invite`, { method: "POST", as: STEWARD });
  assert.equal(made.code, 201);
  await b.w.env.DIRECTORY.get().firstAccount(); // the first Account has moved in, as it has on any running service
  return { id, token: tokenOf(made.body.link) };
}

/** Everything a refused accept must leave as it was. */
const state = (b) => ({
  accounts: b.w.directorySql().exec("SELECT * FROM accounts ORDER BY rowid").toArray(),
  persons: b.w.directorySql().exec("SELECT * FROM persons ORDER BY rowid").toArray(),
  invites: b.w.directorySql().exec("SELECT * FROM invites ORDER BY rowid").toArray(),
  applications: b.rows(),
  record: b.record(),
  registers: [...b.w.stores.keys()].sort(),
});

test("accepting a good Invite makes a new Account: its own register, the Person its Owner, the name they gave and the region they chose", async () => {
  const b = beta();
  const { id, token } = await invited(b);
  const { code, body } = await accept(b, token, { as: "Pat@Example.com", name: "  The Examples  ", region: "weur" });
  assert.equal(code, 201);
  assert.equal(body.role, "owner");
  assert.equal(body.name, "The Examples");
  assert.equal(body.region, "weur");
  assert.deepEqual(body.channels, []);
  assert.notEqual(body.account, FIRST, "a new Account, not the first one");

  // Pat's Accounts are the new one, as its Owner, named.
  const mine = await call(b, "/portal/api/accounts", { as: PAT });
  assert.deepEqual(mine.body.list, [{ account: body.account, name: "The Examples", role: "owner", suspended: false }]);
  // Its register is a new object, first got in its region.
  assert.equal(b.w.hints.get(body.account), "weur");
  const reg = b.w.register(body.account);
  assert.equal(reg.region(), "weur");
  assert.deepEqual(reg.people(), [{ who: PAT, role: "owner", channels: [] }]);
  // The first Account knows nothing of Pat.
  assert.equal(b.w.register(FIRST).roleOf(PAT), null);

  // Its record of changes starts with one entry: created by its Owner, with its name and region.
  const changes = await call(b, "/portal/api/changes", { as: PAT });
  assert.equal(changes.code, 200);
  assert.deepEqual(changes.body.list.map(({ admin, action, name, region }) => ({ admin, action, name, region })), [
    { admin: PAT, action: "created Account", name: "The Examples", region: "weur" },
  ]);

  // The Application is joined, and the Steward record says so once, naming the Account.
  const a = await b.steward(`/applications/${id}`);
  assert.equal(a.status, "joined");
  assert.equal(a.invite.state, "used");
  const last = b.record().at(-1);
  assert.deepEqual([last.by, last.action, last.application, last.account], ["applicant", "joined", id, body.account]);
  const steward = await b.steward("/record");
  assert.deepEqual(steward.list[0], { at: steward.list[0].at, by: "applicant", action: "joined", application: id, account: body.account });
});

test("on joining, only what the Account and the Beta list need is kept of the Application", async () => {
  const b = beta();
  const { id, token } = await invited(b);
  assert.equal((await accept(b, token)).code, 201);
  const a = await b.steward(`/applications/${id}`);
  for (const kept of ["name", "email", "country", "city", "group", "size"]) assert.ok(a[kept] !== undefined, `${kept} is kept`);
  for (const gone of ["heard", "ages", "languages", "radios", "wifi", "hopes", "feedback", "call"]) assert.equal(a[gone], undefined, `${gone} is erased`);
  const [row] = b.rows();
  assert.ok(!row.answers.includes("Nan can't manage"), "the applicant's hopes are gone from storage");
  // Joined, it can't be withdrawn or decided again.
  assert.equal((await b.steward(`/applications/${id}`, { method: "PATCH", body: { status: "declined" } })).status, 409);
});

test("a new Channel in the Account is made in the Account's region: the location hint on its object's first get()", async () => {
  const b = beta();
  const { token } = await invited(b);
  const { body } = await accept(b, token, { region: "eeur" });
  const made = await call(b, "/portal/api/channels", { method: "POST", as: PAT, body: { name: "kitchen" } });
  assert.equal(made.code, 201);
  const object = b.w.register(body.account).resolve("kitchen").object;
  assert.equal(b.w.hints.get(object), "eeur");
  assert.ok(b.w.channelCalls.some((c) => c[0] === "place" && c[1] === object && c[2] === "eeur"), "the object is made at once, where the hint says");

  // The first Account's new Channels go to its region, Oceania.
  const first = await call(b, "/portal/api/channels", { method: "POST", as: "chris@example.com", body: { name: "lounge" } });
  assert.equal(first.code, 201);
  assert.equal(b.w.hints.get(b.w.register(FIRST).resolve("lounge").object), "oc");
});

test("a used, revoked or expired Invite is refused and says which, and nothing changes", async () => {
  // Used.
  let b = beta();
  let { token } = await invited(b);
  assert.equal((await accept(b, token)).code, 201);
  let before = state(b);
  let again = await accept(b, token);
  assert.equal(again.code, 410);
  assert.match(again.body.error, /used already/);
  assert.deepEqual(state(b), before);

  // Revoked.
  b = beta();
  let id;
  ({ id, token } = await invited(b));
  assert.equal((await call(b, `/portal/api/beta/applications/${id}/invite`, { method: "DELETE", as: STEWARD })).code, 200);
  before = state(b);
  again = await accept(b, token);
  assert.equal(again.code, 410);
  assert.match(again.body.error, /revoked/);
  assert.deepEqual(state(b), before);

  // Expired, by the stand-in clock.
  b = beta();
  ({ token } = await invited(b));
  b.w.clock.ahead += 7 * DAY;
  before = state(b);
  again = await accept(b, token);
  assert.equal(again.code, 410);
  assert.match(again.body.error, /expired/);
  assert.deepEqual(state(b), before);
});

test("someone else's sign-in, no such Invite, and a bad name or region are refused, and nothing changes", async () => {
  const b = beta();
  const { token } = await invited(b);
  const before = state(b);
  assert.equal((await accept(b, token, { as: "sam@example.com" })).code, 403);
  assert.equal((await accept(b, "not-a-token")).code, 404);
  for (const name of ["", "   ", "x".repeat(61), "tab\there", 7]) {
    const r = await accept(b, token, { name });
    assert.equal(r.code, 400, `name ${JSON.stringify(name)}`);
    assert.match(r.body.error, /name/i);
  }
  for (const region of ["", "nz", "apac-ne", null]) {
    const r = await accept(b, token, { region });
    assert.equal(r.code, 400, `region ${JSON.stringify(region)}`);
    assert.match(r.body.error, /region/i);
  }
  assert.equal((await call(b, "/portal/api/invites/accept", { method: "POST", as: "", body: { token, name: "X", region: "oc" } })).code, 401);
  assert.deepEqual(state(b), before);
  // And then it still works.
  assert.equal((await accept(b, token)).code, 201);
});

test("two accepts at once make one Account: the Invite is used first, once only", async () => {
  const b = beta();
  const { token } = await invited(b);
  const [one, two] = await Promise.all([accept(b, token, { name: "One" }), accept(b, token, { name: "Two" })]);
  assert.deepEqual([one.code, two.code].sort(), [201, 410]);
  const accounts = b.w.directorySql().exec("SELECT * FROM persons WHERE who = ?", PAT).toArray();
  assert.equal(accounts.length, 1, "one Account for Pat");
  assert.equal(b.record().filter((e) => e.action === "joined").length, 1);
});

test("if making the Account fails, the Invite is handed back unused, the Application stays invited, and nothing is recorded", async () => {
  const b = beta();
  const { id, token } = await invited(b);
  const before = state(b);
  const get = b.w.env.ACCOUNT.get;
  b.w.env.ACCOUNT.get = (i, o) => {
    const reg = get(i, o);
    return i === FIRST ? reg : new Proxy(reg, { get: (t, k) => (k === "start" ? () => Promise.reject(new Error("the register is down")) : t[k]) });
  };
  const r = await accept(b, token);
  assert.equal(r.code, 503);
  b.w.env.ACCOUNT.get = get;
  const after = state(b);
  assert.deepEqual({ ...after, registers: undefined }, { ...before, registers: undefined }, "the directory is as it was");
  assert.equal((await b.steward(`/applications/${id}`)).status, "invited");
  // Tried again, it works.
  assert.equal((await accept(b, token)).code, 201);
});

test("opening a new-Account Invite suggests a region from where the request came from", async () => {
  const b = beta();
  const { token } = await invited(b);
  assert.equal((await open(b, token, PAT, NZ)).body.region, "oc");
  assert.equal((await open(b, token, PAT, { continent: "EU", country: "PL" })).body.region, "eeur");
  assert.equal((await open(b, token, PAT, { continent: "NA", country: "US", longitude: "-122.4" })).body.region, "wnam");
  assert.equal((await open(b, token, PAT)).body.region, null, "nothing known: the Portal guesses");
});

test("an Invite into an existing Account is accepted as before, and needs no name or region", async () => {
  const b = beta();
  const made = await call(b, "/portal/api/invites", { method: "POST", as: "chris@example.com", body: { email: "nan@example.com", role: "none", channels: [] } });
  const r = await call(b, "/portal/api/invites/accept", { method: "POST", as: "nan@example.com", body: { token: tokenOf(made.body.link) } });
  assert.equal(r.code, 200);
  assert.equal(r.body.account, FIRST);
});

test("an Invite into a suspended Account (#343) is refused, 403 as its routes answer, writes nothing, and stays unused", async () => {
  const b = beta();
  const invite = async (email, role) => tokenOf((await call(b, "/portal/api/invites", { method: "POST", as: "chris@example.com", body: { email, role, channels: [] } })).body.link);
  const nan = await invite("nan@example.com", "none");
  const ada = await invite("ada@example.com", "owner");
  assert.equal((await call(b, `/portal/api/beta/accounts/${encodeURIComponent(FIRST)}/suspend`, { method: "POST", as: STEWARD })).code, 200);
  const before = { ...state(b), changes: b.w.register(FIRST).changes(500) };

  const refused = await call(b, "/portal/api/invites/accept", { method: "POST", as: "nan@example.com", body: { token: nan } });
  assert.equal(refused.code, 403);
  const theirs = await call(b, "/portal/api/me", { as: "chris@example.com" });
  assert.equal(theirs.code, 403);
  assert.match(refused.body.error, /isn't open/, "a Person with no role is told only that it isn't open, as on its routes");
  const owner = await call(b, "/portal/api/invites/accept", { method: "POST", as: "ada@example.com", body: { token: ada } });
  assert.equal(owner.code, 403);
  assert.deepEqual(owner.body, theirs.body, "an Owner's Invite is told what an Owner is");
  assert.deepEqual({ ...state(b), changes: b.w.register(FIRST).changes(500) }, before, "nothing is written; the Invites stay unused");

  // Restored, the same links work.
  assert.equal((await call(b, `/portal/api/beta/accounts/${encodeURIComponent(FIRST)}/restore`, { method: "POST", as: STEWARD })).code, 200);
  assert.equal((await call(b, "/portal/api/invites/accept", { method: "POST", as: "nan@example.com", body: { token: nan } })).code, 200);
});
