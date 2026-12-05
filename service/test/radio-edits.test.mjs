// An Admin's changes to a paired Radio (#280), as the Radio meets them: through the real
// Worker, directory and Account, with real Channel objects (fake-channel.mjs), #207's
// Channel list, joins by reference and changed(). Each Radio pairs for real (#206), through
// POST /radio/pair and an Owner's claim in the Portal (paired-world.mjs).
//
//   PATCH  /radios/<ref>                         {"name"} renames it; {"channels"} sets its Channels
//   DELETE /radios/<ref>                         removes it (#206), and now closes it on every Channel
//   GET    /channels/<ref>/members               the Radios with the Channel, and `on` if on it now
//   PUT    /channels/<ref>/members/<radio ref>   adds the Radio to the Channel
//   DELETE /channels/<ref>/members/<radio ref>   takes the Radio off it
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { world, clock, B, FIRST, WS } from "./paired-world.mjs";

const OWNER = "chris@example.com";
const heard = (ws) => ws.sent.filter((m) => m.t === "channels").length;

let time;
afterEach(() => time?.restore());

async function setUp() {
  time = clock();
  const w = await world();
  const kitchen = await w.make("kitchen");
  const hall = await w.make("hall");
  const shed = await w.make("shed");
  const radio = await w.pair("Kitchen R1", [kitchen.ref, hall.ref]);
  const puck = await w.pair("Puck", [hall.ref]);
  /** A Portal call in the first Account, as its Owner unless `as` says. */
  const portal = async (path, method = "GET", body, as = OWNER) => {
    const r = await w.call(`/portal/api${path}`, { method, body, as, headers: { "Pops-Account": FIRST } });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  /** The Radio's list, a second after its last. */
  const list = async (who = radio, headers = {}) => {
    time.tick();
    return who.call("/radio/channels", { headers });
  };
  /** The Radio joins a Channel by reference; its connection there. */
  const join = async (c, who = radio) => {
    const r = await who.call(`/ref/${c.ref}/ws`, { headers: WS });
    assert.equal(r.status, 101, `joins ${c.name}`);
    return w.object(c.name).sockets.at(-1);
  };
  const entries = () => w.register(FIRST).changes(500).reverse();
  return { w, kitchen, hall, shed, radio, puck, portal, list, join, entries };
}

const names = async (r) => (await r.json()).list.map((c) => c.name);

test("setting a Radio's Channels: its list and ETag change, it hears channels where it is, and one entry", async () => {
  const s = await setUp();
  const onHall = await s.join(s.hall);
  const before = await s.list();
  const tag = before.headers.get("ETag");
  const n = s.entries().length;

  const r = await s.portal(`/radios/${s.radio.ref}`, "PATCH", { channels: [s.shed.ref, s.kitchen.ref] });
  assert.equal(r.status, 200);
  // Kept in the Account's order, which is the order on the Radio (RFC 0004, "The order").
  assert.deepEqual(r.body.channels, [{ ref: s.kitchen.ref, name: "kitchen" }, { ref: s.shed.ref, name: "shed" }]);
  assert.equal(r.body.name, "Kitchen R1");
  assert.equal(r.body.key, undefined, "never its key");

  const after = await s.list(s.radio, { "If-None-Match": tag });
  assert.equal(after.status, 200, "the old ETag no longer matches");
  assert.notEqual(after.headers.get("ETag"), tag);
  assert.deepEqual(await names(after), ["kitchen", "shed"]);
  assert.equal(heard(onHall), 1, "on hall, which it has just been taken off");
  assert.deepEqual(s.entries().slice(n).map(({ at, ...e }) => e), [
    { admin: OWNER, action: "changed Radio Channels", ref: s.radio.ref, name: "Kitchen R1", order: ["kitchen", "shed"] },
  ]);
});

test("renaming a Radio: its list says the new name, it hears channels, and its next join is by that name", async () => {
  const s = await setUp();
  const onKitchen = await s.join(s.kitchen);
  const tag = (await s.list()).headers.get("ETag");
  const n = s.entries().length;
  const r = await s.portal(`/radios/${s.radio.ref}`, "PATCH", { name: "Nana's R1" });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, "Nana's R1");
  const after = await s.list(s.radio, { "If-None-Match": tag });
  assert.equal(after.status, 200);
  assert.equal((await after.json()).radio, "Nana's R1");
  assert.equal(heard(onKitchen), 1);
  await s.join(s.hall);
  const pop = await s.w.object("hall").join("Pop");
  assert.deepEqual(pop.sent[0].members.map((m) => m.name), ["Nana's R1", "Pop"]);
  assert.deepEqual(s.entries().slice(n).map(({ at, ...e }) => e), [
    { admin: OWNER, action: "renamed Radio", ref: s.radio.ref, name: "Nana's R1", from: "Kitchen R1" },
  ]);
});

