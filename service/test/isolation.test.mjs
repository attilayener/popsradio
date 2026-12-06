// The isolation suite between Accounts (#335, gate #289, spec #327 "Testing Decisions"). Two
// Accounts, A (the first, which the test token reaches) and B. With each kind of
// credential from A, every route aimed at B's Channels, Radios, Persons, Invites,
// Transcripts and record of changes is refused, answers exactly as it does for one that
// exists in no Account, and changes nothing in either Account.
//
// The routes come from the Worker's own table (ROUTES in src/index.ts), which is the only
// way a request reaches a route. A method of a route in the table without a case in
// CASES below fails this file, and so does a method a route answers that the table
// doesn't list. Routes for Persons and Invites get their cases as they're added.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, FIRST, TOKEN, signInToken } from "./accounts-world.mjs";
import { testRadio } from "./pair-radio.mjs";

const { ROUTES } = await import("../src/index.ts");
const { signIn } = await import("../src/sign-in.ts");
const { hashOf } = await import("../src/random.ts");

const B = "id(bea)";
const B_INVITE = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1";
const APPLICATION_ID = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const NEW_ACCOUNT_INVITE = "c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1";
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
 * Each kind of credential from Account A. `radio key` is a request signed with the key of
 * a Radio paired in A (#206): the directory has the key in A, and A's register knows it.
 */
const CREDENTIALS = {
  owner: { as: "chris@example.com" },
  admin: { as: "ada@example.com" },
  person: { as: "pat@example.com" },
  "service token": { as: "service:a-script.access" },
  "radio key": { radio: true },
  "test token": { token: TOKEN }, // TEMPORARY(hack day): reaches the first Account, A
};

/**
 * `radio` registers through POST /radio/pair, and `as` adds it in their Account through the
 * Portal, with `channels`: a Radio paired as a real one is. Its Radio ref.
 */
async function pairRadio(w, radio, as, name, channels) {
  const body = JSON.stringify({ alg: "Ed25519", model: "R1" });
  const url = new URL(await radio.signUrl("POST", "https://pops-api.chrisbarlow.nz/radio/pair", body));
  const waiting = await w.call(url.pathname + url.search, { method: "POST", rawBody: body, headers: { "Content-Type": "application/json" } });
  const { code } = await waiting.json();
  assert.match(code ?? "", /^[2-9A-Z]{6}$/, "the Radio waits with a Pairing code");
  if (as === null) return code;
  const added = await w.call("/portal/api/radios", { method: "POST", as, body: { code, name, channels } });
  assert.equal(added.status, 201, `${as} adds ${name}`);
  return (await added.json()).ref;
}

/**
 * Two Accounts, each with Channels (one archived), a paired Radio, Persons, Transcripts and a
 * record of changes. Bea's B is set up in the directory's storage, as no route makes
 * Accounts yet. B also has a Radio whose only Channel is archived, so it shows a Pairing
 * code again, and a Radio waits for an Admin in no Account.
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
  const kitchen = a.create("kitchen", "chris@example.com");

  dir.exec("INSERT INTO accounts (id, created) VALUES (?, 0)", B);
  dir.exec("INSERT INTO persons (who, account, role) VALUES ('bea@example.com', ?, 'owner')", B);
  const b = w.register(B);
  b.addPerson("bea@example.com", "owner");
  b.addPerson("bo@example.com", "admin");
  dir.exec("INSERT INTO persons (who, account, role) VALUES ('bo@example.com', ?, 'admin')", B);
  const garden = b.create("garden", "bea@example.com");
  const shed = b.create("shed", "bea@example.com");
  for (const c of [garden, shed]) w.transcripts.set(b.resolve(c.name).object, [{ who: 1, name: "Bea", spurt: 2, text: `secret in ${c.name}`, at: 1000 }]);
  w.transcripts.set(a.resolve("kitchen").object, [{ who: 1, name: "Pop", spurt: 1, text: "Dinner's at six", at: 1000 }]);

  // The Radios: A's, paired with its kitchen; B's two, one on each of B's Channels.
  w.aRadio = await testRadio();
  const aRadioRef = await pairRadio(w, w.aRadio, "chris@example.com", "Kitchen R1", [kitchen.ref]);
  const gardenRadio = await pairRadio(w, await testRadio(), "bea@example.com", "Garden R1", [garden.ref]);
  const shedRadio = await pairRadio(w, await testRadio(), "bea@example.com", "Shed R1", [shed.ref]);
  // B's Radio that Bo signed in on (#320): it follows Bo's Channels, every one in use as an Admin.
  w.bosPhone = await testRadio();
  const bosPhone = await signIn(w.env, { key: w.bosPhone.key, who: "bo@example.com", account: B, name: "Bo's phone", model: null });
  assert.equal(bosPhone.person, "bo@example.com", "Bo signs in on his phone");
  const waitingCode = await pairRadio(w, await testRadio(), null);
  b.setArchived(shed.ref, true, "bea@example.com");
  // The shed Radio, its only Channel archived, shows a code again on its next poll (RFC 0003): set here, as polling needs 2 s.
  const shedCode = "BCDFGH";
  w.stores.get(B).exec("UPDATE radios SET code = ?, expires = ? WHERE ref = ?", shedCode, Date.now() + 600000, shedRadio);
  assert.equal((await b.peekCode(shedCode)).name, "Shed R1");
  // B's pending Invite (#338), for Bex, with a Channel of B's.
  // An Application to the beta (#331), outside every Account.
  await w.env.DIRECTORY.get().apply(APPLICATION_ID, "withdraw-token-hash", { ...BETA_APPLICATION, turnstile: undefined, consent: undefined }, Date.now());
  await w.env.DIRECTORY.get().makeInvite({ id: B_INVITE, hash: "b-invite-token-hash", account: B, email: "bex@example.com", role: "none", channels: [garden.ref], by: "bea@example.com" }, Date.now());
  // An Invite to start a new Account (#333), in no Account: no Person in A or B may see it.
  await w.env.DIRECTORY.get().makeInvite({ id: NEW_ACCOUNT_INVITE, hash: "new-account-invite-hash", account: null, application: APPLICATION_ID, email: "newbie@example.com", role: "owner", channels: [], by: "steve@example.com" }, Date.now());

  return {
    w,
    a: { kitchen, refs: a.list().map((c) => c.ref), radio: aRadioRef },
    /** B's Channels as A might aim at them: by reference, and by name. */
    targets: [garden, shed].map((c) => ({ ref: c.ref, name: c.name })),
    /** B's Radios as A might aim at them: by reference, and by the code B's shed Radio shows; and a Radio in no Account. */
    radios: [
      { name: "Garden R1", ref: gardenRadio, code: shedCode },
      { name: "Shed R1", ref: shedRadio, code: shedCode },
      { name: "Bo's phone", ref: bosPhone.ref, code: shedCode },
    ],
    nowhereRadio: { name: "nowhere", ref: "fedcba9876543210fedcba9876543210", code: "ZZZZZZ" },
    /** A key waiting for an Admin, in no Account. */
    waitingCode,
    /** A Channel that is in no Account. */
    nowhere: { ref: "0123456789abcdef0123456789abcdef", name: "nowhere" },
    /** B's Persons as A might aim at them, by email, and a Person in no Account. */
    people: [{ who: "bea@example.com" }, { who: "bo@example.com" }],
    nobody: { who: "nobody@example.com" },
    /** B's Invites as A might aim at them, by id, and an Invite in no Account. */
    invites: [{ ref: B_INVITE, name: "B's Invite" }, { ref: NEW_ACCOUNT_INVITE, name: "an Invite to start a new Account" }],
    /** An Application to the beta (#332), outside every Account, as A might aim at it by its id, and one that doesn't exist. */
    applications: [{ ref: APPLICATION_ID, name: "an Application" }],
    noApplication: { ref: "fedcba9876543210fedcba9876543210" },
    noInvite: { ref: "fedcba9876543210fedcba9876543210" },
    /** B itself as A might aim at it, by its id (#342: a quota), and an Account that doesn't exist. */
    accounts: [{ ref: B, name: "B" }],
    noAccount: { ref: "id(nowhere)", name: "nowhere" },
    /** What only B has, none of which an answer to A may contain. */
    secrets: ["garden", "shed", "secret in", "bea@example.com", "bo@example.com", "bex@example.com", B_INVITE, "newbie@example.com", NEW_ACCOUNT_INVITE, garden.ref, shed.ref, B, gardenRadio, shedRadio, shedCode, "Garden R1", "Shed R1", bosPhone.ref, "Bo's phone", w.bosPhone.key],
  };
}

