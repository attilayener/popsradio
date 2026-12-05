// Linking a paired Radio to a Person (#340, spec #327 "Linking paired Radios to Persons"):
// through the real Worker, directory and Account, with real Channel objects and Radios
// paired for real (paired-world.mjs), and Access tokens signed here.
//
//   PUT    /portal/api/radios/<ref>/person   {"who", "confirm"?}  links it; 409 with "extra" if that
//                                            would give the Person Channels they don't have, unless confirm
//   DELETE /portal/api/radios/<ref>/person                        unlinks it; it keeps the Channels it has
//   PUT    /portal/api/people/<who>/channels {"channels"}         sets a plain Person's Channels
//
// A linked Radio follows its Person's Channels live: changing them changes its list and
// ETag, and it hears RFC 0004's {"t":"channels"}.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { world, clock, B, FIRST, WS } from "./paired-world.mjs";

const OWNER = "chris@example.com";
const ADMIN = "ada@example.com";
const PAT = "pat@example.com";
const heard = (ws) => ws.sent.filter((m) => m.t === "channels").length;

let time;
afterEach(() => time?.restore());

/** The first Account with an Admin (Ada) and a plain Person (Pat, on kitchen and hall), three Channels and two Radios. */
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
  const r1 = await w.pair("Kitchen R1", [kitchen.ref]);
  const spare = await w.pair("Spare", [shed.ref, hall.ref]);
  const list = async (radio, headers = {}) => {
    time.tick();
    return radio.call("/radio/channels", { headers });
  };
  const join = async (c, radio) => {
    const r = await radio.call(`/ref/${c.ref}/ws`, { headers: WS });
    assert.equal(r.status, 101, `joins ${c.name}`);
    return w.object(c.name).sockets.at(-1);
  };
  const entries = (account = FIRST) => w.register(account).changes(500).reverse();
  const person = async (who = PAT) => (await portal("/people")).body.list.find((p) => p.who === who);
  return { w, kitchen, hall, shed, garden, r1, spare, portal, list, join, entries, person };
}

const names = async (r) => (await r.json()).list.map((c) => c.name);
const strip = (es) => es.map(({ at, ...e }) => e);

test("an Admin links a Radio to a Person: it follows their Channels, hears channels, and one entry", async () => {
  const s = await setUp();
  const onKitchen = await s.join(s.kitchen, s.r1);
  const tag = (await s.list(s.r1)).headers.get("ETag");
  const n = s.entries().length;

  const r = await s.portal(`/radios/${s.r1.ref}/person`, "PUT", { who: "Pat@Example.com" }, ADMIN);
  assert.equal(r.status, 200);
  assert.equal(r.body.person, PAT);
  assert.deepEqual(r.body.channels.map((c) => c.name), ["kitchen", "hall"]);

  const after = await s.list(s.r1, { "If-None-Match": tag });
  assert.equal(after.status, 200);
  assert.notEqual(after.headers.get("ETag"), tag);
  assert.deepEqual(await names(after), ["kitchen", "hall"]);
  assert.equal(heard(onKitchen), 1);
  assert.deepEqual(strip(s.entries().slice(n)), [{ admin: ADMIN, action: "linked Radio", ref: s.r1.ref, name: "Kitchen R1", person: PAT, order: [] }]);
  // My Channels shows it as Pat's.
  assert.deepEqual((await s.portal("/me", "GET", undefined, PAT)).body.radios.map((x) => x.name), ["Kitchen R1"]);
});

test("linking that would give the Person Channels they don't have is refused without confirm, and allowed with it", async () => {
  const s = await setUp();
  const n = s.entries().length;
  const refused = await s.portal(`/radios/${s.spare.ref}/person`, "PUT", { who: PAT }, ADMIN);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /confirm/);
  assert.deepEqual(refused.body.extra, [{ ref: s.shed.ref, name: "shed" }]);
  assert.equal(s.entries().length, n, "refused: nothing written");
  assert.equal((await s.portal("/radios")).body.list.find((x) => x.ref === s.spare.ref).person, null);
  assert.deepEqual((await s.person()).channels, [s.kitchen.ref, s.hall.ref]);

  const ok = await s.portal(`/radios/${s.spare.ref}/person`, "PUT", { who: PAT, confirm: true }, ADMIN);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.channels.map((c) => c.name), ["kitchen", "hall", "shed"]);
  assert.deepEqual((await s.person()).channels, [s.kitchen.ref, s.hall.ref, s.shed.ref], "Pat has shed now");
  assert.deepEqual(strip(s.entries().slice(n)), [{ admin: ADMIN, action: "linked Radio", ref: s.spare.ref, name: "Spare", person: PAT, order: ["shed"] }]);
});

test("changing a linked Person's Channels changes the Radio's list and ETag and sends it channels; one entry", async () => {
  const s = await setUp();
  await s.portal(`/radios/${s.r1.ref}/person`, "PUT", { who: PAT });
  const onKitchen = await s.join(s.kitchen, s.r1);
  const tag = (await s.list(s.r1)).headers.get("ETag");
  const n = s.entries().length;

  const r = await s.portal(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [s.shed.ref, s.kitchen.ref] }, ADMIN);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { who: PAT, role: "none", channels: [s.kitchen.ref, s.shed.ref] });
  const after = await s.list(s.r1, { "If-None-Match": tag });
  assert.equal(after.status, 200);
  assert.notEqual(after.headers.get("ETag"), tag);
  assert.deepEqual(await names(after), ["kitchen", "shed"]);
  assert.equal(heard(onKitchen), 1);
  assert.deepEqual(strip(s.entries().slice(n)), [{ admin: ADMIN, action: "changed Person Channels", ref: null, name: PAT, order: ["kitchen", "shed"] }]);

  // The same Channels again change nothing, write nothing and tell nobody.
  await s.portal(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [s.kitchen.ref, s.shed.ref] });
  assert.equal(s.entries().length, n + 1);
  assert.equal(heard(onKitchen), 1);
});