test("removing a Radio: its connections close, a join by name stays, its next signed request is 410, and one entry", async () => {
  const s = await setUp();
  const onKitchen = await s.join(s.kitchen);
  const onHall = await s.join(s.hall);
  const pop = await s.w.object("kitchen").join("Pop");
  const n = s.entries().length;
  assert.equal((await s.portal(`/radios/${s.radio.ref}`, "DELETE")).status, 204);
  assert.equal(onKitchen.readyState, 3, "closed on kitchen");
  assert.equal(onHall.readyState, 3, "and on hall");
  assert.equal(pop.readyState, 1, "a join by name stays");
  assert.deepEqual(pop.sent.at(-1), { t: "member", id: 1, name: "Kitchen R1", present: false });
  const listed = await s.list();
  assert.equal(listed.status, 410);
  assert.equal((await s.radio.call(`/ref/${s.kitchen.ref}/ws`, { headers: WS })).status, 410);
  assert.deepEqual(s.entries().slice(n).map((e) => [e.action, e.name]), [["removed Radio", "Kitchen R1"]]);
});

test("a Channel's Members: the Radios with it, by name, and which are on it now", async () => {
  const s = await setUp();
  await s.join(s.hall, s.puck);
  const r = await s.portal(`/channels/${s.hall.ref}/members`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    list: [
      { ref: s.radio.ref, name: "Kitchen R1", model: "R1", person: null, on: false },
      { ref: s.puck.ref, name: "Puck", model: "R1", person: null, on: true },
    ],
  });
  assert.deepEqual((await s.portal(`/channels/${s.shed.ref}/members`)).body, { list: [] });
  assert.equal((await s.portal(`/channels/${"d".repeat(32)}/members`)).status, 404);
});

test("from the Channel's side: adding a Radio puts the Channel on its list; taking it off removes it; each tells it once, one entry each", async () => {
  const s = await setUp();
  const onKitchen = await s.join(s.kitchen);
  const n = s.entries().length;

  const added = await s.portal(`/channels/${s.shed.ref}/members/${s.radio.ref}`, "PUT");
  assert.equal(added.status, 200);
  assert.deepEqual(added.body.channels.map((c) => c.name), ["kitchen", "hall", "shed"]);
  assert.deepEqual(await names(await s.list()), ["kitchen", "hall", "shed"]);
  assert.equal(heard(onKitchen), 1);

  const off = await s.portal(`/channels/${s.kitchen.ref}/members/${s.radio.ref}`, "DELETE");
  assert.equal(off.status, 200);
  assert.deepEqual(await names(await s.list()), ["hall", "shed"]);
  assert.equal(heard(onKitchen), 2, "on kitchen, which it has just been taken off");
  assert.deepEqual((await s.portal(`/channels/${s.kitchen.ref}/members`)).body, { list: [] });

  // Again: nothing changes, so nothing is written and nobody told.
  assert.equal((await s.portal(`/channels/${s.shed.ref}/members/${s.radio.ref}`, "PUT")).status, 200);
  assert.equal((await s.portal(`/channels/${s.kitchen.ref}/members/${s.radio.ref}`, "DELETE")).status, 200);
  assert.equal(heard(onKitchen), 2);
  assert.deepEqual(s.entries().slice(n).map((e) => [e.action, e.order]), [
    ["changed Radio Channels", ["kitchen", "hall", "shed"]],
    ["changed Radio Channels", ["hall", "shed"]],
  ]);
});

