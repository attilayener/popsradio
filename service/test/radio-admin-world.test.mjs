// An Admin's changes to a paired Radio (#280), as the Radio meets them: over the real
// Account, the real Channel objects (on fake-channel's storage), #207's Channel list,
// joins by reference and changed(). Pairing (#206) is paired-world's stand-in, and the
// Radio store a stand-in over the same records. TEMPORARY(#206): the stand-in answers a
// removed key 410, as #206's check will; once #206 lands this runs over its store.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, KEY, SIGNED, TOKEN } from "./paired-world.mjs";

const { radioChannels, changed } = await import("../src/channel-list.ts");
const { joinByReference } = await import("../src/by-reference.ts");
const { radioRoutes, memberRoutes, radioLinks } = await import("../src/radios.ts");

const RADIO = `radio-${KEY.slice(0, 4)}`; // paired-world's reference for KEY
const WS = { Upgrade: "websocket", "Sec-WebSocket-Protocol": "overline.v1" };
const heard = (ws) => ws.sent.filter((m) => m.t === "channels").length;

async function setUp() {
  const w = await world();
  const kitchen = await w.make("kitchen");
  const hall = await w.make("hall");
  const shed = await w.make("shed");
  w.pair("Kitchen R1", [kitchen.ref, hall.ref]);
  const state = (r) => r.state ?? "paired";
  const find = (ref) => [...w.radios.values()].find((r) => r.ref === ref);
  // The Radio store, over paired-world's records (by key), as #206's will be one store.
  w.reg.radioStore = {
    byRef: (ref) => (find(ref) ? { ...structuredClone(find(ref)), state: state(find(ref)) } : undefined),
    byName: (name) => [...w.radios.values()].find((r) => r.name === name && state(r) !== "removed"),
    save: (r) => void w.radios.set(r.key, structuredClone(r)),
    paired: () => [...w.radios.values()].filter((r) => state(r) === "paired").map((r) => ({ ...r, state: "paired" })),
  };
  // Pairing, as #206 will answer: a removed key is 410, and no longer a paired Radio.
  const pairing = {
    ...w.pairing,
    radios: async () => (await w.pairing.radios()).filter((r) => state(r) === "paired"),
    async verify(...a) {
      const v = await w.pairing.verify(...a);
      return v.radio && state(v.radio) === "removed" ? { status: 410, error: "removed" } : v;
    },
  };
  const links = { ...radioLinks(w.env), changed: (change) => changed(w.env, change, pairing) };
  const request = (method, body) => new Request("https://x/", { method, ...(body && { body: JSON.stringify(body) }) });
  const radios = (method, path, body) => radioRoutes(request(method, body), w.env, path, "local", links);
  const members = (method, channel, path) => memberRoutes(request(method), w.env, channel, path, "local", links);
  const list = async (headers = {}) => {
    const url = new URL(`https://pops-api.example/radio/channels?${SIGNED}`);
    return radioChannels(new Request(url, { headers }), w.env, url, pairing);
  };
  /** The Radio joins a Channel by reference, as RFC 0004 says: its socket there. */
  const join = async (ref) => {
    const url = new URL(`https://pops-api.example/ref/${ref}/ws?token=${TOKEN}&${SIGNED}`);
    const r = await joinByReference(new Request(url, { headers: WS }), w.env, url, pairing);
    return r.status === 101 ? w.object(ref).ch.ctx.getWebSockets().at(-1) : r;
  };
  const recorded = (n = 0) => w.reg.changes(500).reverse().slice(n);
  return { w, kitchen, hall, shed, radios, members, list, join, recorded };
}

