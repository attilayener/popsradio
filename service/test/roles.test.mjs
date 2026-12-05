// Roles in every Account, and the Accounts a Person is in (#337, spec #327 "Roles").
// Through the Worker's HTTP surface, with Access tokens signed here, the real directory
// and registers on Node's SQLite, and stand-in Channel objects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, accessToken, FIRST } from "./accounts-world.mjs";

const { portalApi } = await import("../src/admin.ts");

const json = async (r) => ({ status: r.status, ...(r.status === 204 ? {} : await r.json()) });

/** The first Account, with an Owner (Chris, from the config), an Admin (Ada) and a plain Person (Pat). */
async function roles() {
  const w = world();
  await w.seat("ada@example.com", FIRST, "admin");
  await w.seat("pat@example.com", FIRST, "none");
  const entries = () => w.register(FIRST).changes(500).length;
  return { w, entries };
}
const AS = { owner: "chris@example.com", admin: "ada@example.com", none: "pat@example.com" };

test("a plain Person can't change the Account's Channels, and nothing is written", async () => {
  const { w, entries } = await roles();
  const was = entries();
  const r = await json(await w.call("/portal/api/channels", { method: "POST", body: { name: "mine" }, as: "pat@example.com" }));
  assert.equal(r.status, 403);
  assert.equal(entries(), was);
});

/**
 * Every admin route, and what each role gets (spec #327, "Roles"): Owners do everything;
 * Admins manage Channels and see the Account's Persons, but don't change roles; a plain
 * Person does none of it. Leaving is anyone's own (the last Owner's is below); removing a
 * plain Person is an Owner's or Admin's (#339); My Channels is anyone's.
 */
const ROUTES = [
  // [method, path, body, owner, admin, plain Person]
  ["GET", "/channels", undefined, 200, 200, 403],
  ["POST", "/channels", (role) => ({ name: `by-${role}` }), 201, 201, 403],
  ["PATCH", "/channels/<ref>", (role) => ({ name: `renamed-by-${role}` }), 200, 200, 403],
  ["PATCH", "/channels/<ref>", { archived: true }, 200, 200, 403],
  ["PUT", "/channels/order", "<refs>", 200, 200, 403],
  ["DELETE", "/channels/<archived>", undefined, 204, 204, 403],
  ["GET", "/changes", undefined, 200, 200, 403],
  ["GET", "/people", undefined, 200, 200, 403],
  ["PATCH", "/people/sam%40example.com", { role: "admin" }, 200, 403, 403],
  ["DELETE", "/people/sam%40example.com", undefined, 204, 204, 403],
  ["DELETE", "/people/<self>", undefined, 204, 204, 204],
  // A Person's own view and their own Radios (#339), whatever their role.
  ["GET", "/me", undefined, 200, 200, 200],
  ["DELETE", "/me/radios/0123456789abcdef0123456789abcdef", undefined, 404, 404, 404],
  // The Account's region (#344): Owners and Admins see it; only an Owner changes it.
  ["GET", "/region", undefined, 200, 200, 403],
  ["PUT", "/region", { region: "weur" }, 200, 403, 403],
];

for (const [i, role] of ["owner", "admin", "none"].entries()) {
  test(`every admin route answers ${{ owner: "an Owner", admin: "an Admin", none: "a plain Person" }[role]} as spec #327's Roles says; refused ones write nothing`, async () => {
    const { w, entries } = await roles();
    await w.seat("sam@example.com", FIRST, "none");
    const reg = w.register(FIRST);
    let n = 0;
    const fresh = () => reg.create(`c-${n++}`, "setup");
    for (const [method, path, body, ...want] of ROUTES) {
      const doomed = fresh();
      reg.setArchived(doomed.ref, true, "setup");
      const p = path.replace("<ref>", fresh().ref).replace("<archived>", doomed.ref).replace("<self>", encodeURIComponent(AS[role]));
      const b = body === "<refs>" ? { refs: reg.list().map((c) => c.ref).reverse() } : typeof body === "function" ? body(role) : body;
      const was = entries();
      const r = await w.call(`/portal/api${p}`, { method, body: b, as: AS[role] });
      assert.equal(r.status, want[i], `${role}: ${method} ${path} ${JSON.stringify(b ?? "")}`);
      const wrote = r.status < 400 && method !== "GET" ? 1 : 0;
      assert.equal(entries() - was, wrote, `${role}: ${method} ${path} writes ${wrote} entries`);
      if (path === "/people/<self>" && r.status === 204) await w.seat(AS[role], FIRST, role); // back, for the next route
      if (path === "/people/sam%40example.com" && r.status === 200) reg.setRole("sam@example.com", "none", "setup");
      if (path === "/people/sam%40example.com" && r.status === 204) await w.seat("sam@example.com", FIRST, "none"); // back, for the next role
    }
  });
}

