// The isolation suite between Accounts (#335, gate #289, spec #327 "Testing Decisions"). Two
// Accounts, A (the first, which the test token reaches) and B. With each kind of
// credential from A, every route aimed at B's Channels, Radios, Persons, Invites,
// Transcripts and record of changes is refused, answers exactly as it does for one that
// exists in no Account, and changes nothing in either Account.
//
// The routes come from the Worker's own table (ROUTES in src/index.ts), which is the only
// way a request reaches a route. A method of a route in the table without a case in
// CASES below fails this file, and so does a method a route answers that the table
// doesn't list. Routes for Radios, Persons and Invites get their cases as they're added.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, FIRST, TOKEN } from "./accounts-world.mjs";

const { ROUTES } = await import("../src/index.ts");

const B = "id(bea)";
const B_INVITE = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1";
const MAX = Number.MAX_SAFE_INTEGER;
/** Every method a route might answer. */
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const UPGRADE = { Upgrade: "websocket", "Sec-WebSocket-Protocol": "overline.v1" };

/** A WAV of a second of silence: a Turn's audio. */
function wav() {
  const b = Buffer.alloc(44 + 32000);
  b.write("RIFF", 0);
  b.write("WAVE", 8);
  return b;
}

/**
 * Each kind of credential from Account A. `radio key` is a request signed with A's Radio's
 * key: TEMPORARY(#206, #207) the Worker has no pairing yet, so today it is nobody to every
 * route; once identify() gets the Account's pairing it is A's Radio, and the same cases hold.
 */
const CREDENTIALS = {
  owner: { as: "chris@example.com" },
  admin: { as: "ada@example.com" },
  person: { as: "pat@example.com" },
  "service token": { as: "service:a-script.access" },
  "radio key": { key: "a-radio-key" },
  "test token": { token: TOKEN }, // TEMPORARY(hack day): reaches the first Account, A
};

/**
 * Two Accounts, each with Channels (one archived), a Radio key, Persons, Transcripts and a
 * record of changes. Bea's B is set up in the directory's storage, as no route makes
 * Accounts yet.
 */
async function twoAccounts() {
  const w = world({ FIRST_ACCOUNT_SCRIPTS: "service:a-script.access" });
  assert.equal((await w.call("/admin/channels", { token: TOKEN })).status, 200, "A moves in");
  const dir = w.directorySql();
  const a = w.register(FIRST);
  for (const [who, role] of [["ada@example.com", "admin"], ["pat@example.com", "none"]]) {
    a.addPerson(who, role);
    dir.exec("INSERT INTO persons (who, account, role) VALUES (?, ?, ?)", who, FIRST, role);
  }
  dir.exec("INSERT INTO radio_keys (key, account) VALUES ('a-radio-key', ?)", FIRST);
  const kitchen = a.create("kitchen", "chris@example.com");

  dir.exec("INSERT INTO accounts (id, created) VALUES (?, 0)", B);
  dir.exec("INSERT INTO persons (who, account, role) VALUES ('bea@example.com', ?, 'owner')", B);
  dir.exec("INSERT INTO radio_keys (key, account) VALUES ('bea-radio-key', ?)", B);
  const b = w.register(B);
  b.addPerson("bea@example.com", "owner");
  b.addPerson("bo@example.com", "admin");
  dir.exec("INSERT INTO persons (who, account, role) VALUES ('bo@example.com', ?, 'admin')", B);
  const garden = b.create("garden", "bea@example.com");
  const shed = b.create("shed", "bea@example.com");
  for (const c of [garden, shed]) w.transcripts.set(b.resolve(c.name).object, [{ who: 1, name: "Bea", spurt: 2, text: `secret in ${c.name}`, at: 1000 }]);
  b.setArchived(shed.ref, true, "bea@example.com");
  // B's pending Invite (#338), for Bex, with a Channel of B's.
  await w.env.DIRECTORY.get().makeInvite({ id: B_INVITE, hash: "b-invite-token-hash", account: B, email: "bex@example.com", role: "none", channels: [garden.ref], by: "bea@example.com" }, Date.now());
  w.transcripts.set(a.resolve("kitchen").object, [{ who: 1, name: "Pop", spurt: 1, text: "Dinner's at six", at: 1000 }]);

  return {
    w,
    a: { kitchen, refs: a.list().map((c) => c.ref) },
    /** B's Channels as A might aim at them: by reference, and by name. */
    targets: [garden, shed].map((c) => ({ ref: c.ref, name: c.name })),
    /** A Channel that is in no Account. */
    nowhere: { ref: "0123456789abcdef0123456789abcdef", name: "nowhere" },
    /** B's Persons as A might aim at them, by email, and a Person in no Account. */
    people: [{ who: "bea@example.com" }, { who: "bo@example.com" }],
    nobody: { who: "nobody@example.com" },
    /** B's Invites as A might aim at them, by id, and an Invite in no Account. */
    invites: [{ ref: B_INVITE, name: "B's Invite" }],
    noInvite: { ref: "fedcba9876543210fedcba9876543210" },
    /** What only B has, none of which an answer to A may contain. */
    secrets: ["garden", "shed", "secret in", "bea@example.com", "bo@example.com", "bex@example.com", B_INVITE, garden.ref, shed.ref, B],
  };
}

