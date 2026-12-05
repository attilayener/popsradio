// A Radio signed in for a Person (#320, spec #313): through the real Worker, directory and
// Account, with real Channel objects (paired-world.mjs), and Access tokens signed here.
//
// The sign-in exchange itself is #321's (RFC 0005 / 0006). Here a Radio's key is signed in
// through what that exchange calls, `signIn()` in src/sign-in.ts, and from then on the
// Radio's own signed requests are tested as a real Radio sends them:
//
//   - the directory records its key, its Person and its Account, and the identity seam
//     resolves its signed requests to both
//   - it follows its Person's Channels live, as a Radio an Admin linked does (#340)
//   - removing the Person (#339), or signing it out (in the Portal, or from the Radio
//     through `signOut()`), removes it: 410 `removed`, closed on its Channels
//   - each change writes one entry in the Account's record of changes; a refused one, none
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { world, clock, B, FIRST, WS } from "./paired-world.mjs";
import { testRadio } from "./pair-radio.mjs";

const { signIn, signOut } = await import("../src/sign-in.ts");
const { identify } = await import("../src/identity.ts");
const { accountOf } = await import("../src/which-account.ts");

const OWNER = "chris@example.com";
const ADMIN = "ada@example.com";
const PAT = "pat@example.com";
const heard = (ws) => ws.sent.filter((m) => m.t === "channels").length;
const names = async (r) => (await r.json()).list.map((c) => c.name);
const strip = (es) => es.map(({ at, ...e }) => e);

let time;
afterEach(() => time?.restore());

/** The first Account with an Admin (Ada) and a plain Person (Pat, on kitchen and hall); Pat is in Bea's B too, on garden. */
async function setUp() {
  time = clock();
  const w = await world();
  const kitchen = await w.make("kitchen");
  const hall = await w.make("hall");
  const shed = await w.make("shed");
  const garden = await w.make("garden", B);
  await w.seat(ADMIN, FIRST, "admin");
  const portal = async (path, method = "GET", body, as = OWNER, account = FIRST) => {
    const r = await w.call(`/portal/api${path}`, { method, body, as, headers: { "Pops-Account": account } });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  assert.equal((await portal("/people", "POST", { who: PAT, role: "none", channels: [kitchen.ref, hall.ref] })).status, 201);
  assert.equal((await portal("/people", "POST", { who: PAT, role: "none", channels: [garden.ref] }, "bea@example.com", B)).status, 201);

  /** A new Radio's key, signed in for `who` in `account` as `name`: its key, ref, and a way to send signed requests. */
  const signedIn = async (name, who = PAT, account = FIRST) => {
    const radio = await testRadio();
    const done = await signIn(w.env, { key: radio.key, who, account, name, model: "browser" });
    assert.equal(typeof done, "object", `${name} signs in: ${done}`);
    return { key: radio.key, ref: done.ref, radio, call: w.signer(radio) };
  };
  const list = async (radio, headers = {}) => {
    time.tick();
    return radio.call("/radio/channels", { headers });
  };
  const join = async (c, radio, account = FIRST) => {
    const r = await radio.call(`/ref/${c.ref}/ws`, { headers: WS });
    assert.equal(r.status, 101, `joins ${c.name}`);
    return w.object(c.name, account).sockets.at(-1);
  };
  const entries = (account = FIRST) => w.register(account).changes(500).reverse();
  const dir = () => w.env.DIRECTORY.get();
  /** The Radio's signed request, as the identity seam sees it. */
  const who = async (radio, path = "/radio/channels") => identify(new Request(await radio.signUrl("GET", `https://pops-api.chrisbarlow.nz${path}`)), w.env);
  return { w, kitchen, hall, shed, garden, portal, signedIn, list, join, entries, dir, who };
}

test("a Radio signed in for a Person: the directory has its key, Person and Account; the seam resolves it to both; one entry", async () => {
  const s = await setUp();
  const n = s.entries().length;
  const phone = await s.signedIn("Pat's phone");

  assert.deepEqual(await s.dir().radioOfKey(phone.key), { account: FIRST, person: PAT });
  const id = await s.who(phone.radio);
  assert.equal(id.kind, "radio");
  assert.equal(id.key, phone.key);
  assert.equal(id.account, FIRST);
  assert.equal(id.person, PAT);
  assert.equal(await accountOf(id, s.w.env), FIRST);

  // It lists Pat's Channels, in the Account's order, and joins them by reference.
  assert.deepEqual(await names(await s.list(phone)), ["kitchen", "hall"]);
  await s.join(s.hall, phone);
  // The Portal shows it as Pat's, and so does Pat's My Channels.
  assert.equal((await s.portal("/radios")).body.list.find((r) => r.ref === phone.ref).person, PAT);
  assert.deepEqual((await s.portal("/me", "GET", undefined, PAT)).body.radios.map((r) => r.name), ["Pat's phone"]);
  assert.deepEqual(strip(s.entries().slice(n)), [{ admin: PAT, action: "signed in Radio", ref: phone.ref, name: "Pat's phone", person: PAT }]);
});

test("a key waiting with a Pairing code can sign in instead: it stops waiting, and its code is gone", async () => {
  const s = await setUp();
  const radio = await testRadio();
  const body = JSON.stringify({ alg: "Ed25519", model: "R1" });
  const url = new URL(await radio.signUrl("POST", "https://pops-api.chrisbarlow.nz/radio/pair", body));
  const { code } = await (await s.w.call(url.pathname + url.search, { method: "POST", rawBody: body, headers: { "Content-Type": "application/json" } })).json();

  const done = await signIn(s.w.env, { key: radio.key, who: PAT, account: FIRST, name: "Pat's R1", model: null });
  assert.equal(done.name, "Pat's R1");
  assert.equal(done.model, "R1", "the model it registered with");
  assert.equal((await s.portal(`/radios/code/${code}`)).status, 404, "its code is no longer live");
  assert.deepEqual(await names(await s.list({ call: s.w.signer(radio) })), ["kitchen", "hall"]);
});

test("a Radio key in no Account resolves to no Account and is refused", async () => {
  const s = await setUp();
  const stranger = await testRadio();
  const id = await s.who(stranger);
  assert.deepEqual(id, { kind: "nobody", refused: { status: 403, error: "Not paired" } });
  assert.equal(await accountOf(id, s.w.env), null);
  assert.equal(await s.dir().radioOfKey(stranger.key), null);
  assert.equal((await s.list({ call: s.w.signer(stranger) })).status, 403);
});

test("changing the Person's Channels changes the signed-in Radio's list and ETag, and sends it channels", async () => {
  const s = await setUp();
  const phone = await s.signedIn("Pat's phone");
  const on = await s.join(s.kitchen, phone);
  const tag = (await s.list(phone)).headers.get("ETag");

  assert.equal((await s.portal(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [s.shed.ref] }, ADMIN)).status, 200);
  const after = await s.list(phone, { "If-None-Match": tag });
  assert.equal(after.status, 200);
  assert.notEqual(after.headers.get("ETag"), tag);
  assert.deepEqual(await names(after), ["shed"]);
  assert.equal(heard(on), 1);
});