/** The record's newest entries, as words. */
const said = (w, n) => w.register(FIRST).changes(n).reverse().map((e) => [e.admin, e.action, e.name, e.from, e.role].filter(Boolean).join(" "));
const roleIn = async (w, as, account = FIRST) => (await json(await w.call("/portal/api/accounts", { as }))).list.find((a) => a.account === account)?.role;
const setRole = (w, who, role, as = AS.owner) => w.call(`/portal/api/people/${encodeURIComponent(who)}`, { method: "PATCH", body: { role }, as });

test("an Owner makes and removes an Admin and an Owner; each is one entry, and the Person's Accounts say so", async () => {
  const { w } = await roles();
  const steps = [
    ["pat@example.com", "admin"],
    ["pat@example.com", "none"],
    ["pat@example.com", "owner"],
    ["pat@example.com", "admin"],
  ];
  for (const [who, role] of steps) {
    assert.deepEqual(await json(await setRole(w, who, role)), { status: 200, who, role });
    assert.equal(await roleIn(w, who), role, "the Accounts list has the new role");
  }
  assert.deepEqual(said(w, 4), [
    "chris@example.com role changed pat@example.com none admin",
    "chris@example.com role changed pat@example.com admin none",
    "chris@example.com role changed pat@example.com none owner",
    "chris@example.com role changed pat@example.com owner admin",
  ]);

  // Made an Owner, Pat can make Owners too; and an Admin's role works at once.
  await setRole(w, "pat@example.com", "owner");
  assert.equal((await setRole(w, "ada@example.com", "owner", "pat@example.com")).status, 200);
  assert.equal((await setRole(w, "ada@example.com", "none")).status, 200);
  assert.equal((await w.call("/portal/api/channels", { as: "ada@example.com" })).status, 403, "no longer an Admin, Ada can't list the Channels");

  // The same role again changes nothing and writes nothing.
  const before = w.register(FIRST).changes(500).length;
  assert.equal((await setRole(w, "ada@example.com", "none")).status, 200);
  assert.equal(w.register(FIRST).changes(500).length, before);
});

test("the last Owner can't stop being one or leave; with another Owner they can", async () => {
  const w = world({ FIRST_ACCOUNT_OWNERS: "chris@example.com" });
  await w.seat("pat@example.com", FIRST, "none");
  const entries = () => w.register(FIRST).changes(500).length;
  const was = entries();
  for (const role of ["admin", "none"]) {
    assert.deepEqual(await json(await setRole(w, AS.owner, role)), { status: 409, error: "An Account always has an Owner: make someone else an Owner first" });
  }
  const leave = (as) => w.call(`/portal/api/people/${encodeURIComponent(as)}`, { method: "DELETE", as });
  assert.equal((await leave(AS.owner)).status, 409);
  assert.equal(entries(), was, "refused, nothing is written");
  assert.equal(await roleIn(w, AS.owner), "owner");

  assert.equal((await setRole(w, "pat@example.com", "owner")).status, 200);
  assert.equal((await leave(AS.owner)).status, 204);
  assert.deepEqual(said(w, 2), ["chris@example.com role changed pat@example.com none owner", "chris@example.com left chris@example.com"]);
  assert.deepEqual(await json(await w.call("/portal/api/accounts", { as: AS.owner })), { status: 200, who: AS.owner, steward: false, list: [] });
  assert.equal((await w.call("/portal/api/channels", { as: AS.owner })).status, 404, "gone from the Account");
  assert.equal((await leave("pat@example.com")).status, 409, "and now Pat is the last Owner");

  // A restart doesn't seat a config Owner who left again.
  assert.equal((await w.restart().call("/portal/api/channels", { as: AS.owner })).status, 404);
});