// #280 asked for "last on that Radio's wheel"; #207's list is the Account's order (RFC 0004,
// "The order"), so a Channel added from its side goes where the Account has it.
test("a Channel added from its side takes its place in the Account's order, not last", async () => {
  const s = await setUp();
  const r = await s.portal(`/channels/${s.kitchen.ref}/members/${s.puck.ref}`, "PUT");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.channels.map((c) => c.name), ["kitchen", "hall"]);
  assert.deepEqual(await names(await s.list(s.puck)), ["kitchen", "hall"]);
});

test("taking a Radio off its last Channel leaves it paired with none: its list is empty and it shows a code again", async () => {
  const s = await setUp();
  assert.equal((await s.portal(`/radios/${s.puck.ref}`, "PATCH", { channels: [] })).status, 200);
  const r = await s.list(s.puck);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).list, []);
  assert.deepEqual(s.entries().at(-1).order, []);
});

test("an archived Channel the Radio is on stays on it through an edit, and comes back with the Channel", async () => {
  const s = await setUp();
  const reg = s.w.register(FIRST);
  assert.equal((await s.portal(`/channels/${s.hall.ref}`, "PATCH", { archived: true })).status, 200);
  assert.equal((await s.portal(`/radios/${s.radio.ref}`, "PATCH", { channels: [s.kitchen.ref, s.shed.ref] })).status, 200);
  assert.equal((await s.portal(`/channels/${s.hall.ref}`, "PATCH", { archived: false })).status, 200);
  assert.deepEqual(reg.listRadios().find((r) => r.ref === s.radio.ref).channels.map((c) => c.name), ["kitchen", "hall", "shed"]);
});

test("a change that changes nothing writes nothing and tells nobody", async () => {
  const s = await setUp();
  const onKitchen = await s.join(s.kitchen);
  const n = s.entries().length;
  assert.equal((await s.portal(`/radios/${s.radio.ref}`, "PATCH", { name: "Kitchen R1" })).status, 200);
  assert.equal((await s.portal(`/radios/${s.radio.ref}`, "PATCH", { channels: [s.hall.ref, s.kitchen.ref] })).status, 200);
  assert.equal(heard(onKitchen), 0);
  assert.equal(s.entries().length, n);
});

test("refused changes write nothing and tell nobody", async () => {
  const s = await setUp();
  const onKitchen = await s.join(s.kitchen);
  await s.portal(`/channels/${s.shed.ref}`, "PATCH", { archived: true });
  const n = s.entries().length;
  const nobody = "c".repeat(32);
  const cases = [
    [`/radios/${s.radio.ref}`, "PATCH", { name: "Puck" }, 409],
    [`/radios/${s.radio.ref}`, "PATCH", { name: "" }, 400],
    [`/radios/${s.radio.ref}`, "PATCH", { name: "x".repeat(33) }, 400],
    [`/radios/${s.radio.ref}`, "PATCH", { name: "a\tb" }, 400],
    [`/radios/${s.radio.ref}`, "PATCH", { name: "A", channels: [] }, 400],
    [`/radios/${s.radio.ref}`, "PATCH", {}, 400],
    [`/radios/${s.radio.ref}`, "PATCH", { channels: "kitchen" }, 400],
    [`/radios/${s.radio.ref}`, "PATCH", { channels: [s.kitchen.ref, s.kitchen.ref] }, 400],
    [`/radios/${s.radio.ref}`, "PATCH", { channels: ["d".repeat(32)] }, 400],
    [`/radios/${s.radio.ref}`, "PATCH", { channels: [s.shed.ref] }, 400], // archived
    [`/radios/${nobody}`, "PATCH", { name: "Den" }, 404],
    [`/channels/${"d".repeat(32)}/members/${s.radio.ref}`, "PUT", undefined, 404],
    [`/channels/${s.kitchen.ref}/members/${nobody}`, "PUT", undefined, 404],
    [`/channels/${s.shed.ref}/members/${s.radio.ref}`, "PUT", undefined, 400], // archived
    [`/channels/${s.kitchen.ref}/members/${s.radio.ref}`, "POST", undefined, 405],
    [`/radios/${s.radio.ref}`, "PUT", { name: "Den" }, 405],
  ];
  for (const [path, method, body, status] of cases) {
    const r = await s.portal(path, method, body);
    assert.equal(r.status, status, `${method} ${path} ${JSON.stringify(body)}: ${JSON.stringify(r.body)}`);
  }
  assert.equal(heard(onKitchen), 0);
  assert.equal(s.entries().length, n);
});