/** Everything A or B has, as the routes could change it. */
function state(w) {
  const account = (id) => {
    const r = w.register(id);
    return { list: r.list(), changes: r.changes(500), people: r.people(), region: r.region() };
  };
  const dir = w.directorySql();
  const table = (t) => dir.exec(`SELECT * FROM ${t} ORDER BY rowid`).toArray();
  return {
    A: account(FIRST),
    B: account(B),
    directory: { accounts: table("accounts"), persons: table("persons"), radio_keys: table("radio_keys"), invites: table("invites") },
    sent: w.outbox.sent.length,
    transcripts: [...w.transcripts].sort(),
    channelCalls: w.channelCalls.length,
  };
}

/**
 * What every route answers to A aimed at B's things, by `${method} ${path}`.
 *
 * `aimed(t, ctx)` gives the requests aimed at Channel `t` ({ref, name}): B's, or one in no
 * Account. With `on: "people"`, `t` is a Person ({who}) instead, and with `on: "invites"`
 * an Invite ({ref}, its id): B's, or one in no Account. `refused[credential]` is the answer's status, the same for both: 404 where
 * the route looks a reference up, the protocol's 400 `No such Channel` where a Radio
 * names a Channel (docs/protocol.md), 400 for an order naming a ref not in the Account,
 * and 401 (or the local-only route's 404) for a credential the route doesn't take at all.
 *
 * `implicit(ctx)` gives the requests for a route that names nothing: the Account is the
 * credential's alone. Its answer must hold nothing of B's, and B must be unchanged.
 */
// A Person with no role (Pat) is refused by the role rule (#337), 403, before any ref is looked up.
const portalOnly = (status) => ({ owner: status, admin: status, person: 403, "service token": status, "radio key": 401, "test token": 401 });
const radioOnly = (status) => ({ owner: 401, admin: 401, person: 401, "service token": 401, "radio key": 401, "test token": status });
const localOnly = (status) => ({ owner: 404, admin: 404, person: 404, "service token": 404, "radio key": 404, "test token": status });
const preflight = { owner: 204, admin: 204, person: 204, "service token": 204, "radio key": 204, "test token": 204 };

const channelRoutes = (base, refused) => ({
  [`GET ${base}/channels`]: { implicit: () => [{ path: `${base}/channels` }] },
  [`POST ${base}/channels`]: { implicit: () => [{ path: `${base}/channels`, method: "POST", body: { name: "fresh" } }] },
  [`PUT ${base}/channels/order`]: {
    aimed: (t, { a }) => [
      { path: `${base}/channels/order`, method: "PUT", body: { refs: [...a.refs, t.ref] } },
      { path: `${base}/channels/order`, method: "PUT", body: { refs: [t.ref] } },
    ],
    refused: refused(400),
  },
  [`PATCH ${base}/channels/:ref`]: {
    aimed: (t) => [{ name: "mine" }, { archived: true }, { archived: false }].map((body) => ({ path: `${base}/channels/${t.ref}`, method: "PATCH", body })),
    refused: refused(404),
  },
  [`DELETE ${base}/channels/:ref`]: { aimed: (t) => [{ path: `${base}/channels/${t.ref}`, method: "DELETE" }], refused: refused(404) },
  [`GET ${base}/changes`]: { implicit: () => [{ path: `${base}/changes?limit=500` }] },
});