test("removing the Person gives their signed-in Radio 410 and closes it; the directory forgets its Person", async () => {
  const s = await setUp();
  const phone = await s.signedIn("Pat's phone");
  const inB = await s.signedIn("Pat at Bea's", PAT, B);
  const on = await s.join(s.kitchen, phone);
  const n = s.entries().length;

  assert.equal((await s.portal(`/people/${encodeURIComponent(PAT)}`, "DELETE", undefined, ADMIN)).status, 204);
  const r = await s.list(phone);
  assert.equal(r.status, 410);
  assert.deepEqual(await r.json(), { error: "Removed" });
  assert.equal(on.readyState, 3, "closed on kitchen");
  assert.deepEqual(strip(s.entries().slice(n)), [
    { admin: ADMIN, action: "removed", ref: null, name: PAT, role: "none" },
    { admin: ADMIN, action: "removed Radio", ref: phone.ref, name: "Pat's phone", person: PAT },
  ]);
  assert.deepEqual(await s.dir().radioOfKey(phone.key), { account: FIRST, person: null }, "its key stays refused in A, with no Person");
  // Her Radio signed in at Bea's carries on.
  assert.deepEqual(await names(await s.list(inB)), ["garden"]);
  assert.deepEqual(await s.dir().radioOfKey(inB.key), { account: B, person: PAT });
});

test("signing out in the Portal, or from the Radio, gives it 410 with one signed out entry; again is refused and writes nothing", async () => {
  const s = await setUp();
  const phone = await s.signedIn("Pat's phone");
  const laptop = await s.signedIn("Pat's laptop");
  const onPhone = await s.join(s.kitchen, phone);
  const n = s.entries().length;

  assert.equal((await s.portal(`/me/radios/${phone.ref}`, "DELETE", undefined, PAT)).status, 204);
  assert.equal((await s.list(phone)).status, 410);
  assert.equal(onPhone.readyState, 3, "closed on its Channels");
  assert.deepEqual(await s.dir().radioOfKey(phone.key), { account: FIRST, person: null });

  // From the Radio, by its key (what #321's exchange calls).
  assert.equal(await signOut(s.w.env, laptop.key), true);
  assert.equal((await s.list(laptop)).status, 410);
  assert.deepEqual(await s.dir().radioOfKey(laptop.key), { account: FIRST, person: null });
  assert.deepEqual(strip(s.entries().slice(n)), [
    { admin: PAT, action: "signed out Radio", ref: phone.ref, name: "Pat's phone", person: PAT },
    { admin: PAT, action: "signed out Radio", ref: laptop.ref, name: "Pat's laptop", person: PAT },
  ]);

  const m = s.entries().length;
  assert.equal(await signOut(s.w.env, laptop.key), "unknown", "signed out already");
  assert.equal(await signOut(s.w.env, (await testRadio()).key), "unknown", "a key in no Account");
  const plain = await s.w.pair("Spare", [s.kitchen.ref]);
  assert.equal(await signOut(s.w.env, plain.key), "unknown", "a Radio signed in for no one");
  assert.equal((await s.list(plain)).status, 200);
  assert.equal(s.entries().length, m + 1, "only Spare's own added entry");
});

