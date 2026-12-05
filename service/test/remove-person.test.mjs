// Removing a Person, and a plain Person's own view (#339, spec #327 "Persons and their
// Accounts"): through the real Worker, directory and Account, with real Channel objects
// and Radios paired for real (paired-world.mjs), and Access tokens signed here.
//
//   DELETE /portal/api/people/<who>        an Owner or Admin removes a Person (an Admin plain Persons only);
//                                          their Radios in this Account go with them
//   GET    /portal/api/me                  My Channels: the Person's role, Channels and Radios in the Account
//   DELETE /portal/api/me/radios/<ref>     a Person signs one of their own Radios out
//
// Which of the Account's Radios are a Person's is the Radio's link to its Person (#340
// links one from the Portal, #320 when the Person signs in on it). Here the link is set
// through the Account's RadioStore seam, as #207's tests change a Radio's Channels.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { world, clock, B, FIRST, WS } from "./paired-world.mjs";

const OWNER = "chris@example.com";
const ADMIN = "ada@example.com";
const PAT = "pat@example.com";
const NAN = "nan@example.com";

let time;
afterEach(() => time?.restore());

/**
 * The first Account with an Owner (Chris), an Admin (Ada) and two plain Persons (Pat, Nan),
 * three Channels and four Radios: two of Pat's, one of Nan's and one of no Person's. Pat is
 * in Bea's Account B too, with a Radio of hers there.
 */