test("changing a Radio's Channels and order: its list and ETag change, and it hears channels where it is", async () => {
  const s = await setUp();
  const ws = await s.join(s.hall.ref);
  const before = await s.list();
  const tag = before.headers.get("ETag");
  const n = s.recorded().length;

  const r = await s.radios("PATCH", `/${RADIO}`, { channels: [s.shed.ref, s.kitchen.ref] });
  assert.equal(r.status, 200);
  const after = await s.list({ "If-None-Match": tag });
  assert.equal(after.status, 200, "the old ETag no longer matches");
  assert.notEqual(after.headers.get("ETag"), tag);
  // The list is the Account's order with only its Channels (RFC 0004, "The order").
  assert.deepEqual((await after.json()).list.map((c) => c.name), ["kitchen", "shed"]);
  assert.equal(heard(ws), 1, "on hall, which it has just been taken off");
  assert.deepEqual(s.recorded(n).map((e) => [e.action, e.order]), [["channels changed", ["shed", "kitchen"]]]);
});

test("renaming a Radio: its list says the new name, it hears channels, and its next join is by that name", async () => {
  const s = await setUp();
  const ws = await s.join(s.kitchen.ref);
  const tag = (await s.list()).headers.get("ETag");
  assert.equal((await s.radios("PATCH", `/${RADIO}`, { name: "Den R1" })).status, 200);
  const after = await s.list({ "If-None-Match": tag });
  assert.equal(after.status, 200);
  assert.equal((await after.json()).radio, "Den R1");
  assert.equal(heard(ws), 1);
  const again = await s.join(s.hall.ref);
  assert.deepEqual(again.sent[0].members.map((m) => m.name), ["Den R1"]);
});

test("removing a Radio: its connection is closed, its next signed request is 410, and one entry", async () => {
  const s = await setUp();
  const ws = await s.join(s.kitchen.ref);
  const pop = await s.w.object(s.kitchen.ref).join("Pop");
  const n = s.recorded().length;
  assert.equal((await s.radios("DELETE", `/${RADIO}`)).status, 204);
  assert.equal(ws.readyState, 3, "closed");
  assert.equal(pop.readyState, 1, "a join by name stays");
  assert.deepEqual(pop.sent.at(-1), { t: "member", id: 1, name: "Kitchen R1", present: false });
  assert.equal((await s.list()).status, 410);
  const rejoin = await s.join(s.kitchen.ref);
  assert.equal(rejoin.status, 410);
  assert.deepEqual(s.recorded(n).map((e) => e.action), ["removed"]);
});

test("from the Channel's side: adding the Radio puts the Channel last on its list; taking it off removes it; each tells it once", async () => {
  const s = await setUp();
  const ws = await s.join(s.kitchen.ref);
  const n = s.recorded().length;
  const members = async () => (await (await s.members("GET", s.kitchen.ref, "")).json()).list;
  assert.deepEqual(await members(), [{ ref: RADIO, name: "Kitchen R1", on: true }]);

  // shed is last in the Account's order too, so the list shows it last.
  assert.equal((await s.members("PUT", s.shed.ref, `/${RADIO}`)).status, 200);
  assert.deepEqual((await (await s.list()).json()).list.map((c) => c.name), ["kitchen", "hall", "shed"]);
  assert.equal(heard(ws), 1);

  assert.equal((await s.members("DELETE", s.kitchen.ref, `/${RADIO}`)).status, 200);
  assert.deepEqual((await (await s.list()).json()).list.map((c) => c.name), ["hall", "shed"]);
  assert.equal(heard(ws), 2, "on kitchen, which it has just been taken off");
  assert.deepEqual(await members(), []);

  assert.deepEqual(s.recorded(n).map((e) => [e.action, e.order]), [
    ["channels changed", ["kitchen", "hall", "shed"]],
    ["channels changed", ["hall", "shed"]],
  ]);
});

test("a refused change tells nobody and writes nothing", async () => {
  const s = await setUp();
  const ws = await s.join(s.kitchen.ref);
  const n = s.recorded().length;
  assert.equal((await s.radios("PATCH", `/${RADIO}`, { channels: ["nope"] })).status, 400);
  assert.equal((await s.members("PUT", "f".repeat(32), `/${RADIO}`)).status, 404);
  assert.equal(heard(ws), 0);
  assert.equal(s.recorded().length, n);
});
