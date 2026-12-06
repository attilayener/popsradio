// A Radio signs in for a Person, and out again (#321, docs/protocol.md "Signing In",
// "Signing Out", "Following a Person"): POST /radio/sign-in and POST /radio/sign-out
// through the real Worker, directory and Accounts, with real Channel objects
// (paired-world.mjs). Each Radio signs with its own key; the Person's sign-in is an Access
// token for the sign-in app's audience, signed here as Access signs one.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { world, clock, B, FIRST, WS } from "./paired-world.mjs";
import { testRadio } from "./pair-radio.mjs";
import { signInToken, accessToken } from "./accounts-world.mjs";

const OWNER = "chris@example.com";
const ADA = "ada@example.com";
const PAT = "pat@example.com";
const SITE = "https://popsradio.chrisbarlow.nz";
const strip = (es) => es.map(({ at, ...e }) => e);
const names = async (r) => (await r.json()).list.map((c) => c.name);
const other = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);

let time;
afterEach(() => time?.restore());

/** The first Account with Ada (an Admin) and Pat (no role, on kitchen); Pat is in Bea's B too, on garden. */
async function setUp() {
  time = clock();
  const w = await world();
  w.register(B); // its register, made
  w.stores.get(B).exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('name', 'The Bea Hive')");
  const kitchen = await w.make("kitchen");
  const hall = await w.make("hall");
  const garden = await w.make("garden", B);
  await w.seat(ADA, FIRST, "admin");
  const portal = async (path, method = "GET", body, as = OWNER, account = FIRST) => {
    const r = await w.call(`/portal/api${path}`, { method, body, as, headers: { "Pops-Account": account } });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  assert.equal((await portal("/people", "POST", { who: PAT, role: "none", channels: [kitchen.ref] })).status, 201);

  /**
   * `radio` asks POST /radio/sign-in with `body`, carrying `token` (a sign-in token for Pat
   * unless given; null for none) and `headers`. The answer's status, JSON and headers.
   */
  const signIn = async (radio, { body = { alg: "Ed25519", model: "browser" }, token, headers = {}, raw } = {}) => {
    time.tick(2001); // past the 2 s a key waits between sign-ins
    const text = raw ?? JSON.stringify(body);
    const url = new URL(await radio.signUrl("POST", `${SITE}/radio/sign-in`, text));
    const jwt = token === undefined ? await signInToken(PAT) : token;
    const h = { "Content-Type": "application/json", ...(jwt !== null && { "Cf-Access-Jwt-Assertion": jwt }), ...headers };
    const r = await w.call(url.pathname + url.search, { method: "POST", rawBody: text, headers: h });
    return { status: r.status, body: await r.json().catch(() => null), headers: r.headers, url };
  };
  const signOut = async (radio, body = "{}") => {
    const r = await w.signer(radio)("/radio/sign-out", { method: "POST", rawBody: body, headers: { "Content-Type": "application/json" } });
    return { status: r.status, body: await r.json() };
  };
  const list = async (radio) => {
    time.tick();
    return w.signer(radio)("/radio/channels");
  };
  const join = async (c, radio, account = FIRST) => {
    const r = await w.signer(radio)(`/ref/${c.ref}/ws`, { headers: WS });
    assert.equal(r.status, 101, `joins ${c.name}`);
    return w.object(c.name, account).sockets.at(-1);
  };
  const entries = (account = FIRST) => w.register(account).changes(500).reverse();
  const keys = () => w.directorySql().exec("SELECT * FROM radio_keys ORDER BY rowid").toArray();
  /** Everything a sign-in could write. */
  const state = async () => ({ a: entries().length, b: entries(B).length, keys: keys(), radios: (await portal("/radios")).body.list, waiting: w.directorySql().exec("SELECT * FROM radios ORDER BY rowid").toArray() });
  return { w, kitchen, hall, garden, portal, signIn, signOut, list, join, entries, state };
}

test("a new key signs in for Pat: signed-in, Pat's Channels by reference, one entry; again, the same answer and nothing written", async () => {
  const s = await setUp();
  const n = s.entries().length;
  const radio = await testRadio();
  const r = await s.signIn(radio, { body: { alg: "Ed25519", model: "browser", name: "Pat's laptop" }, headers: { Origin: SITE } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { state: "signed-in", radio: "Pat's laptop", person: PAT, account: { id: FIRST, name: FIRST } });
  assert.ok(r.headers.get("Date"), "a Date header, as every /radio/ answer");
  assert.deepEqual([...r.headers.keys()].filter((h) => h.startsWith("access-control-")), [], "no CORS");

  const listed = await s.list(radio);
  assert.equal(listed.status, 200);
  assert.deepEqual(await names(listed), ["kitchen"]);
  await s.join(s.kitchen, radio);

  const ref = (await s.portal("/radios")).body.list.find((x) => x.name === "Pat's laptop").ref;
  assert.deepEqual(strip(s.entries().slice(n)), [{ admin: PAT, action: "signed in Radio", ref, name: "Pat's laptop", person: PAT }]);

  const before = await s.state();
  const again = await s.signIn(radio, { body: { alg: "Ed25519", model: "browser", name: "Another" } });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, r.body);
  assert.deepEqual(await s.state(), before);
});

test("without a name, the service names it from the model, never the email; a named Account gives its name", async () => {
  const s = await setUp();
  const one = await s.signIn(await testRadio(), { body: { alg: "Ed25519", model: "iPhone" } });
  const two = await s.signIn(await testRadio(), { body: { alg: "Ed25519", model: "iPhone" } });
  const plain = await s.signIn(await testRadio(), { body: { alg: "Ed25519" } });
  assert.deepEqual([one.body.radio, two.body.radio, plain.body.radio], ["iPhone", "iPhone 2", "Radio"]);
  for (const r of [one, two, plain]) assert.ok(!r.body.radio.includes("@"));

  const bea = await s.signIn(await testRadio(), { token: await signInToken("bea@example.com") });
  assert.deepEqual(bea.body.account, { id: B, name: "The Bea Hive" });
});

test("a key waiting with a Pairing code signs in instead: its code goes", async () => {
  const s = await setUp();
  const radio = await testRadio();
  const body = JSON.stringify({ alg: "Ed25519", model: "R1" });
  const url = new URL(await radio.signUrl("POST", "https://pops-api.chrisbarlow.nz/radio/pair", body));
  const { code } = await (await s.w.call(url.pathname + url.search, { method: "POST", rawBody: body, headers: { "Content-Type": "application/json" } })).json();

  const r = await s.signIn(radio, { body: { alg: "Ed25519" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.radio, "R1", "named from the model it registered with");
  assert.equal((await s.portal(`/radios/code/${code}`)).status, 404, "its code is gone");
});

test("a Person in two Accounts is asked to choose, binding nothing; then signs in to the one chosen", async () => {
  const s = await setUp();
  assert.equal((await s.portal("/people", "POST", { who: PAT, role: "none", channels: [s.garden.ref] }, "bea@example.com", B)).status, 201);
  const radio = await testRadio();
  const before = await s.state();
  const r = await s.signIn(radio);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { state: "choose", accounts: [{ id: FIRST, name: FIRST }, { id: B, name: "The Bea Hive" }] });
  assert.deepEqual(await s.state(), before);

  const chosen = await s.signIn(radio, { body: { alg: "Ed25519", model: "browser", account: B } });
  assert.equal(chosen.status, 200);
  assert.deepEqual(chosen.body.account, { id: B, name: "The Bea Hive" });
  assert.deepEqual(await names(await s.list(radio)), ["garden"]);
});

test("a closed Account is refused 423 Account closed with Retry-After, binding nothing; choose still lists it (#447)", async () => {
  const s = await setUp();
  const written = () => ({ keys: s.w.directorySql().exec("SELECT * FROM radio_keys ORDER BY rowid").toArray(), a: s.w.register(FIRST).listRadios(), b: s.w.register(B).listRadios() });
  const closed = (r) => `${r.status} ${r.headers.get("Retry-After")} ${JSON.stringify(r.body)}`;
  const CLOSED = '423 60 {"error":"Account closed"}';
  s.w.register(FIRST).setSuspended(true, "stew@example.com");

  // Pat's only Account is closed: with no `account`, and naming it.
  const before = written();
  const radio = await testRadio();
  assert.equal(closed(await s.signIn(radio)), CLOSED);
  assert.equal(closed(await s.signIn(radio, { body: { alg: "Ed25519", model: "browser", account: FIRST } })), CLOSED);
  assert.deepEqual(written(), before, "nothing is bound");

  // In two Accounts, choose still lists the closed one; choosing it is 423, the open one signs in.
  assert.equal((await s.portal("/people", "POST", { who: PAT, role: "none", channels: [s.garden.ref] }, "bea@example.com", B)).status, 201);
  const choose = await s.signIn(radio);
  assert.deepEqual(choose.body, { state: "choose", accounts: [{ id: FIRST, name: FIRST }, { id: B, name: "The Bea Hive" }] });
  assert.equal(closed(await s.signIn(radio, { body: { alg: "Ed25519", model: "browser", account: FIRST } })), CLOSED);
  assert.equal((await s.signIn(radio, { body: { alg: "Ed25519", model: "browser", account: B } })).status, 200);

  // A key signed in already, whose Account then closes, is told so too; open again, it is signed in.
  const mine = await testRadio();
  s.w.register(FIRST).setSuspended(false, "stew@example.com");
  assert.equal((await s.signIn(mine, { body: { alg: "Ed25519", model: "browser", account: FIRST } })).status, 200);
  s.w.register(FIRST).setSuspended(true, "stew@example.com");
  assert.equal(closed(await s.signIn(mine, { body: { alg: "Ed25519", model: "browser", account: FIRST } })), CLOSED);
  s.w.register(FIRST).setSuspended(false, "stew@example.com");
  assert.equal((await s.signIn(mine, { body: { alg: "Ed25519", model: "browser", account: FIRST } })).body.state, "signed-in");
});

test("each refusal gives its status and error, and writes nothing", async () => {
  const s = await setUp();
  const paired = await s.w.pair("Kitchen R1", [s.kitchen.ref]);
  const ada = await testRadio();
  assert.equal((await s.signIn(ada, { token: await signInToken(ADA), body: { alg: "Ed25519", name: "Ada's phone" } })).status, 200);
  const gone = await testRadio();
  assert.equal((await s.signIn(gone)).status, 200);
  assert.equal((await s.signOut(gone)).status, 200);
  const now = Math.floor(Date.now() / 1000);

  const cases = [
    ["no token", {}, { token: null }, 401, "Not signed in"],
    ["a Portal token", {}, { token: await accessToken({ email: PAT }) }, 401, "Not signed in"],
    ["a token signed by another key", {}, { token: await signInToken(PAT, {}, { key: other.privateKey }) }, 401, "Not signed in"],
    ["an expired token", {}, { token: await signInToken(PAT, { exp: now - 120 }) }, 401, "Not signed in"],
    ["a token issued 11 minutes ago", {}, { token: await signInToken(PAT, { iat: now - 660 }) }, 401, "Not signed in"],
    ["a token with no iat", {}, { token: await signInToken(PAT, { iat: undefined }) }, 401, "Not signed in"],
    ["a service token", {}, { token: await signInToken(undefined, { common_name: "a-script.access" }) }, 401, "Not signed in"],
    ["a Person in no Account", {}, { token: await signInToken("nobody@example.com") }, 403, "Not in an Account"],
    ["an Account Pat isn't in", { account: B }, {}, 404, "No such Account"],
    ["no such Account", { account: "id(nowhere)" }, {}, 404, "No such Account"],
    ["a foreign Origin", {}, { headers: { Origin: "https://evil.example" } }, 403, "Bad origin"],
    ["the service host's Origin", {}, { headers: { Origin: "https://pops-api.chrisbarlow.nz" } }, 403, "Bad origin"],
    ["a bad alg", { alg: "RSA" }, {}, 400, undefined],
    ["an empty name", { name: "" }, {}, 400, "Bad name"],
    ["a long name", { name: "x".repeat(33) }, {}, 400, "Bad name"],
    ["a name with a control character", { name: "a\u0007b" }, {}, 400, "Bad name"],
    ["a name another Radio has", { name: "Kitchen R1" }, {}, 409, "Name taken"],
  ];
  for (const [what, extra, opts, status, error] of cases) {
    const before = await s.state();
    const r = await s.signIn(await testRadio(), { body: { alg: "Ed25519", model: "browser", ...extra }, ...opts });
    assert.equal(r.status, status, `${what}: ${JSON.stringify(r.body)}`);
    if (error) assert.deepEqual(r.body, { error }, what);
    assert.ok(r.headers.get("Date"), `${what}: Date`);
    assert.deepEqual([...r.headers.keys()].filter((h) => h.startsWith("access-control-")), [], `${what}: no CORS`);
    assert.deepEqual(await s.state(), before, `${what} wrote nothing`);
  }

  const keyed = [
    ["a key paired by code", paired.radio, {}, 409, "Already paired"],
    ["a key signed in for another Person", ada, {}, 409, "Already paired"],
    ["a key signed out", gone, {}, 410, "Removed"],
  ];
  for (const [what, radio, opts, status, error] of keyed) {
    const before = await s.state();
    const r = await s.signIn(radio, opts);
    assert.deepEqual([r.status, r.body], [status, { error }], what);
    assert.deepEqual(await s.state(), before, `${what} wrote nothing`);
  }
  // The Radio paired by code lists as before.
  assert.deepEqual(await names(await s.list(paired.radio)), ["kitchen"]);

  // text/plain: 415, before anything is read.
  const plain = await s.signIn(await testRadio(), { headers: { "Content-Type": "text/plain" } });
  assert.equal(plain.status, 415);
  // A body that isn't JSON.
  assert.equal((await s.signIn(await testRadio(), { raw: "not json" })).status, 400);
});

test("the signature is checked as on every signed request: bad, replayed, and a clock out by more than 5 minutes", async () => {
  const s = await setUp();
  const radio = await testRadio();
  const r = await s.signIn(radio);
  assert.equal(r.status, 200);
  // The same request again, nonce and all.
  time.tick(2001);
  const replay = await s.w.call(r.url.pathname + r.url.search, { method: "POST", rawBody: JSON.stringify({ alg: "Ed25519", model: "browser" }), headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": await signInToken(PAT) } });
  assert.deepEqual([replay.status, await replay.json()], [401, { error: "Replayed" }]);

  const fresh = await testRadio();
  const url = new URL(await fresh.signUrl("POST", `${SITE}/radio/sign-in`, "{}"));
  const bad = await s.w.call(url.pathname + url.search, { method: "POST", rawBody: JSON.stringify({ alg: "Ed25519" }), headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": await signInToken(PAT) } });
  assert.deepEqual([bad.status, await bad.json()], [401, { error: "Bad signature" }]);

  const late = new URL(await fresh.signUrl("POST", `${SITE}/radio/sign-in`, '{"alg":"Ed25519"}', { ts: Date.now() - 6 * 60 * 1000 }));
  const clockOut = await s.w.call(late.pathname + late.search, { method: "POST", rawBody: '{"alg":"Ed25519"}', headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": await signInToken(PAT) } });
  assert.deepEqual([clockOut.status, await clockOut.json()], [401, { error: "Clock" }]);
  assert.equal((await s.w.call("/radio/sign-in", { method: "POST", rawBody: "{}", headers: { "Content-Type": "application/json" } })).status, 400, "unsigned");
});

test("limits: a key once every 2 seconds; 10 new keys an hour from one address, counted with /radio/pair", async () => {
  const s = await setUp();
  const radio = await testRadio();
  const text = JSON.stringify({ alg: "Ed25519" });
  const send = async (r, ip = "203.0.113.9") => {
    const url = new URL(await r.signUrl("POST", `${SITE}/radio/sign-in`, text));
    return s.w.call(url.pathname + url.search, { method: "POST", rawBody: text, headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": await signInToken(PAT), "CF-Connecting-IP": ip } });
  };
  time.tick(2001);
  assert.equal((await send(radio)).status, 200);
  const soon = await send(radio);
  assert.deepEqual([soon.status, await soon.json()], [429, { error: "Too many" }]);
  assert.ok(Number(soon.headers.get("Retry-After")) >= 1);

  // Nine more new keys from that address: four registering by /radio/pair, five signing in.
  for (let i = 0; i < 4; i++) {
    const r = await testRadio();
    const url = new URL(await r.signUrl("POST", "https://pops-api.chrisbarlow.nz/radio/pair", text));
    assert.equal((await s.w.call(url.pathname + url.search, { method: "POST", rawBody: text, headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" } })).status, 200);
  }
  for (let i = 0; i < 5; i++) assert.equal((await send(await testRadio())).status, 200, `new key ${i + 6}`);
  const before = await s.state();
  const eleventh = await send(await testRadio());
  assert.deepEqual([eleventh.status, await eleventh.json()], [429, { error: "Too many" }]);
  assert.ok(Number(eleventh.headers.get("Retry-After")) >= 1);
  assert.deepEqual(await s.state(), before);
  assert.equal((await send(await testRadio(), "198.51.100.7")).status, 200, "another address");
});

test("no CORS: OPTIONS is 405; a browser's top-level visit is sent back to talk.html", async () => {
  const s = await setUp();
  const pre = await s.w.call("/radio/sign-in", { method: "OPTIONS", headers: { Origin: SITE, "Access-Control-Request-Method": "POST" } });
  assert.equal(pre.status, 405);
  assert.deepEqual([...pre.headers.keys()].filter((h) => h.startsWith("access-control-")), []);
  const visit = await s.w.call("/radio/sign-in", { headers: { "Cf-Access-Jwt-Assertion": await signInToken(PAT) } });
  assert.equal(visit.status, 303);
  assert.equal(visit.headers.get("Location"), "/talk.html");
  assert.equal((await s.w.call("/radio/sign-in", { method: "PUT", rawBody: "{}" })).status, 405);
});

test("giving Pat a Channel: the signed-in Radio hears channels and lists it; an empty list stays empty, with no Pairing code", async () => {
  const s = await setUp();
  const radio = await testRadio();
  assert.equal((await s.signIn(radio)).status, 200);
  const on = await s.join(s.kitchen, radio);
  assert.equal((await s.portal(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [s.kitchen.ref, s.hall.ref] }, ADA)).status, 200);
  assert.equal(on.sent.filter((m) => m.t === "channels").length, 1);
  assert.deepEqual(await names(await s.list(radio)), ["kitchen", "hall"]);

  assert.equal((await s.portal(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [] }, ADA)).status, 200);
  assert.deepEqual(await names(await s.list(radio)), []);
  time.tick(2001);
  const body = JSON.stringify({ alg: "Ed25519", model: "browser" });
  const pair = await s.w.signer(radio)("/radio/pair", { method: "POST", rawBody: body, headers: { "Content-Type": "application/json" } });
  assert.equal(pair.status, 200);
  assert.equal((await pair.json()).state, "paired", "a signed-in Radio with no Channels gets no Pairing code");
});

test("signing out: 200, then 410; closed with 1000 removed; one entry. A Radio paired by code is 409 Not signed in", async () => {
  const s = await setUp();
  const radio = await testRadio();
  assert.equal((await s.signIn(radio, { body: { alg: "Ed25519", name: "Pat's laptop" } })).status, 200);
  const on = await s.join(s.kitchen, radio);
  const n = s.entries().length;
  assert.deepEqual(await s.signOut(radio), { status: 200, body: { state: "signed-out" } });
  assert.equal(on.readyState, 3);
  assert.deepEqual(on.closedWith, [1000, "removed"]);
  assert.deepEqual(strip(s.entries().slice(n)).map((e) => [e.admin, e.action, e.name]), [[PAT, "signed out Radio", "Pat's laptop"]]);
  assert.deepEqual(await s.signOut(radio), { status: 410, body: { error: "Removed" } });
  assert.equal((await s.list(radio)).status, 410);

  const paired = await s.w.pair("Kitchen R1", [s.kitchen.ref]);
  const m = s.entries().length;
  assert.deepEqual(await s.signOut(paired.radio), { status: 409, body: { error: "Not signed in" } });
  assert.equal((await s.list(paired.radio)).status, 200);
  assert.equal(s.entries().length, m);
  assert.deepEqual(await s.signOut(await testRadio()), { status: 403, body: { error: "Not paired" } });
});

test("sign-out carries /radio/pair's CORS for the site, and answers its preflight", async () => {
  const s = await setUp();
  const pre = await s.w.call("/radio/sign-out", { method: "OPTIONS", headers: { Origin: SITE } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.match(pre.headers.get("Access-Control-Expose-Headers"), /Date/);
});

test("removing Pat gives the signed-in Radio 410 in that Account only", async () => {
  const s = await setUp();
  assert.equal((await s.portal("/people", "POST", { who: PAT, role: "none", channels: [s.garden.ref] }, "bea@example.com", B)).status, 201);
  const here = await testRadio();
  const there = await testRadio();
  assert.equal((await s.signIn(here, { body: { alg: "Ed25519", account: FIRST } })).status, 200);
  assert.equal((await s.signIn(there, { body: { alg: "Ed25519", account: B } })).status, 200);
  const on = await s.join(s.kitchen, here);
  assert.equal((await s.portal(`/people/${encodeURIComponent(PAT)}`, "DELETE", undefined, ADA)).status, 204);
  const r = await s.list(here);
  assert.deepEqual([r.status, await r.json()], [410, { error: "Removed" }]);
  assert.deepEqual(on.closedWith, [1000, "removed"]);
  assert.deepEqual(await names(await s.list(there)), ["garden"]);
});