test("a removed Radio can't be changed or added to a Channel", async () => {
  const s = await setUp();
  await s.portal(`/radios/${s.radio.ref}`, "DELETE");
  const n = s.entries().length;
  assert.equal((await s.portal(`/radios/${s.radio.ref}`, "PATCH", { name: "Back" })).status, 404);
  assert.equal((await s.portal(`/channels/${s.shed.ref}/members/${s.radio.ref}`, "PUT")).status, 404);
  assert.deepEqual((await s.portal(`/channels/${s.kitchen.ref}/members`)).body, { list: [] });
  assert.equal(s.entries().length, n);
});

test("only an Owner or Admin: a Person with no role is 403 on every one, and nothing is written", async () => {
  const s = await setUp();
  await s.w.seat("pat@example.com", FIRST, "none");
  await s.w.seat("ada@example.com", FIRST, "admin");
  const n = s.entries().length;
  const asks = [
    [`/radios/${s.radio.ref}`, "PATCH", { name: "Den" }],
    [`/channels/${s.kitchen.ref}/members`, "GET"],
    [`/channels/${s.shed.ref}/members/${s.radio.ref}`, "PUT"],
    [`/channels/${s.kitchen.ref}/members/${s.radio.ref}`, "DELETE"],
  ];
  for (const [path, method, body] of asks) assert.equal((await s.portal(path, method, body, "pat@example.com")).status, 403, `${method} ${path}`);
  assert.equal(s.entries().length, n);
  // An Admin may.
  assert.equal((await s.portal(`/radios/${s.radio.ref}`, "PATCH", { name: "Den" }, "ada@example.com")).status, 200);
});

test("another Account's Owner can't reach these Radios or Channels, and nothing changes", async () => {
  const s = await setUp();
  const n = s.entries().length;
  const bea = async (path, method, body) => (await s.w.call(`/portal/api${path}`, { method, body, as: "bea@example.com", headers: { "Pops-Account": B } })).status;
  assert.equal(await bea(`/radios/${s.radio.ref}`, "PATCH", { name: "Mine" }), 404);
  assert.equal(await bea(`/channels/${s.kitchen.ref}/members`, "GET"), 404);
  assert.equal(await bea(`/channels/${s.kitchen.ref}/members/${s.radio.ref}`, "DELETE"), 404);
  assert.equal(s.entries().length, n);
  assert.equal(s.w.register(FIRST).listRadios().find((r) => r.ref === s.radio.ref).name, "Kitchen R1");
});

test("the same routes under /admin, with the test token, act in the first Account as `local`", async () => {
  const s = await setUp();
  const admin = (path, method = "GET", body) => s.w.call(`/admin${path}`, { method, body, token: "the-test-token" });
  assert.equal((await admin(`/radios/${s.radio.ref}`, "PATCH", { name: "Den R1" })).status, 200);
  assert.equal((await admin(`/channels/${s.shed.ref}/members/${s.radio.ref}`, "PUT")).status, 200);
  assert.deepEqual((await (await admin(`/channels/${s.shed.ref}/members`)).json()).list.map((m) => m.name), ["Den R1"]);
  assert.deepEqual(s.entries().slice(-2).map((e) => [e.admin, e.action]), [["local", "renamed Radio"], ["local", "changed Radio Channels"]]);
});