test("a linked Radio's own Channels can't be edited; its rename still works", async () => {
  const s = await setUp();
  await s.portal(`/radios/${s.r1.ref}/person`, "PUT", { who: PAT });
  const n = s.entries().length;
  for (const [path, method, body] of [
    [`/radios/${s.r1.ref}`, "PATCH", { channels: [s.kitchen.ref] }],
    [`/channels/${s.shed.ref}/members/${s.r1.ref}`, "PUT"],
    [`/channels/${s.kitchen.ref}/members/${s.r1.ref}`, "DELETE"],
  ]) {
    const r = await s.portal(path, method, body);
    assert.equal(r.status, 409, `${method} ${path}`);
    assert.match(r.body.error, /follows its Person's Channels/);
  }
  assert.equal(s.entries().length, n);
  assert.equal((await s.portal(`/radios/${s.r1.ref}`, "PATCH", { name: "Pat's R1" })).status, 200);
  // A Channel's Members say who it's linked to.
  const members = (await s.portal(`/channels/${s.hall.ref}/members`)).body.list;
  assert.deepEqual(members.map((m) => [m.name, m.person]), [["Pat's R1", PAT], ["Spare", null]]);
});

test("unlinking: the Radio keeps the Channels it has, stops following, and one entry", async () => {
  const s = await setUp();
  await s.portal(`/radios/${s.r1.ref}/person`, "PUT", { who: PAT });
  const tag = (await s.list(s.r1)).headers.get("ETag");
  const n = s.entries().length;
  const r = await s.portal(`/radios/${s.r1.ref}/person`, "DELETE", undefined, ADMIN);
  assert.equal(r.status, 200);
  assert.equal(r.body.person, null);
  assert.deepEqual(r.body.channels.map((c) => c.name), ["kitchen", "hall"]);
  assert.equal((await s.list(s.r1, { "If-None-Match": tag })).status, 304, "its list is as it was");
  await s.portal(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [s.shed.ref] });
  assert.deepEqual(await names(await s.list(s.r1)), ["kitchen", "hall"], "no longer follows Pat");
  assert.deepEqual(strip(s.entries().slice(n, n + 1)), [{ admin: ADMIN, action: "unlinked Radio", ref: s.r1.ref, name: "Kitchen R1", person: PAT }]);
  assert.equal((await s.portal(`/radios/${s.r1.ref}/person`, "DELETE")).status, 409, "not linked now");
});

test("a Radio linked to an Owner or Admin follows every Channel in use, so linking never asks", async () => {
  const s = await setUp();
  const r = await s.portal(`/radios/${s.spare.ref}/person`, "PUT", { who: ADMIN });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.channels.map((c) => c.name), ["family", "test", "puck-test", "kitchen", "hall", "shed"]);
  const fresh = await s.w.make("loft");
  assert.ok(fresh);
  assert.deepEqual((await names(await s.list(s.spare))).at(-1), "loft");
});

test("refused links and Channel changes write nothing and tell nobody", async () => {
  const s = await setUp();
  const on = await s.join(s.kitchen, s.r1);
  const n = s.entries().length;
  const cases = [
    [`/radios/${s.r1.ref}/person`, "PUT", { who: "nobody@example.com" }, 404],
    [`/radios/${"0".repeat(32)}/person`, "PUT", { who: PAT }, 404],
    [`/radios/${s.r1.ref}/person`, "PUT", {}, 400],
    [`/radios/${s.r1.ref}/person`, "PUT", { who: PAT, confirm: "yes" }, 400],
    [`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [s.garden.ref] }, 400],
    [`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [s.kitchen.ref, s.kitchen.ref] }, 400],
    [`/people/${encodeURIComponent(ADMIN)}/channels`, "PUT", { channels: [s.kitchen.ref] }, 409],
    [`/people/${encodeURIComponent("nobody@example.com")}/channels`, "PUT", { channels: [] }, 404],
  ];
  for (const [path, method, body, want] of cases) assert.equal((await s.portal(path, method, body)).status, want, `${method} ${path} ${JSON.stringify(body)}`);
  // A plain Person can do none of it.
  for (const [path, method, body] of cases.slice(0, 1).concat([[`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [] }], [`/radios/${s.r1.ref}/person`, "DELETE"]])) {
    assert.equal((await s.portal(path, method, body, PAT)).status, 403);
  }
  assert.equal(s.entries().length, n);
  assert.equal(heard(on), 0);
});

test("another Account's Owner can't link these Radios or reach these Persons", async () => {
  const s = await setUp();
  const n = s.entries().length;
  const bea = (path, method, body) => s.portal(path, method, body, "bea@example.com", B).then((r) => r.status);
  assert.equal(await bea(`/radios/${s.r1.ref}/person`, "PUT", { who: "bea@example.com" }), 404);
  assert.equal(await bea(`/radios/${s.r1.ref}/person`, "DELETE"), 404);
  assert.equal(await bea(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [s.garden.ref] }), 404);
  assert.equal(s.entries().length, n);
});