test("a role change for someone not in the Account, or a bad role, is refused and writes nothing", async () => {
  const { w, entries } = await roles();
  const was = entries();
  assert.equal((await setRole(w, "nobody@example.com", "admin")).status, 404);
  assert.equal((await setRole(w, "pat@example.com", "boss")).status, 400);
  assert.equal((await w.call("/portal/api/people/pat%40example.com", { method: "PATCH", rawBody: "{", as: AS.owner })).status, 400);
  assert.equal(entries(), was);
});

/** Two Accounts: the first (Chris an Owner, Pat plain) and Bea's, where Pat is an Admin. */
async function twoAccounts() {
  const { w, entries } = await roles();
  const B = "id(bea)";
  await w.seat("bea@example.com", B, "owner");
  await w.seat("pat@example.com", B, "admin");
  const garden = w.register(B).create("garden", "bea@example.com");
  const all = () => [entries(), w.register(B).changes(500).length];
  return { w, B, garden, all };
}

test("GET /portal/api/accounts lists the Person's Accounts with their role in each, oldest first", async () => {
  const { w, B } = await twoAccounts();
  assert.deepEqual(await json(await w.call("/portal/api/accounts", { as: "Pat@Example.com" })), {
    status: 200,
    who: "pat@example.com",
    steward: false,
    list: [
      { account: FIRST, name: null, role: "none" },
      { account: B, name: null, role: "admin" },
    ],
  });
  assert.deepEqual((await json(await w.call("/portal/api/accounts", { as: "stranger@example.com" }))).list, [], "a Person in none: an empty list");
  assert.equal((await w.call("/portal/api/accounts")).status, 401);
  assert.equal((await w.call("/portal/api/accounts", { method: "POST", body: {}, as: AS.owner })).status, 405);
});

test("a Person in several Accounts names one in Pops-Account, and acts with their role there", async () => {
  const { w, B, garden, all } = await twoAccounts();
  const as = "pat@example.com";
  const was = all();
  assert.equal((await w.call("/portal/api/channels", { as })).status, 400, "in two Accounts and naming none");
  assert.equal((await w.call("/portal/api/channels", { as, headers: { "Pops-Account": FIRST } })).status, 403, "plain in the first");
  const there = await json(await w.call("/portal/api/channels", { as, headers: { "Pops-Account": B } }));
  assert.deepEqual(there.list.map((c) => c.name), ["garden"], "an Admin in Bea's");
  assert.deepEqual(all(), was);

  const r = await w.call(`/portal/api/channels/${garden.ref}`, { method: "PATCH", body: { name: "allotment" }, as, headers: { "Pops-Account": B } });
  assert.equal(r.status, 200);
  assert.deepEqual(all(), [was[0], was[1] + 1], "the change is in Bea's record only");
});

test("naming an Account the Person isn't in is 404 on every route, as if it didn't exist, and writes nothing", async () => {
  const { w, B, garden, all } = await twoAccounts();
  const was = all();
  for (const [method, path, body] of [
    ["GET", "/channels"],
    ["POST", "/channels", { name: "intruder" }],
    ["PATCH", `/channels/${garden.ref}`, { name: "mine" }],
    ["GET", "/changes"],
    ["GET", "/people"],
    ["PATCH", "/people/bea%40example.com", { role: "none" }],
    ["DELETE", "/people/chris%40example.com"],
  ]) {
    for (const account of [B, "id(nowhere)", ""]) {
      const r = await json(await w.call(`/portal/api${path}`, { method, body, as: AS.owner, headers: { "Pops-Account": account } }));
      assert.deepEqual(r, { status: 404, error: "No such Account" }, `${method} ${path} in ${account || "an empty name"}`);
    }
  }
  assert.deepEqual(all(), was);
  assert.equal(await roleIn(w, "bea@example.com", B), "owner");
});

test("a route with no role rule is refused to every role, even an Owner", async () => {
  const { w } = await roles();
  let ran = false;
  const routes = [{ method: "GET", path: /^\/open$/, run: async () => ((ran = true), Response.json({})) }];
  const url = new URL("https://popsradio.chrisbarlow.nz/portal/api/open");
  for (const as of Object.values(AS)) {
    const r = await portalApi(new Request(url, { headers: { "Cf-Access-Jwt-Assertion": await accessToken({ email: as }) } }), w.env, url, routes);
    assert.equal(r.status, 403, as);
  }
  assert.equal(ran, false);
});