export const CASES = {
  "GET /": { implicit: () => [{ path: "/" }] },
  "HEAD /": { implicit: () => [{ path: "/", method: "HEAD" }] },
  "GET /channel/:channel/ws": { aimed: (t) => [{ path: `/channel/${t.name}/ws?name=Pop`, headers: UPGRADE }], refused: radioOnly(400) },
  "POST /transcribe": {
    aimed: (t) => [{ path: `/transcribe?channel=${t.name}&who=1&spurt=1`, method: "POST", rawBody: wav(), headers: { "Content-Type": "audio/wav" } }],
    refused: radioOnly(400),
  },
  "OPTIONS /transcribe": { aimed: (t) => [{ path: `/transcribe?channel=${t.name}&who=1&spurt=1`, method: "OPTIONS" }], refused: preflight },
  "GET /transcripts": { aimed: (t) => [{ path: `/transcripts?channel=${t.name}&before=${MAX}` }], refused: radioOnly(400) },
  "OPTIONS /transcripts": { aimed: (t) => [{ path: `/transcripts?channel=${t.name}&before=${MAX}`, method: "OPTIONS" }], refused: preflight },
  ...channelRoutes("/admin", localOnly),
  ...channelRoutes("/portal/api", portalOnly),
  "GET /portal/api/accounts": { implicit: () => [{ path: "/portal/api/accounts" }] },
  "GET /portal/api/people": { implicit: () => [{ path: "/portal/api/people" }] },
  // Only an Owner gets past the role rule, to find no such Person in A; Ada and Pat are 403 at it.
  "PATCH /portal/api/people/:who": {
    on: "people",
    aimed: (t) => ["owner", "admin", "none"].map((role) => ({ path: `/portal/api/people/${encodeURIComponent(t.who)}`, method: "PATCH", body: { role } })),
    refused: { ...portalOnly(404), admin: 403 },
  },
  // Removing someone else is #339: today it is refused to everyone, before any register is asked.
  "DELETE /portal/api/people/:who": { on: "people", aimed: (t) => [{ path: `/portal/api/people/${encodeURIComponent(t.who)}`, method: "DELETE" }], refused: portalOnly(403) },
  // Adding a Person or making an Invite (#338) with one of B's Channels: no such Channel in A.
  "POST /portal/api/people": {
    aimed: (t) => [{ path: "/portal/api/people", method: "POST", body: { who: "nan@example.com", role: "none", channels: [t.ref] } }],
    refused: portalOnly(400),
  },
  "GET /portal/api/invites": { implicit: () => [{ path: "/portal/api/invites" }] },
  "POST /portal/api/invites": {
    aimed: (t) => [{ path: "/portal/api/invites", method: "POST", body: { email: "nan@example.com", role: "none", channels: [t.ref] } }],
    refused: portalOnly(400),
  },
  "DELETE /portal/api/invites/:invite": { on: "invites", aimed: (t) => [{ path: `/portal/api/invites/${t.ref}`, method: "DELETE" }], refused: portalOnly(404) },
  // Accepting names no Account, so needs no role: B's Invite's id is no token, for anyone.
  "POST /portal/api/invites/accept": {
    on: "invites",
    aimed: (t) => [{ path: "/portal/api/invites/accept", method: "POST", body: { token: t.ref } }],
    refused: { ...portalOnly(404), person: 404 },
  },
};

/** `${method} ${path}` for every method of every route in `routes` that `cases` has no case for. */
export function missingCases(routes, cases) {
  return routes.flatMap((r) => r.methods.map((m) => `${m} ${r.path}`)).filter((k) => !(k in cases));
}

/**
 * A's request `req` as `credential`, and an attempt to steer it to B: `account=` in the
 * query. A Radio key signs it; TEMPORARY(#206): with a stand-in signature no pairing knows.
 */
function send(w, req, credential) {
  const url = new URL(req.path, "https://x");
  url.searchParams.set("account", B);
  if (credential.key) for (const [k, v] of Object.entries({ key: credential.key, ts: "1", nonce: "n", sig: "stand-in" })) url.searchParams.set(k, v);
  return w.call(url.pathname + url.search, { ...req, as: credential.as, token: credential.token });
}

const answer = async (r) => `${r.status} ${await r.text()}`;

test("every method of every route in the Worker's table has an isolation case", () => {
  assert.deepEqual(missingCases(ROUTES, CASES), []);
  const listed = new Set(ROUTES.flatMap((r) => r.methods.map((m) => `${m} ${r.path}`)));
  assert.deepEqual(Object.keys(CASES).filter((k) => !listed.has(k)), [], "a case for a route the table no longer has");
});