async function setUp() {
  time = clock();
  const w = await world();
  const kitchen = await w.make("kitchen");
  const hall = await w.make("hall");
  const shed = await w.make("shed");
  const garden = await w.make("garden", B);
  await w.seat(ADMIN, FIRST, "admin");
  const a = w.register(FIRST);
  for (const who of [PAT, NAN]) {
    assert.ok(!("error" in (await w.call("/portal/api/people", { method: "POST", as: OWNER, headers: { "Pops-Account": FIRST }, body: { who, role: "none", channels: [kitchen.ref, hall.ref] } }))));
  }
  await w.call("/portal/api/people", { method: "POST", as: "bea@example.com", headers: { "Pops-Account": B }, body: { who: PAT, role: "none", channels: [garden.ref] } });

  const patsR1 = await w.pair("Pat's R1", [kitchen.ref, hall.ref]);
  const patsPhone = await w.pair("Pat's phone", [hall.ref]);
  const nansR1 = await w.pair("Nan's R1", [kitchen.ref]);
  const spare = await w.pair("Spare", [shed.ref]);
  const patInB = await w.pair("Pat at Bea's", [garden.ref], B);
  link(w, FIRST, patsR1.ref, PAT);
  link(w, FIRST, patsPhone.ref, PAT);
  link(w, FIRST, nansR1.ref, NAN);
  link(w, B, patInB.ref, PAT);

  /** A Portal call as `as`, in `account`. */
  const portal = async (path, method = "GET", as = OWNER, account = FIRST) => {
    const r = await w.call(`/portal/api${path}`, { method, as, headers: { "Pops-Account": account } });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  /** The Radio's Channel list, a second after its last. */
  const list = async (radio) => {
    time.tick();
    return radio.call("/radio/channels");
  };
  const join = async (c, radio, account = FIRST) => {
    const r = await radio.call(`/ref/${c.ref}/ws`, { headers: WS });
    assert.equal(r.status, 101, `joins ${c.name}`);
    return w.object(c.name, account).sockets.at(-1);
  };
  const entries = (account = FIRST) => w.register(account).changes(500).reverse();
  return { w, a, kitchen, hall, shed, garden, patsR1, patsPhone, nansR1, spare, patInB, portal, list, join, entries };
}

/** Links a paired Radio to a Person, through the Account's RadioStore seam. */
function link(w, account, ref, person) {
  const store = w.register(account).radioStore();
  store.save({ ...store.byRef(ref), person });
}

test("an Admin removes a plain Person: their Radios here get 410 and are closed, their Radio in another Account carries on", async () => {
  const s = await setUp();
  const onKitchen = await s.join(s.kitchen, s.patsR1);
  const onHall = await s.join(s.hall, s.patsPhone);
  const inB = await s.join(s.garden, s.patInB, B);
  const n = s.entries().length;
  const nB = s.entries(B).length;

  assert.equal((await s.portal(`/people/${encodeURIComponent(PAT)}`, "DELETE", ADMIN)).status, 204);

  assert.equal(onKitchen.readyState, 3, "Pat's R1 is closed on kitchen");
  assert.equal(onHall.readyState, 3, "Pat's phone is closed on hall");
  assert.equal((await s.list(s.patsR1)).status, 410);
  assert.equal((await s.list(s.patsPhone)).status, 410);
  assert.equal((await s.patsR1.call(`/ref/${s.kitchen.ref}/ws`, { headers: WS })).status, 410);

  assert.equal(inB.readyState, 1, "Pat's Radio in B stays on");
  assert.equal((await s.list(s.patInB)).status, 200, "and lists its Channels");
  assert.equal((await s.list(s.nansR1)).status, 200, "Nan's Radio carries on");
  assert.equal((await s.list(s.spare)).status, 200, "a Radio of no Person's carries on");

  // Pat is out of the Account, here and in the directory, and still in B.
  assert.deepEqual((await s.portal("/people")).body.list.map((p) => p.who).sort(), [ADMIN, OWNER, NAN, "richard@example.com"].sort());
  const pats = await s.w.call("/portal/api/accounts", { as: PAT }).then((r) => r.json());
  assert.deepEqual(pats.list.map((a) => a.account), [B]);
  assert.deepEqual((await s.portal("/radios")).body.list.map((r) => r.name), ["Nan's R1", "Spare"]);

  // One entry for Pat, and one for each Radio that went with her; nothing in B.
  assert.deepEqual(s.entries().slice(n).map(({ at, ...e }) => e), [
    { admin: ADMIN, action: "removed", ref: null, name: PAT, role: "none" },
    { admin: ADMIN, action: "removed Radio", ref: s.patsR1.ref, name: "Pat's R1", person: PAT },
    { admin: ADMIN, action: "removed Radio", ref: s.patsPhone.ref, name: "Pat's phone", person: PAT },
  ]);
  assert.equal(s.entries(B).length, nB);
});

test("an Owner removes an Admin; an Admin can't remove an Admin or an Owner, and that writes nothing", async () => {
  const s = await setUp();
  await s.w.seat("al@example.com", FIRST, "admin");
  const n = s.entries().length;
  for (const who of ["al@example.com", OWNER]) {
    const r = await s.portal(`/people/${encodeURIComponent(who)}`, "DELETE", ADMIN);
    assert.equal(r.status, 403, who);
    assert.match(r.body.error, /An Admin removes Persons with no role only/);
  }
  assert.equal(s.entries().length, n);
  assert.equal((await s.portal(`/people/${encodeURIComponent("al@example.com")}`, "DELETE")).status, 204);
  assert.deepEqual(s.entries().slice(n).map((e) => [e.admin, e.action, e.name, e.role]), [[OWNER, "removed", "al@example.com", "admin"]]);
});

test("a plain Person can't remove anyone, and that writes nothing", async () => {
  const s = await setUp();
  const n = s.entries().length;
  for (const who of [NAN, ADMIN, OWNER, "nobody@example.com"]) {
    const r = await s.portal(`/people/${encodeURIComponent(who)}`, "DELETE", PAT);
    assert.equal(r.status, 403, who);
  }
  assert.equal(s.entries().length, n);
  assert.equal((await s.list(s.nansR1)).status, 200);
});

test("the last Owner can't be removed, nor leave; someone not in the Account is 404; neither writes anything", async () => {
  const s = await setUp();
  // Richard is the other first Owner: once he goes, Chris is the last.
  assert.equal((await s.portal(`/people/${encodeURIComponent("richard@example.com")}`, "DELETE")).status, 204);
  const n = s.entries().length;
  const last = await s.portal(`/people/${encodeURIComponent(OWNER)}`, "DELETE");
  assert.equal(last.status, 409);
  assert.match(last.body.error, /always has an Owner/);
  assert.equal((await s.portal(`/people/${encodeURIComponent("nobody@example.com")}`, "DELETE")).status, 404);
  assert.equal((await s.portal(`/people/${encodeURIComponent("bea@example.com")}`, "DELETE", ADMIN)).status, 404, "B's Owner is in no Person here");
  assert.equal(s.entries().length, n);
});

test("a Person who leaves takes their Radios in this Account with them", async () => {
  const s = await setUp();
  const n = s.entries().length;
  assert.equal((await s.portal(`/people/${encodeURIComponent(PAT)}`, "DELETE", PAT)).status, 204);
  assert.equal((await s.list(s.patsR1)).status, 410);
  assert.equal((await s.list(s.patInB)).status, 200);
  assert.deepEqual(s.entries().slice(n).map((e) => [e.admin, e.action, e.name]), [
    [PAT, "left", PAT],
    [PAT, "removed Radio", "Pat's R1"],
    [PAT, "removed Radio", "Pat's phone"],
  ]);
});

test("My Channels: a plain Person's role, Channels in the Account's order, and Radios", async () => {
  const s = await setUp();
  const r = await s.portal("/me", "GET", PAT);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.who, PAT);
  assert.deepEqual(r.body.role, "none");
  assert.deepEqual(r.body.channels, [{ ref: s.kitchen.ref, name: "kitchen" }, { ref: s.hall.ref, name: "hall" }]);
  assert.deepEqual(r.body.radios.map((x) => [x.ref, x.name, x.channels.map((c) => c.name)]), [
    [s.patsR1.ref, "Pat's R1", ["kitchen", "hall"]],
    [s.patsPhone.ref, "Pat's phone", ["kitchen", "hall"]], // linked, it follows Pat's Channels (#340)
  ]);
  for (const x of r.body.radios) assert.equal(x.key, undefined, "never a key");

  // In B, her Channels and Radio there, and nothing of A's.
  const inB = await s.portal("/me", "GET", PAT, B);
  assert.deepEqual(inB.body.channels.map((c) => c.name), ["garden"]);
  assert.deepEqual(inB.body.radios.map((x) => x.name), ["Pat at Bea's"]);

  // An archived Channel is left out; an Owner has every Channel in use (today's three included), and no Radios of theirs here.
  await s.w.call(`/portal/api/channels/${s.hall.ref}`, { method: "PATCH", as: OWNER, headers: { "Pops-Account": FIRST }, body: { archived: true } });
  assert.deepEqual((await s.portal("/me", "GET", PAT)).body.channels.map((c) => c.name), ["kitchen"]);
  const chris = await s.portal("/me");
  assert.deepEqual([chris.body.role, chris.body.channels.map((c) => c.name), chris.body.radios], ["owner", ["family", "test", "puck-test", "kitchen", "shed"], []]);
});