test("refused sign-ins write nothing, in the directory or either Account", async () => {
  const s = await setUp();
  const phone = await s.signedIn("Pat's phone");
  const plain = await s.w.pair("Spare", [s.kitchen.ref]);
  const gone = await s.signedIn("Pat's old phone");
  await signOut(s.w.env, gone.key);
  const fresh = (await testRadio()).key;
  const table = () => s.w.directorySql().exec("SELECT * FROM radio_keys ORDER BY rowid").toArray();
  const before = { a: s.entries().length, b: s.entries(B).length, keys: table(), radios: (await s.portal("/radios")).body.list };

  const cases = [
    [{ key: fresh, who: "nobody@example.com", account: FIRST, name: "X" }, "no person"],
    [{ key: fresh, who: "bea@example.com", account: FIRST, name: "X" }, "no person"], // B's Owner is no one in A
    [{ key: fresh, who: PAT, account: "id(nowhere)", name: "X" }, "no person"],
    [{ key: plain.key, who: PAT, account: FIRST, name: "X" }, "in an Account"],
    [{ key: phone.key, who: PAT, account: B, name: "X" }, "in an Account"], // A's Radio can't move to B
    [{ key: phone.key, who: ADMIN, account: FIRST, name: "X" }, "in an Account"], // nor to another Person
    [{ key: gone.key, who: PAT, account: FIRST, name: "X" }, "in an Account"], // a signed-out key stays refused
    [{ key: fresh, who: PAT, account: FIRST, name: "Spare" }, "taken"],
    [{ key: fresh, who: PAT, account: FIRST, name: "" }, "bad name"],
    [{ key: fresh, who: PAT, account: FIRST, name: "x".repeat(33) }, "bad name"],
  ];
  for (const [args, want] of cases) assert.equal(await signIn(s.w.env, { model: null, ...args }), want, JSON.stringify(args));

  // Signing in the same key for the same Person again is the same Radio, and changes nothing.
  const again = await signIn(s.w.env, { key: phone.key, who: "Pat@Example.com", account: FIRST, name: "Another name", model: null });
  assert.equal(again.ref, phone.ref);
  assert.equal(again.name, "Pat's phone");

  assert.deepEqual({ a: s.entries().length, b: s.entries(B).length, keys: table(), radios: (await s.portal("/radios")).body.list }, before);
  // The fresh key was never let in: it still signs in fine afterwards.
  assert.equal((await signIn(s.w.env, { key: fresh, who: PAT, account: FIRST, name: "Pat's tablet", model: null })).name, "Pat's tablet");
});

test("the directory's Person follows the Portal's link and unlink, and a Radio added again by its code", async () => {
  const s = await setUp();
  const spare = await s.w.pair("Spare", [s.kitchen.ref]);
  assert.deepEqual(await s.dir().radioOfKey(spare.key), { account: FIRST, person: null });
  assert.equal((await s.portal(`/radios/${spare.ref}/person`, "PUT", { who: PAT })).status, 200);
  assert.deepEqual(await s.dir().radioOfKey(spare.key), { account: FIRST, person: PAT });
  assert.equal((await s.portal(`/radios/${spare.ref}/person`, "DELETE")).status, 200);
  assert.deepEqual(await s.dir().radioOfKey(spare.key), { account: FIRST, person: null });

  // A signed-in Radio whose Person has no Channels left shows a Pairing code (#206); added
  // again by it with Channels of its own, it follows no one (#340), here or in the directory.
  const tablet = await s.signedIn("Pat's tablet");
  assert.equal((await s.portal(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [] })).status, 200);
  s.w.stores.get(FIRST).exec("UPDATE radios SET code = 'BCDFGH', expires = ? WHERE ref = ?", Date.now() + 600000, tablet.ref); // as its next poll would
  const again = await s.portal("/radios", "POST", { code: "BCDFGH", name: "Tablet", channels: [s.shed.ref] });
  assert.equal(again.status, 201);
  assert.equal(again.body.person, null);
  assert.deepEqual(await s.dir().radioOfKey(tablet.key), { account: FIRST, person: null });
  assert.equal((await s.who(tablet.radio)).person, null);

  const phone = await s.signedIn("Pat's phone");
  assert.equal((await s.portal(`/radios/${phone.ref}`, "DELETE", undefined, ADMIN)).status, 204);
  assert.deepEqual(await s.dir().radioOfKey(phone.key), { account: FIRST, person: null }, "removed by an Admin");
});

test("a Radio signed in for an Owner or Admin follows every Channel in use", async () => {
  const s = await setUp();
  const ada = await s.signedIn("Ada's phone", ADMIN);
  assert.deepEqual(await names(await s.list(ada)), ["family", "test", "puck-test", "kitchen", "hall", "shed"]);
  const id = await s.who(ada.radio);
  assert.equal(id.person, ADMIN);
});