test("the check fails a route added to the table without an isolation case", () => {
  const added = [...ROUTES, { path: "/portal/api/persons", methods: ["GET", "POST"], handle: () => new Response() }];
  assert.deepEqual(missingCases(added, CASES), ["GET /portal/api/persons", "POST /portal/api/persons"]);
  const method = ROUTES.map((r) => (r.path === "/portal/api/channels/:ref" ? { ...r, methods: [...r.methods, "POST"] } : r));
  assert.deepEqual(missingCases(method, CASES), ["POST /portal/api/channels/:ref"]);
});

for (const [route, c] of Object.entries(CASES)) {
  for (const [kind, credential] of Object.entries(CREDENTIALS)) {
    test(`${route}, as A's ${kind}: B's things are out of reach, and nothing changes`, async () => {
      const ctx = await twoAccounts();
      const { w } = ctx;
      if (c.aimed) {
        const before = state(w);
        const [targets, nowhere] = { people: [ctx.people, ctx.nobody], invites: [ctx.invites, ctx.noInvite] }[c.on] ?? [ctx.targets, ctx.nowhere];
        for (const target of targets) {
          target.name ??= target.who;
          for (const [i, req] of c.aimed(target, ctx).entries()) {
            const atB = await answer(await send(w, req, credential));
            assert.deepEqual(state(w), before, `${route} #${i} at B's ${target.name} changed something`);
            const atNowhere = await answer(await send(w, c.aimed(nowhere, ctx)[i], credential));
            assert.deepEqual(state(w), before, `${route} #${i} at a Channel in no Account changed something`);
            assert.equal(atB, atNowhere, `${route} #${i}: B's ${target.name} answers as one in no Account does`);
            assert.equal(Number(atB.slice(0, 3)), c.refused[kind], `${route} #${i} at B's ${target.name}: ${atB}`);
          }
        }
      } else {
        for (const req of c.implicit(ctx)) {
          const before = state(w);
          const r = await send(w, req, credential);
          const text = await r.text();
          for (const s of ctx.secrets) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `${route} answered with B's ${s}: ${text}`);
          const after = state(w);
          assert.deepEqual(after.B, before.B, `${route} changed B`);
          if (r.status >= 400) assert.deepEqual(after, before, `${route} was refused (${r.status}) but changed something`);
        }
      }
    });
  }
}

/**
 * The most a credential can do on each route, aimed at its own Account's Channel. A
 * method the table doesn't list must be refused, 404 or 405, and change nothing: a route
 * that answered it would be reachable with no isolation case.
 */
function owned(path, ctx) {
  if (path.startsWith("/portal/")) return { credential: { as: "bea@example.com" }, ref: ctx.targets[0].ref, name: ctx.targets[0].name };
  return { credential: { token: TOKEN }, ref: ctx.a.kitchen.ref, name: "kitchen" };
}

for (const route of ROUTES) {
  test(`${route.path} refuses every method the table doesn't list for it`, async () => {
    for (const method of METHODS.filter((m) => !route.methods.includes(m))) {
      const ctx = await twoAccounts();
      const { credential, ref, name } = owned(route.path, ctx);
      const path = route.path.replace(":ref", ref).replace(":channel", name).replace(":who", encodeURIComponent(credential.as ?? "x")).replace(":invite", B_INVITE);
      const before = state(ctx.w);
      const r = await ctx.w.call(`${path}?channel=${name}&who=1&spurt=1&before=${MAX}&name=Pop`, {
        method,
        as: credential.as,
        token: credential.token,
        headers: UPGRADE,
        ...(!["GET", "HEAD"].includes(method) && { body: { name: "fresh", archived: true, refs: [ref] } }),
      });
      assert.ok([404, 405].includes(r.status), `${method} ${route.path} answered ${r.status}: list it in ROUTES, with an isolation case`);
      assert.deepEqual(state(ctx.w), before, `${method} ${route.path} changed something`);
    }
  });
}

/** The Portal routes that name no Account, so have no role rule: any Person signed in may use them. */
const NO_ACCOUNT = ["/portal/api/accounts", "/portal/api/invites/accept"];