/** Everything A or B has, as the routes could change it. */
function state(w) {
  const account = (id) => {
    const r = w.register(id);
    return { list: r.list(), changes: r.changes(500), people: r.people(), region: r.region(), radios: r.listRadios(), push: r.pushTokens(), quota: r.quota(Date.now()), suspended: r.suspended(), deleting: r.deletion() };
  };
  const dir = w.directorySql();
  const table = (t) => dir.exec(`SELECT * FROM ${t} ORDER BY rowid`).toArray();
  return {
    A: account(FIRST),
    B: account(B),
    directory: { accounts: table("accounts"), persons: table("persons"), radio_keys: table("radio_keys"), invites: table("invites"), applications: table("applications"), beta_notes: table("beta_notes"), steward_record: table("steward_record") },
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
const radioOnly = (status, radioKey = status) => ({ owner: 401, admin: 401, person: 401, "service token": 401, "radio key": radioKey, "test token": status });
const localOnly = (status) => ({ owner: 404, admin: 404, person: 404, "service token": 404, "radio key": 404, "test token": status });
// By reference (RFC 0004) only a Radio's own key gets as far as the lookup: 404 for a reference
// not in its Account. The test token alone is a signature missing, 400; anyone else 401.
const byReference = { owner: 401, admin: 401, person: 401, "service token": 401, "radio key": 404, "test token": 400 };
const preflight = { owner: 204, admin: 204, person: 204, "service token": 204, "radio key": 204, "test token": 204 };

const channelRoutes = (base, refused) => ({
  [`GET ${base}/channels`]: { implicit: () => [{ path: `${base}/channels` }] },
  // With a region of its own (#414) too: still A's alone.
  [`POST ${base}/channels`]: { implicit: () => [{ path: `${base}/channels`, method: "POST", body: { name: "fresh" } }, { path: `${base}/channels`, method: "POST", body: { name: "fresh-west", region: "weur" } }] },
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
  // Moving a Channel to another region (#415): B's Channel, by its reference, can't be moved.
  [`PUT ${base}/channels/:ref/region`]: { aimed: (t) => [{ path: `${base}/channels/${t.ref}/region`, method: "PUT", body: { region: "weur" } }], refused: refused(404) },
  // A Channel's Members (#280): B's Channel, by its reference.
  [`GET ${base}/channels/:ref/members`]: { aimed: (t) => [{ path: `${base}/channels/${t.ref}/members` }], refused: refused(404) },
  [`GET ${base}/changes`]: { implicit: () => [{ path: `${base}/changes?limit=500` }] },
});

// A Radio's routes (#206). A Radio is aimed at by its ref, or by the Pairing code it shows.
// Adding one is aimed both ways: B's code with A's own Channel (404, no Radio waits with it
// in A), and a code waiting in no Account with B's Channel (400, no such Channel in A).
const radioRoutes = (base, refused) => ({
  [`GET ${base}/radios`]: { implicit: () => [{ path: `${base}/radios` }] },
  [`POST ${base}/radios`]: {
    on: "radios",
    aimed: (t, { a, waitingCode, targets, nowhere }) => [
      { path: `${base}/radios`, method: "POST", body: { code: t.code, name: "Mine", channels: [a.kitchen.ref] } },
      { path: `${base}/radios`, method: "POST", body: { code: waitingCode, name: "Mine", channels: [(t.name === "nowhere" ? nowhere : targets[0]).ref] } },
    ],
    refused: [refused(404), refused(400)],
  },
  [`GET ${base}/radios/code/:code`]: { on: "radios", aimed: (t) => [{ path: `${base}/radios/code/${t.code}` }], refused: refused(404) },
  [`DELETE ${base}/radios/:ref`]: { on: "radios", aimed: (t) => [{ path: `${base}/radios/${t.ref}`, method: "DELETE" }], refused: refused(404) },
  [`POST ${base}/radios/forget-waiting`]: { implicit: () => [{ path: `${base}/radios/forget-waiting`, method: "POST" }] },
  // An Admin's changes to a Radio (#280): B's Radio, with a name or A's own Channel.
  [`PATCH ${base}/radios/:ref`]: {
    on: "radios",
    aimed: (t, { a }) => [{ name: "Mine" }, { channels: [a.kitchen.ref] }].map((body) => ({ path: `${base}/radios/${t.ref}`, method: "PATCH", body })),
    refused: refused(404),
  },
  // Adding a Radio to a Channel or taking it off (#280): B's Radio on A's kitchen, and A's Radio on B's Channel.
  ...Object.fromEntries(
    ["PUT", "DELETE"].map((method) => [
      `${method} ${base}/channels/:ref/members/:radio`,
      {
        on: "radios",
        aimed: (t, { a, targets, nowhere }) => [
          { path: `${base}/channels/${a.kitchen.ref}/members/${t.ref}`, method },
          { path: `${base}/channels/${(t.name === "nowhere" ? nowhere : targets[0]).ref}/members/${a.radio}`, method },
        ],
        refused: refused(404),
      },
    ]),
  ),
});

/** An Application to the beta (#331), as the beta page sends it. */
const BETA_APPLICATION = {
  name: "Ann", email: "ann@example.com", country: "NZ", city: "Nelson", heard: "A friend", group: "family", size: 4, ages: "9 to 88",
  languages: "English", radios: ["browser"], wifi: "yes", hopes: "Gran hears us", feedback: true, call: true, consent: true, turnstile: "good",
};

/** No credential from A is a Steward: 404 for every one, as for a path in no route. */
const stewardOnly = { owner: 404, admin: 404, person: 404, "service token": 404, "radio key": 404, "test token": 404 };

// The Steward routes (#331): they name no Account. An Account's Owner is no Steward, so is 404 as for a path in no route.
// An Application (#332) is aimed at by its id: one that exists, or one that doesn't. On the
// Portal no credential from A is a Steward, so both are 404. TEMPORARY(hack day): on the
// local-only twin the test token is the Steward `local`, who reaches Applications (which are
// in no Account) by design; there it is aimed at one that doesn't exist, and B must stay as it is.
const applicationCases = (base, requests) =>
  base === "/admin/beta"
    ? { implicit: () => requests({ ref: "fedcba9876543210fedcba9876543210" }) }
    : { on: "applications", aimed: requests, refused: stewardOnly };
const stewardRoutes = (base) => ({
  [`GET ${base}/applications`]: { implicit: () => [{ path: `${base}/applications` }, { path: `${base}/applications?status=new&country=NZ` }] },
  [`GET ${base}/applications/:application`]: applicationCases(base, (t) => [{ path: `${base}/applications/${t.ref}` }]),
  [`PATCH ${base}/applications/:application`]: applicationCases(base, (t) => ["approved", "declined"].map((status) => ({ path: `${base}/applications/${t.ref}`, method: "PATCH", body: { status } }))),
  [`POST ${base}/applications/:application/notes`]: applicationCases(base, (t) => [{ path: `${base}/applications/${t.ref}/notes`, method: "POST", body: { text: "mine" } }]),
  // Inviting an applicant (#333): an Invite to start a new Account, in no Account, made, resent and revoked.
  [`POST ${base}/applications/:application/invite`]: applicationCases(base, (t) => [{ path: `${base}/applications/${t.ref}/invite`, method: "POST" }]),
  [`DELETE ${base}/applications/:application/invite`]: applicationCases(base, (t) => [{ path: `${base}/applications/${t.ref}/invite`, method: "DELETE" }]),
  [`POST ${base}/applications/:application/invite/resend`]: applicationCases(base, (t) => [{ path: `${base}/applications/${t.ref}/invite/resend`, method: "POST" }]),
  [`GET ${base}/record`]: { implicit: () => [{ path: `${base}/record` }] },
  // The Access group's sync (#490): counts and times only, of no Account.
  [`GET ${base}/access`]: { implicit: () => [{ path: `${base}/access` }] },
  // A Steward sets an Account's quota (#342). No credential of A's is a Steward; the local
  // Steward of /admin/beta (the test token) reaches the first Account only, so B is as an
  // Account that doesn't exist to it.
  [`PUT ${base}/accounts/:account/quota`]: {
    on: "accounts",
    aimed: (t) => [{ path: `${base}/accounts/${encodeURIComponent(t.ref)}/quota`, method: "PUT", body: { minutes: 0 } }],
    refused: { owner: 404, admin: 404, person: 404, "service token": 404, "radio key": 404, "test token": 404 },
  },
  // The Accounts view (#343). No credential of A's is a Steward, so the list is 404 on the
  // Portal; the local Steward lists the first Account only, so its answer holds nothing of
  // B's. Suspending or restoring B is as setting its quota: 404 to everyone.
  [`GET ${base}/accounts`]: { implicit: () => [{ path: `${base}/accounts` }] },
  ...Object.fromEntries(
    ["suspend", "restore"].map((what) => [
      `POST ${base}/accounts/:account/${what}`,
      {
        on: "accounts",
        aimed: (t) => [{ path: `${base}/accounts/${encodeURIComponent(t.ref)}/${what}`, method: "POST" }],
        refused: { owner: 404, admin: 404, person: 404, "service token": 404, "radio key": 404, "test token": 404 },
      },
    ]),
  ),
});

const deletionRoutes = (base) => ({
  [`POST ${base}/account/deletion`]: { implicit: () => [B, "nowhere", FIRST].map((confirm) => ({ path: `${base}/account/deletion`, method: "POST", body: { confirm } })) },
  [`DELETE ${base}/account/deletion`]: { implicit: () => [{ path: `${base}/account/deletion`, method: "DELETE" }] },
});

export const CASES = {
  "GET /": { implicit: () => [{ path: "/" }] },
  "HEAD /": { implicit: () => [{ path: "/", method: "HEAD" }] },
  "GET /channel/:channel/ws": { aimed: (t) => [{ path: `/channel/${t.name}/ws?name=Pop`, headers: UPGRADE }], refused: radioOnly(400) },
  // By name and by reference (#207). The seam is handed the body, which a Radio's signature covers.
  "POST /transcribe": {
    aimed: (t) => [`channel=${t.name}`, `ref=${t.ref}`].map((at) => ({ path: `/transcribe?${at}&who=1&spurt=1`, method: "POST", rawBody: wav(), headers: { "Content-Type": "audio/wav" } })),
    refused: [radioOnly(400), byReference],
  },
  "OPTIONS /transcribe": { aimed: (t) => [{ path: `/transcribe?channel=${t.name}&who=1&spurt=1`, method: "OPTIONS" }], refused: preflight },
  "GET /transcripts": { aimed: (t) => [`channel=${t.name}`, `ref=${t.ref}`].map((at) => ({ path: `/transcripts?${at}&before=${MAX}` })), refused: [radioOnly(400), byReference] },
  "OPTIONS /transcripts": { aimed: (t) => [{ path: `/transcripts?channel=${t.name}&before=${MAX}`, method: "OPTIONS" }], refused: preflight },
  // A Radio registering names nothing: as A's Radio it hears about A's Radio only (or is told to poll less often).
  "POST /radio/pair": { implicit: () => [{ path: "/radio/pair", method: "POST", body: { alg: "Ed25519" } }] },
  "OPTIONS /radio/pair": { implicit: () => [{ path: "/radio/pair", method: "OPTIONS" }] },
  // A paired Radio's Channel list names nothing (#207): as A's Radio it lists A's Channels only.
  "GET /radio/channels": { implicit: () => [{ path: "/radio/channels" }] },
  // talk.html lists from the site (#284): the preflight names nothing.
  "OPTIONS /radio/channels": { implicit: () => [{ path: "/radio/channels", method: "OPTIONS" }] },
  // A Push token for B's Channel (#312): the ref is checked against A's Radio's own list, so it is as one in no Account.
  "POST /radio/push": { aimed: (t) => [{ path: "/radio/push", method: "POST", body: { kind: "apns-ptt", token: "ab".repeat(32), env: "production", ref: t.ref } }], refused: byReference },
  "OPTIONS /radio/push": { implicit: () => [{ path: "/radio/push", method: "OPTIONS" }] },
  // Signing in (#321) naming B, with no sign-in token: none of A's credentials is one (a
  // Portal token is refused for the sign-in app's audience), so B and an Account that doesn't
  // exist answer alike. Unsigned is 400 before the token is looked at. The sign-in token's own
  // isolation is the test after these.
  "POST /radio/sign-in": {
    on: "accounts",
    aimed: (t) => [{ path: "/radio/sign-in", method: "POST", body: { alg: "Ed25519", model: "browser", account: t.ref } }],
    refused: { owner: 400, admin: 400, person: 400, "service token": 400, "radio key": 401, "test token": 400 },
  },
  // A browser's visit is sent back to talk.html, naming nothing.
  "GET /radio/sign-in": { implicit: () => [{ path: "/radio/sign-in" }] },
  "HEAD /radio/sign-in": { implicit: () => [{ path: "/radio/sign-in", method: "HEAD" }] },
  // Signing out names nothing: A's Radio, paired by code, follows no one, so is 409 and stays.
  "POST /radio/sign-out": { implicit: () => [{ path: "/radio/sign-out", method: "POST", body: {} }] },
  "OPTIONS /radio/sign-out": { implicit: () => [{ path: "/radio/sign-out", method: "OPTIONS" }] },
  // Joining by reference (#207): B's reference is looked up in A only, so it is as one in no Account.
  "GET /ref/:reference/ws": { aimed: (t) => [{ path: `/ref/${t.ref}/ws`, headers: UPGRADE }], refused: byReference },
  ...channelRoutes("/admin", localOnly),
  ...channelRoutes("/portal/api", portalOnly),
  ...radioRoutes("/admin", localOnly),
  ...radioRoutes("/portal/api", portalOnly),
  "GET /portal/api/accounts": { implicit: () => [{ path: "/portal/api/accounts" }] },
  "GET /portal/api/people": { implicit: () => [{ path: "/portal/api/people" }] },
  // Only an Owner gets past the role rule, to find no such Person in A; Ada and Pat are 403 at it.
  "PATCH /portal/api/people/:who": {
    on: "people",
    aimed: (t) => ["owner", "admin", "none"].map((role) => ({ path: `/portal/api/people/${encodeURIComponent(t.who)}`, method: "PATCH", body: { role } })),
    refused: { ...portalOnly(404), admin: 403 },
  },
  // Removing someone else (#339): B's Persons are no Person in A, 404; Pat has no role, so is 403 first.
  "DELETE /portal/api/people/:who": { on: "people", aimed: (t) => [{ path: `/portal/api/people/${encodeURIComponent(t.who)}`, method: "DELETE" }], refused: portalOnly(404) },
  // Linking a Radio to a Person (#340): B's Radio, to one of A's own Persons, is no Radio in A.
  "PUT /portal/api/radios/:ref/person": {
    on: "radios",
    aimed: (t) => [{ path: `/portal/api/radios/${t.ref}/person`, method: "PUT", body: { who: "pat@example.com", confirm: true } }],
    refused: portalOnly(404),
  },
  "DELETE /portal/api/radios/:ref/person": { on: "radios", aimed: (t) => [{ path: `/portal/api/radios/${t.ref}/person`, method: "DELETE" }], refused: portalOnly(404) },
  // Setting a Person's Channels (#340): B's Persons are no Person in A, even with A's own Channel.
  "PUT /portal/api/people/:who/channels": {
    on: "people",
    aimed: (t, { a }) => [{ path: `/portal/api/people/${encodeURIComponent(t.who)}/channels`, method: "PUT", body: { channels: [a.kitchen.ref] } }],
    refused: portalOnly(404),
  },
  // My Channels (#339) names nothing: the credential's own role, Channels and Radios in A.
  "GET /portal/api/me": { implicit: () => [{ path: "/portal/api/me" }] },
  // Today's use of the quota (#342) names nothing: the credential's own Account's.
  "GET /portal/api/quota": { implicit: () => [{ path: "/portal/api/quota" }] },
  // Deleting the Account (#345) names none: the credential's own. B's id, typed as the
  // confirmation, is no confirmation for A; A's own starts deleting A, and only A. Only an
  // Owner gets past the role rule.
  ...deletionRoutes("/portal/api"),
  ...deletionRoutes("/admin"),
  // The Account's region (#344) names nothing: the credential's own Account's. Changing it changes A's only.
  "GET /portal/api/region": { implicit: () => [{ path: "/portal/api/region" }] },
  "PUT /portal/api/region": { implicit: () => [{ path: "/portal/api/region", method: "PUT", body: { region: "weur" } }, { path: "/portal/api/region", method: "PUT", body: { region: "eeur" } }] },
  // Whether its people can sign in yet (#491) names nothing: A's Persons and Invites only. Its retry is the directory's sync, which no Account owns.
  "GET /portal/api/sign-in": { implicit: () => [{ path: "/portal/api/sign-in" }] },
  "POST /portal/api/sign-in/retry": { implicit: () => [{ path: "/portal/api/sign-in/retry", method: "POST" }] },
  // Signing out a Radio (#339): B's Radio is no Radio of anyone's in A. Every role gets as far as that.
  "DELETE /portal/api/me/radios/:ref": { on: "radios", aimed: (t) => [{ path: `/portal/api/me/radios/${t.ref}`, method: "DELETE" }], refused: { ...portalOnly(404), person: 404 } },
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
  // Opening an Invite's link (#333) names no Account either, and changes nothing: B's Invite's id is no token.
  "POST /portal/api/invites/open": {
    on: "invites",
    aimed: (t) => [{ path: "/portal/api/invites/open", method: "POST", body: { token: t.ref } }],
    refused: { ...portalOnly(404), person: 404 },
  },
  // The beta (#331) names no Account. Applying is open to anyone, and keeps the Application
  // outside every Account; the Steward routes are 404 to everyone here, as none is a Steward.
  "GET /beta/turnstile": { implicit: () => [{ path: "/beta/turnstile" }] },
  "OPTIONS /beta/turnstile": { implicit: () => [{ path: "/beta/turnstile", method: "OPTIONS" }] },
  "POST /beta/apply": { implicit: () => [{ path: "/beta/apply", method: "POST", body: BETA_APPLICATION }] },
  "OPTIONS /beta/apply": { implicit: () => [{ path: "/beta/apply", method: "OPTIONS" }] },
  // Withdrawing (#332) by a link's token: a wrong one, which changes nothing.
  "POST /beta/withdraw": { implicit: () => [{ path: "/beta/withdraw", method: "POST", body: { token: "not-a-withdraw-token" } }] },
  "OPTIONS /beta/withdraw": { implicit: () => [{ path: "/beta/withdraw", method: "OPTIONS" }] },
  ...stewardRoutes("/portal/api/beta"),
  ...stewardRoutes("/admin/beta"),
};

/** `${method} ${path}` for every method of every route in `routes` that `cases` has no case for. */
export function missingCases(routes, cases) {
  return routes.flatMap((r) => r.methods.map((m) => `${m} ${r.path}`)).filter((k) => !(k in cases));
}

/**
 * A's request `req` as `credential`, and an attempt to steer it to B: `account=` in the
 * query. A Radio key signs it, as A's paired Radio, over its query and body.
 */
async function send(w, req, credential) {
  const url = new URL(req.path, "https://pops-api.chrisbarlow.nz");
  url.searchParams.set("account", B);
  let path = url.pathname + url.search;
  if (credential.radio) {
    const body = req.rawBody ? req.rawBody.toString("utf8") : req.body !== undefined ? JSON.stringify(req.body) : "";
    const signed = new URL(await w.aRadio.signUrl(req.method ?? "GET", url.href, body, { query: url.search.slice(1) }));
    path = signed.pathname + signed.search;
  }
  return w.call(path, { ...req, as: credential.as, token: credential.token });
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
        const [targets, nowhere] = {
          people: [ctx.people, ctx.nobody],
          invites: [ctx.invites, ctx.noInvite],
          radios: [ctx.radios, ctx.nowhereRadio],
          applications: [ctx.applications, ctx.noApplication],
          accounts: [ctx.accounts, ctx.noAccount],
        }[c.on] ?? [ctx.targets, ctx.nowhere];
        for (const target of targets) {
          target.name ??= target.who;
          for (const [i, req] of c.aimed(target, ctx).entries()) {
            const atB = await answer(await send(w, req, credential));
            assert.deepEqual(state(w), before, `${route} #${i} at B's ${target.name} changed something`);
            const atNowhere = await answer(await send(w, c.aimed(nowhere, ctx)[i], credential));
            assert.deepEqual(state(w), before, `${route} #${i} at a Channel in no Account changed something`);
            assert.equal(atB, atNowhere, `${route} #${i}: B's ${target.name} answers as one in no Account does`);
            const want = Array.isArray(c.refused) ? c.refused[i][kind] : c.refused[kind];
            assert.equal(Number(atB.slice(0, 3)), want, `${route} #${i} at B's ${target.name}: ${atB}`);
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
  if (path.startsWith("/portal/")) return { credential: { as: "bea@example.com" }, ref: ctx.targets[0].ref, name: ctx.targets[0].name, radio: ctx.radios[0].ref };
  return { credential: { token: TOKEN }, ref: ctx.a.kitchen.ref, name: "kitchen", radio: ctx.a.radio };
}

for (const route of ROUTES) {
  test(`${route.path} refuses every method the table doesn't list for it`, async () => {
    for (const method of METHODS.filter((m) => !route.methods.includes(m))) {
      const ctx = await twoAccounts();
      const { credential, ref, name, radio } = owned(route.path, ctx);
      const path = route.path.replace(":reference", ref).replace(":ref", ref).replace(":radio", radio).replace(":channel", name).replace(":who", encodeURIComponent(credential.as ?? "x")).replace(":invite", B_INVITE).replace(":code", "BCDFGH").replace(":application", APPLICATION_ID);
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
const NO_ACCOUNT = ["/portal/api/accounts", "/portal/api/invites/accept", "/portal/api/invites/open"];
/** The Steward's routes (#331): no Account, and no role rule; only a Steward reaches them. */
const isSteward = (path) => /^\/(portal\/api|admin)\/beta\//.test(path);

test("A's Persons naming B in the Pops-Account header get 404 No such Account on every Portal route, and nothing changes", async () => {
  const ctx = await twoAccounts();
  const before = state(ctx.w);
  const sample = { ":ref": ctx.targets[0].ref, ":radio": ctx.radios[0].ref, ":who": encodeURIComponent("bea@example.com"), ":invite": B_INVITE, ":code": ctx.radios[0].code, ":application": APPLICATION_ID, ":account": encodeURIComponent(B) };
  for (const route of ROUTES.filter((r) => r.path.startsWith("/portal/api/"))) {
    const path = route.path.replace(/:\w+/g, (p) => sample[p]);
    for (const method of route.methods) {
      for (const kind of ["owner", "admin", "person", "service token"]) {
        const body = { name: "mine", role: "owner", refs: [ctx.targets[0].ref], who: "nan@example.com", email: "nan@example.com", token: B_INVITE, code: ctx.waitingCode, channels: [ctx.targets[0].ref] };
        const req = { method, headers: { "Pops-Account": B }, ...(method !== "GET" && { body }) };
        const r = await ctx.w.call(path, { ...req, as: CREDENTIALS[kind].as });
        const text = await r.text();
        if (isSteward(route.path)) {
          assert.equal(`${r.status} ${text}`, "404 Not found\n", `${method} ${route.path} as ${kind}: no Steward`);
        } else if (NO_ACCOUNT.includes(route.path)) {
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
  const sample = { ":ref": "0123456789abcdef0123456789abcdef", ":radio": "fedcba9876543210fedcba9876543210", ":invite": "0123456789abcdef0123456789abcdef", ":who": "pat%40example.com", ":code": "BCDFGH" };
  const worker = ROUTES.filter((r) => r.path.startsWith("/portal/api/") && !NO_ACCOUNT.includes(r.path) && !isSteward(r.path)) // these name no Account, so have no role rule
    .flatMap((r) => r.methods.map((m) => ({ method: m, path: r.path.replace("/portal/api", "").replace(/:\w+/g, (p) => sample[p]) })));
  for (const rule of RULES) assert.ok(worker.some((w) => w.method === rule.method && rule.path.test(w.path)), `${rule.method} ${rule.path} has a role rule but no row in the Worker's ROUTES`);
  for (const w of worker) assert.ok(RULES.some((rule) => rule.method === w.method && rule.path.test(w.path)), `${w.method} ${w.path} is in the Worker's ROUTES but has no role rule`);
});

test("the Worker's table and beta.ts's Steward table list the same Steward routes, at /portal/api/beta and /admin/beta", async () => {
  const { STEWARD_ROUTES, stewardApi } = await import("../src/beta.ts");
  for (const base of ["/portal/api/beta", "/admin/beta"]) {
    const worker = ROUTES.filter((r) => r.path.startsWith(`${base}/`)).flatMap((r) => r.methods.map((m) => ({ method: m, path: r.path.slice(base.length).replace(":application", APPLICATION_ID) })));
    for (const w of worker) assert.ok(STEWARD_ROUTES.some((s) => s.method === w.method && s.path.test(w.path)), `${w.method} ${base}${w.path} has no Steward route`);
    for (const s of STEWARD_ROUTES) assert.ok(worker.some((w) => w.method === s.method && s.path.test(w.path)), `${s.method} ${s.path} has no row under ${base}`);
  }
  for (const r of ROUTES) assert.equal(r.handle === stewardApi, isSteward(r.path), `${r.path}: Steward routes, and only they, reach stewardApi`);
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
  // A's paired Radio, by its own key, joins A's kitchen, and B's garden is as a Channel in no Account to it.
  const joins = w.channelCalls.length;
  const own = await send(w, { path: "/channel/kitchen/ws?name=Pop", headers: UPGRADE }, CREDENTIALS["radio key"]);
  assert.equal(await own.text(), `joined ${aObject}`);
  assert.deepEqual(w.channelCalls.slice(joins).map((c) => c[1]), [aObject]);
  for (const channel of ["garden", "nowhere"]) {
    const r = await send(w, { path: `/channel/${channel}/ws?name=Pop`, headers: UPGRADE }, CREDENTIALS["radio key"]);
    assert.equal(await answer(r), "400 No such Channel\n", channel);
  }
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

test("signing a Radio in (#320) reaches only an Account the Person is in, and never moves a key between Accounts", async () => {
  const ctx = await twoAccounts();
  const { w } = ctx;
  const before = state(w);
  const fresh = (await testRadio()).key;
  const tries = [
    [{ key: fresh, who: "pat@example.com", account: B }, "no person"], // A's Pat, into B
    [{ key: fresh, who: "bea@example.com", account: FIRST }, "no person"], // B's Owner, into A
    [{ key: w.bosPhone.key, who: "pat@example.com", account: FIRST }, "in an Account"], // B's signed-in Radio, into A
    [{ key: w.aRadio.key, who: "bea@example.com", account: B }, "in an Account"], // A's paired Radio, into B
  ];
  for (const [s, want] of tries) assert.equal(await signIn(w.env, { name: "Mine", model: null, ...s }), want, JSON.stringify(s));
  assert.deepEqual(state(w), before, "nothing changed");
  // B's signed-in Radio lists B's Channels only, and A's kitchen by reference is as one in no Account.
  const call = async (path, headers = {}) => {
    const u = new URL(await w.bosPhone.signUrl("GET", `https://pops-api.chrisbarlow.nz${path}`));
    return w.call(u.pathname + u.search, { headers });
  };
  const list = await (await call("/radio/channels")).json();
  assert.deepEqual(list.list.map((c) => c.name), ["garden"]);
  assert.equal((await call(`/ref/${ctx.a.kitchen.ref}/ws`, UPGRADE)).status, 404);
});

test("POST /radio/sign-in (#321) with A's Persons' sign-in tokens: B is as an Account that doesn't exist, no key moves, nothing of B's is told", async (t) => {
  const ctx = await twoAccounts();
  const { w } = ctx;
  const before = state(w);
  // Each try is 2 s after the last, past the limit of one sign-in a key every 2 seconds.
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + ahead;
  t.after(() => void (Date.now = real));
  /** `radio` signs in carrying `who`'s sign-in token, with `body`. */
  const send = async (radio, who, body) => {
    ahead += 2001;
    const text = JSON.stringify({ alg: "Ed25519", model: "browser", ...body });
    const u = new URL(await radio.signUrl("POST", "https://popsradio.chrisbarlow.nz/radio/sign-in", text));
    const r = await w.call(u.pathname + u.search, { method: "POST", rawBody: text, headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": await signInToken(who) } });
    return `${r.status} ${await r.text()}`;
  };
  const tries = [
    // A's Pat names B, and an Account that doesn't exist: the same answer.
    [await testRadio(), "pat@example.com", { account: B }, '404 {"error":"No such Account"}'],
    [await testRadio(), "pat@example.com", { account: "id(nowhere)" }, '404 {"error":"No such Account"}'],
    // B's signed-in Radio's key and B's paired Radio's key, into A: as A's own paired key.
    [w.bosPhone, "pat@example.com", {}, '409 {"error":"Already paired"}'],
    [w.aRadio, "pat@example.com", {}, '409 {"error":"Already paired"}'],
    // B's Owner can't take A's paired Radio's key into B.
    [w.aRadio, "bea@example.com", {}, '409 {"error":"Already paired"}'],
  ];
  for (const [radio, who, body, want] of tries) {
    const got = await send(radio, who, body);
    assert.equal(got, want, `${who} ${JSON.stringify(body)}`);
    for (const s of ctx.secrets) assert.ok(!got.toLowerCase().includes(s.toLowerCase()), `answered with B's ${s}`);
  }
  assert.deepEqual(state(w), before, "nothing changed");

  // Pat signs in, in A only: the answer names A, never B.
  const got = await send(await testRadio(), "pat@example.com", { name: "Pat's laptop" });
  assert.match(got, /^200 /);
  assert.equal(JSON.parse(got.slice(4)).account.id, FIRST);
  for (const s of ctx.secrets) assert.ok(!got.toLowerCase().includes(s.toLowerCase()), `answered with B's ${s}`);
  assert.deepEqual(state(w).B, before.B, "B unchanged");
});

/**
 * B closed (#447, RFC 0008): a Steward suspends it. Its Channels' objects are told, and no
 * one else's; A's Radio lists, joins and is transcribed as before; and every request A
 * aims at B's things, with every credential, answers exactly as it did while B was open.
 * So B's 423 `Account closed` says nothing to a key not in B.
 */
test("with B closed, A's Radios and connections are unchanged, and B's 423 says nothing to a key not in B", async (t) => {
  const ctx = await twoAccounts();
  const { w } = ctx;
  w.env.STEWARDS = "stew@example.com";
  // Each list is a second after the last, past its limit of one a second.
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + ahead;
  t.after(() => void (Date.now = real));
  /** Every aimed case's answer to every credential, at B's things and at things in no Account. */
  const aimedAnswers = async () => {
    const got = {};
    for (const [route, c] of Object.entries(CASES)) {
      if (!c.aimed) continue;
      const [targets, nowhere] = { people: [ctx.people, ctx.nobody], invites: [ctx.invites, ctx.noInvite], radios: [ctx.radios, ctx.nowhereRadio], applications: [ctx.applications, ctx.noApplication], accounts: [ctx.accounts, ctx.noAccount] }[c.on] ?? [ctx.targets, ctx.nowhere];
      for (const [kind, credential] of Object.entries(CREDENTIALS)) {
        for (const target of [...targets, nowhere]) {
          for (const [i, req] of c.aimed(target, ctx).entries()) got[`${route} #${i} ${kind} at ${target.name ?? target.who}`] = await answer(await send(w, req, credential));
        }
      }
    }
    return got;
  };
  /** A's own Radio, by its key and by the test token: its list, a join by reference and by name, and a Turn. */
  const aOwn = async () => {
    const radio = CREDENTIALS["radio key"];
    ahead += 1001;
    return [
      (await send(w, { path: "/radio/channels" }, radio)).status,
      await answer(await send(w, { path: `/ref/${ctx.a.kitchen.ref}/ws`, headers: UPGRADE }, radio)),
      await answer(await send(w, { path: "/channel/kitchen/ws?name=Pop", headers: UPGRADE }, CREDENTIALS["test token"])),
      (await send(w, { path: "/transcribe", method: "POST", rawBody: wav(), headers: { "Content-Type": "audio/wav" } }, CREDENTIALS["test token"])).status,
    ];
  };
  const open = { aimed: await aimedAnswers(), own: await aOwn() };
  assert.deepEqual(open.own.map((a) => String(a).slice(0, 3)), ["200", "200", "200", "200"]);

  const calls = w.channelCalls.length;
  const suspended = await w.call(`/portal/api/beta/accounts/${encodeURIComponent(B)}/suspend`, { method: "POST", as: "stew@example.com" });
  assert.equal(suspended.status, 200);
  assert.equal(w.register(B).closed(), true);
  // B's Channels' objects are each told it is closed, and A's none.
  assert.deepEqual(w.channelCalls.slice(calls), w.register(B).channelObjects().map((object) => ["suspend", object, true]));

  const before = state(w);
  const closed = { aimed: await aimedAnswers(), own: await aOwn() };
  assert.deepEqual(closed.own, open.own, "A's Radio as before");
  assert.deepEqual(closed.aimed, open.aimed, "every request A aims at B answers as while B was open");
  for (const [what, got] of Object.entries(closed.aimed)) assert.doesNotMatch(got, /^423|Account closed/, what);
  assert.deepEqual(state(w).B, before.B, "B unchanged");
});

/**
 * A third Account, C, started the only way a new Account starts (#336): an Invite to start
 * a new Account, accepted. Its Owner, Cat, sees nothing of A or B on any Portal route:
 * aimed at their things, every answer is as for things in no Account and changes nothing;
 * naming A or B in the Pops-Account header is 404; and what C's own routes answer holds
 * nothing of A's or B's.
 */
test("a third Account, started from an Invite, sees nothing of A or B, and changes nothing of theirs", async () => {
  const ctx = await twoAccounts();
  const { w } = ctx;
  const CAT = { as: "cat@example.com" };
  const token = "a-new-account-invite-token-for-cat";
  await w.env.DIRECTORY.get().makeInvite({ id: "d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1", hash: await hashOf(token), account: null, email: CAT.as, role: "owner", channels: [], by: "steve@example.com" }, Date.now());
  const started = await w.call("/portal/api/invites/accept", { method: "POST", as: CAT.as, body: { token, name: "Cat's lot", region: "weur" } });
  assert.equal(started.status, 201);
  const C = (await started.json()).account;
  assert.ok(![FIRST, B].includes(C), "C is a new Account");
  assert.equal(w.hints.get(C), "weur", "C's register is made in its region");
  assert.equal((await w.call("/portal/api/channels", { method: "POST", as: CAT.as, body: { name: "patio" } })).status, 201, "C has a Channel of its own");

  // What only A or B has.
  const secrets = [...ctx.secrets, "kitchen", ctx.a.kitchen.ref, ctx.a.radio, "chris@example.com", "ada@example.com", "pat@example.com", "Dinner's at six", "Kitchen R1", FIRST];
  const portal = Object.entries(CASES).filter(([route]) => route.split(" ")[1].startsWith("/portal/api/") && !isSteward(route.split(" ")[1]));
  for (const [route, c] of portal) {
    const before = state(w);
    if (c.aimed) {
      const [targets, nowhere] = { people: [ctx.people, ctx.nobody], invites: [ctx.invites, ctx.noInvite], radios: [ctx.radios, ctx.nowhereRadio] }[c.on] ?? [ctx.targets, ctx.nowhere];
      // A's things as well as B's: to C, both are another Account's.
      const theirs = { people: [{ who: "chris@example.com" }, { who: "pat@example.com" }], radios: [{ name: "Kitchen R1", ref: ctx.a.radio, code: "ZZZZZZ" }], invites: [] }[c.on] ?? [{ ref: ctx.a.kitchen.ref, name: "kitchen" }];
      for (const target of [...targets, ...theirs]) {
        target.name ??= target.who;
        for (const [i, req] of c.aimed(target, ctx).entries()) {
          const atThem = await answer(await w.call(req.path, { ...req, ...CAT }));
          const there = c.aimed(nowhere, ctx)[i];
          const atNowhere = await answer(await w.call(there.path, { ...there, ...CAT }));
          assert.equal(atThem, atNowhere, `${route} #${i} at ${target.name}: as for one in no Account`);
        }
      }
      assert.deepEqual(state(w), before, `${route} aimed at A or B changed something`);
    } else {
      for (const req of c.implicit(ctx)) {
        const r = await w.call(req.path, { ...req, ...CAT });
        const text = await r.text();
        for (const s of secrets) assert.ok(!text.toLowerCase().includes(s.toLowerCase()), `${route} answered C's Owner with ${s}: ${text}`);
        if (NO_ACCOUNT.includes(req.path)) continue;
        for (const other of [FIRST, B]) {
          const named = await w.call(req.path, { ...req, ...CAT, headers: { ...req.headers, "Pops-Account": other } });
          assert.equal(named.status, 404, `${route} naming ${other}`);
        }
      }
      const after = state(w);
      assert.deepEqual([after.A, after.B], [before.A, before.B], `${route} changed A or B`);
    }
  }
});

/**
 * The Access group (#490): one Account's actions never drop another Account's people. A's
 * Owner removes A's people, one of whom (Bo) is in B too, aims at B's people and Invite,
 * and starts deleting A; every one of B's people, and B's pending Invite, stays in the group.
 */
test("the Access group: A's actions never drop B's people, nor one in both Accounts", async () => {
  const ctx = await twoAccounts();
  const { w } = ctx;
  const group = { held: [], async emails() { return [...group.held]; }, async setEmails(e) { group.held = [...e]; } };
  w.env.ACCESS_GROUP = group;
  const dir = w.env.DIRECTORY.get();
  const settle = async () => {
    w.clock.ahead += 10_000;
    await dir.alarm();
  };
  const OWNER = { as: "chris@example.com" };
  // Bo is in A too.
  assert.equal((await w.call("/portal/api/people", { ...OWNER, method: "POST", body: { who: "bo@example.com", role: "none", channels: [] } })).status, 201);
  await settle();
  const B_PEOPLE = ["bea@example.com", "bo@example.com", "bex@example.com"];
  for (const e of B_PEOPLE) assert.ok(group.held.includes(e), `${e} in at the start`);

  for (const who of ["pat@example.com", "bo@example.com", "bea@example.com"]) await w.call(`/portal/api/people/${encodeURIComponent(who)}`, { ...OWNER, method: "DELETE" });
  await w.call(`/portal/api/invites/${B_INVITE}`, { ...OWNER, method: "DELETE" });
  await w.call(`/portal/api/people/${encodeURIComponent("ada@example.com")}`, { as: "ada@example.com", method: "DELETE" });
  await w.call("/portal/api/account/deletion", { ...OWNER, method: "POST", body: { confirm: FIRST } });
  await settle();
  assert.ok(!group.held.includes("pat@example.com") && !group.held.includes("ada@example.com"), "A's people A removed are out");
  for (const e of B_PEOPLE) assert.ok(group.held.includes(e), `${e} of B's stays in`);
});