test("signing out one of your Radios removes only that one: 410, closed, and one entry", async () => {
  const s = await setUp();
  const onKitchen = await s.join(s.kitchen, s.patsR1);
  const phone = await s.join(s.hall, s.patsPhone);
  const n = s.entries().length;
  assert.equal((await s.portal(`/me/radios/${s.patsR1.ref}`, "DELETE", PAT)).status, 204);
  assert.equal(onKitchen.readyState, 3);
  assert.equal((await s.list(s.patsR1)).status, 410);
  assert.equal(phone.readyState, 1, "her phone stays on");
  assert.equal((await s.list(s.patsPhone)).status, 200);
  assert.deepEqual((await s.portal("/me", "GET", PAT)).body.radios.map((x) => x.name), ["Pat's phone"]);
  assert.deepEqual(s.entries().slice(n).map(({ at, ...e }) => e), [
    { admin: PAT, action: "signed out Radio", ref: s.patsR1.ref, name: "Pat's R1", person: PAT },
  ]);
});

test("a Person can't sign out someone else's Radio, nor one of no Person's, nor one in another Account; nothing is written", async () => {
  const s = await setUp();
  const n = s.entries().length;
  const nB = s.entries(B).length;
  for (const [ref, as] of [[s.nansR1.ref, PAT], [s.spare.ref, PAT], [s.patsR1.ref, NAN], [s.patsR1.ref, OWNER], [s.patInB.ref, PAT]]) {
    const r = await s.portal(`/me/radios/${ref}`, "DELETE", as);
    assert.equal(r.status, 404, `${as} signing out ${ref}`);
    assert.match(r.body.error, /No such Radio of yours/);
  }
  assert.equal(s.entries().length, n);
  assert.equal(s.entries(B).length, nB);
  for (const radio of [s.nansR1, s.spare, s.patsR1]) assert.equal((await s.list(radio)).status, 200);
});