test("A's Persons naming B in the Pops-Account header get 404 No such Account on every Portal route, and nothing changes", async () => {
  const ctx = await twoAccounts();
  const before = state(ctx.w);
  const sample = { ":ref": ctx.targets[0].ref, ":who": encodeURIComponent("bea@example.com"), ":invite": B_INVITE };
  for (const route of ROUTES.filter((r) => r.path.startsWith("/portal/api/"))) {
    const path = route.path.replace(/:\w+/g, (p) => sample[p]);
    for (const method of route.methods) {
      for (const kind of ["owner", "admin", "person", "service token"]) {
        const body = { name: "mine", role: "owner", refs: [ctx.targets[0].ref], who: "nan@example.com", email: "nan@example.com", token: B_INVITE };
        const req = { method, headers: { "Pops-Account": B }, ...(method !== "GET" && { body }) };
        const r = await ctx.w.call(path, { ...req, as: CREDENTIALS[kind].as });
        const text = await r.text();
        if (NO_ACCOUNT.includes(route.path)) {
          // Names no Account: the header is no use here, and the answer holds nothing of B's.
          for (const s of ctx.secrets) assert.ok(!text.includes(s), `${method} ${route.path} as ${kind} answered with B's ${s}`);
        } else {
          assert.equal(`${r.status} ${text}`, '404 {"error":"No such Account"}', `${method} ${route.path} as ${kind}`);
        }
      }
    }
  }
  assert.deepEqual(state(ctx.w), before);
});

test("the Worker's table and admin.ts's role table list the same Portal routes", async () => {
  const { ROUTES: RULES } = await import("../src/admin.ts");
  const sample = { ":ref": "0123456789abcdef0123456789abcdef", ":invite": "0123456789abcdef0123456789abcdef", ":who": "pat%40example.com" };
  const worker = ROUTES.filter((r) => r.path.startsWith("/portal/api/") && !NO_ACCOUNT.includes(r.path)) // these name no Account, so have no role rule
    .flatMap((r) => r.methods.map((m) => ({ method: m, path: r.path.replace("/portal/api", "").replace(/:\w+/g, (p) => sample[p]) })));
  for (const rule of RULES) assert.ok(worker.some((w) => w.method === rule.method && rule.path.test(w.path)), `${rule.method} ${rule.path} has a role rule but no row in the Worker's ROUTES`);
  for (const w of worker) assert.ok(RULES.some((rule) => rule.method === w.method && rule.path.test(w.path)), `${w.method} ${w.path} is in the Worker's ROUTES but has no role rule`);
});

test("a path in no route is 404 before anyone is asked who they are, and changes nothing", async () => {
  const ctx = await twoAccounts();
  const before = state(ctx.w);
  for (const path of ["/portal/api/persons", "/portal/api/channels/not-a-ref", "/admin/channels/order/more", `/portal/api/accounts/${B}`, "/channel/garden"]) {
    for (const credential of [CREDENTIALS.owner, CREDENTIALS["test token"], { as: "bea@example.com" }]) {
      const r = await send(ctx.w, { path, method: "POST", body: { name: "x" } }, credential);
      assert.equal(await answer(r), "404 Not found\n", path);
    }
  }
  assert.deepEqual(state(ctx.w), before);
});

test("a Channel name both Accounts use means A's own Channel to A's Radio, and never B's", async () => {
  const ctx = await twoAccounts();
  const { w } = ctx;
  const bKitchen = w.register(B).create("kitchen", "bea@example.com");
  const [aObject, bObject] = [FIRST, B].map((id) => w.register(id).resolve("kitchen").object);
  assert.notEqual(aObject, bObject);
  w.transcripts.set(bObject, [{ who: 1, name: "Bea", spurt: 2, text: "secret in B's kitchen", at: 1000 }]);

  assert.equal(await w.join("kitchen"), aObject);
  const said = await send(w, CASES["POST /transcribe"].aimed({ name: "kitchen" })[0], CREDENTIALS["test token"]);
  assert.equal(said.status, 200);
  assert.deepEqual(w.channelCalls.filter((c) => c[0] === "transcript").map((c) => c[1]), [aObject]);
  const list = await (await send(w, { path: `/transcripts?channel=kitchen&before=${MAX}` }, CREDENTIALS["test token"])).json();
  assert.deepEqual(list.list.map((t) => t.text), ["Dinner's at six"]);
  // And A's Persons, aiming at B's kitchen by its reference, reach nothing.
  for (const kind of ["owner", "admin", "person", "service token"]) {
    const r = await send(w, { path: `/portal/api/channels/${bKitchen.ref}`, method: "PATCH", body: { name: "mine" } }, CREDENTIALS[kind]);
    assert.equal(r.status, kind === "person" ? 403 : 404, kind); // Pat has no role: refused at the role rule
  }
  assert.equal(w.register(B).resolve("kitchen").ref, bKitchen.ref);
});
