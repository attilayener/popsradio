// Waking a Radio (#312, RFC 0005, protocol "Waking a Radio"): a paired Radio registers its
// Push to Talk token for one of its Channels with POST /radio/push, and when a Turn is
// granted there the service pushes to each registered Radio that isn't on the Channel.
// The real Worker, registers and Channel objects (paired-world.mjs), with a fake APNs as
// the APNS stand-in: it records each push and answers as the test says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world, clock, B, FIRST, TOKEN, WS } from "./paired-world.mjs";

const OWNER = "chris@example.com";
const TOKEN_A = "a1".repeat(32);
const TOKEN_B = "b2".repeat(32);

/** A fake APNs: every push it was handed, in order. `answer(push)` says what APNs answers; 200 by default. */
function fakeApns(answer = () => ({ status: 200 })) {
  const sent = [];
  return { sent, send: async (push) => (sent.push(push), answer(push)) };
}

/** A world with a kitchen Channel, the fake APNs, and Kitchen R1 paired on the kitchen and the hall. */
async function kitchen(apns = fakeApns()) {
  const w = await world();
  w.env.APNS = apns;
  const k = await w.make("kitchen");
  const hall = await w.make("hall");
  const radio = await w.pair("Kitchen R1", [k.ref, hall.ref]);
  return { w, apns, kitchen: k, hall, radio };
}

/** POST /radio/push from `radio`, with `body` (an object, sent as JSON, or a string as it is). */
async function register(radio, body) {
  const rawBody = typeof body === "string" ? body : JSON.stringify(body);
  return radio.call("/radio/push", { method: "POST", rawBody, headers: { "Content-Type": "application/json" } });
}

const ptt = (ref, token = TOKEN_A, env = "production") => ({ kind: "apns-ptt", token, env, ref });
const answer = async (r) => `${r.status} ${JSON.stringify(await r.json())}`;

/** Pop joins the kitchen by name, as the test token, and takes the Floor. Pop's socket. */
async function turn(w, name = "kitchen", who = "Pop") {
  const joined = await w.call(`/channel/${name}/ws?name=${who}`, { token: TOKEN, headers: WS });
  assert.equal(joined.status, 101, `${who} joins`);
  const ch = w.object(name);
  const pop = ch.sockets.at(-1);
  await ch.ch.webSocketMessage(pop, JSON.stringify({ t: "floor" }));
  await ch.settle();
  return pop;
}

test("a paired Radio registers a token for one of its Channels, and it is kept with the Radio", async () => {
  const { w, kitchen: k, radio } = await kitchen();
  const r = await register(radio, ptt(k.ref));
  assert.equal(r.status, 200);
  assert.ok(r.headers.get("Date"), "every answer carries Date");
  assert.deepEqual(await r.json(), { state: "registered" });
  assert.deepEqual(w.register(FIRST).pushTokens(), [{ radio: radio.ref, kind: "apns-ptt", token: TOKEN_A, env: "production", ref: k.ref }]);
});

test("a new registration replaces the old one, whatever its env or ref; null clears it, and clearing none is fine", async () => {
  const { w, kitchen: k, hall, radio } = await kitchen();
  assert.equal((await register(radio, ptt(k.ref))).status, 200);
  assert.equal((await register(radio, ptt(hall.ref, TOKEN_B, "sandbox"))).status, 200);
  assert.deepEqual(w.register(FIRST).pushTokens(), [{ radio: radio.ref, kind: "apns-ptt", token: TOKEN_B, env: "sandbox", ref: hall.ref }]);
  assert.equal(await answer(await register(radio, { kind: "apns-ptt", token: null })), '200 {"state":"cleared"}');
  assert.deepEqual(w.register(FIRST).pushTokens(), []);
  assert.equal(await answer(await register(radio, { kind: "apns-ptt", token: null })), '200 {"state":"cleared"}');
});

test("a body that breaks the rules is 400 Bad push, and keeps nothing", async () => {
  const { w, kitchen: k, radio } = await kitchen();
  const bad = [
    "not json",
    "null",
    { ...ptt(k.ref), kind: "fcm" },
    { token: TOKEN_A, env: "production", ref: k.ref },
    { ...ptt(k.ref), token: "AB12" }, // not lower case
    { ...ptt(k.ref), token: "a" }, // under 2
    { ...ptt(k.ref), token: "a".repeat(401) },
    { ...ptt(k.ref), token: "xyz1" },
    { ...ptt(k.ref), token: 12 },
    { ...ptt(k.ref), env: "staging" },
    { kind: "apns-ptt", token: TOKEN_A, ref: k.ref },
    { kind: "apns-ptt", token: TOKEN_A, env: "production" },
    { ...ptt(k.ref), ref: 7 },
  ];
  for (const body of bad) assert.equal(await answer(await register(radio, body)), '400 {"error":"Bad push"}', JSON.stringify(body));
  assert.deepEqual(w.register(FIRST).pushTokens(), []);
});

test("a ref not on the Radio's list is 404 No such Channel: another Account's, an unknown one, or one it isn't on", async () => {
  const { w, radio } = await kitchen();
  const garden = await w.make("garden"); // in the Account, not on the Radio
  const theirs = await w.make("kitchen", B);
  for (const ref of [garden.ref, theirs.ref, "f".repeat(32)]) {
    assert.equal(await answer(await register(radio, ptt(ref))), '404 {"error":"No such Channel"}', ref);
  }
  assert.deepEqual(w.register(FIRST).pushTokens(), []);
  assert.deepEqual(w.register(B).pushTokens(), []);
});

test("only a paired Radio's own key registers: unsigned, a Person, and a removed key are refused", async () => {
  const { w, kitchen: k, radio } = await kitchen();
  const body = JSON.stringify(ptt(k.ref));
  assert.equal((await w.call("/radio/push", { method: "POST", rawBody: body, token: TOKEN })).status, 400);
  assert.equal((await w.call("/radio/push", { method: "POST", rawBody: body, as: OWNER })).status, 401);
  assert.equal((await w.call(`/portal/api/radios/${radio.ref}`, { method: "DELETE", as: OWNER })).status, 204);
  assert.equal(await answer(await register(radio, ptt(k.ref))), '410 {"error":"Removed"}');
  assert.equal((await w.call("/radio/push", { token: TOKEN })).status, 405);
});

test("more than 10 a minute from one key is 429 Too many, with Retry-After", async () => {
  const { kitchen: k, radio } = await kitchen();
  const time = clock();
  try {
    for (let i = 0; i < 10; i++) assert.equal((await register(radio, ptt(k.ref))).status, 200, `registration ${i + 1}`);
    const r = await register(radio, ptt(k.ref));
    assert.equal(r.status, 429);
    assert.deepEqual(await r.json(), { error: "Too many" });
    assert.ok(Number(r.headers.get("Retry-After")) >= 1);
    time.tick(60_001);
    assert.equal((await register(radio, ptt(k.ref))).status, 200, "a minute on");
  } finally {
    time.restore();
  }
});

test("a Turn's start pushes once to each registered Radio off the Channel, and to none on it", async () => {
  const { w, apns, kitchen: k, radio } = await kitchen();
  const den = await w.pair("Den R1", [k.ref]);
  const hallway = await w.pair("Hallway R1", [k.ref]);
  assert.equal((await register(radio, ptt(k.ref, TOKEN_A))).status, 200);
  assert.equal((await register(den, ptt(k.ref, TOKEN_B, "sandbox"))).status, 200);
  assert.equal((await register(hallway, ptt(k.ref, "c3".repeat(32)))).status, 200);
  // The Hallway R1 is on the kitchen now, by reference: it hears the Turn already.
  assert.equal((await hallway.call(`/ref/${k.ref}/ws`, { headers: WS })).status, 101);

  const pop = await turn(w);
  assert.deepEqual(pop.sent.at(-1), { t: "granted" });
  assert.deepEqual(
    apns.sent.map((p) => [p.token, p.env, p.payload]).sort(),
    [
      [TOKEN_A, "production", { ref: k.ref }],
      [TOKEN_B, "sandbox", { ref: k.ref }],
    ],
  );

  // Asking again while holding the Floor is the same Turn: no second push.
  await w.object("kitchen").ch.webSocketMessage(pop, JSON.stringify({ t: "floor" }));
  await w.object("kitchen").settle();
  assert.equal(apns.sent.length, 2);

  // The next Turn pushes again.
  await w.object("kitchen").ch.webSocketMessage(pop, JSON.stringify({ t: "end" }));
  await w.object("kitchen").ch.webSocketMessage(pop, JSON.stringify({ t: "floor" }));
  await w.object("kitchen").settle();
  assert.equal(apns.sent.length, 4);
});

test("a Talker on the Channel by reference is never pushed to; a Turn on another Channel pushes nothing", async () => {
  const { w, apns, kitchen: k, hall, radio } = await kitchen();
  assert.equal((await register(radio, ptt(hall.ref))).status, 200);
  assert.equal((await radio.call(`/ref/${hall.ref}/ws`, { headers: WS })).status, 101);
  const ch = w.object("hall");
  const me = ch.sockets.at(-1);
  await ch.ch.webSocketMessage(me, JSON.stringify({ t: "floor" }));
  await ch.settle();
  assert.deepEqual(apns.sent, [], "the Talker's own Radio");
  await turn(w, "kitchen");
  assert.deepEqual(apns.sent, [], "a Turn on the kitchen doesn't wake a Radio registered for the hall");
  assert.ok(k.ref);
});

test("granted is never held up by the push", async () => {
  const never = { sent: [], send: (push) => (never.sent.push(push), new Promise(() => {})) };
  const { w, kitchen: k, radio } = await kitchen(never);
  assert.equal((await register(radio, ptt(k.ref))).status, 200);
  const joined = await w.call("/channel/kitchen/ws?name=Pop", { token: TOKEN, headers: WS });
  assert.equal(joined.status, 101);
  const ch = w.object("kitchen");
  const pop = ch.sockets.at(-1);
  await ch.ch.webSocketMessage(pop, JSON.stringify({ t: "floor" }));
  assert.deepEqual(pop.sent.at(-1), { t: "granted" }, "granted is out while APNs hasn't answered");
});

test("a removed Radio's token is gone", async () => {
  const { w, apns, kitchen: k, radio } = await kitchen();
  assert.equal((await register(radio, ptt(k.ref))).status, 200);
  assert.equal((await w.call(`/portal/api/radios/${radio.ref}`, { method: "DELETE", as: OWNER })).status, 204);
  assert.deepEqual(w.register(FIRST).pushTokens(), []);
  await turn(w);
  assert.deepEqual(apns.sent, []);
});

test("a Radio removed with its Person, or signed out by them, has its token forgotten too", async () => {
  const { w, kitchen: k, radio } = await kitchen();
  const den = await w.pair("Den R1", [k.ref]);
  await w.seat("ada@example.com", FIRST, "admin"); // an Admin has every Channel, so linking keeps the kitchen on the list
  for (const r of [radio, den]) {
    const linked = await w.call(`/portal/api/radios/${r.ref}/person`, { method: "PUT", as: OWNER, body: { who: "ada@example.com", confirm: true } });
    assert.equal(linked.status, 200);
  }
  assert.equal((await register(radio, ptt(k.ref, TOKEN_A))).status, 200);
  assert.equal((await register(den, ptt(k.ref, TOKEN_B))).status, 200);
  assert.equal((await w.call(`/portal/api/me/radios/${den.ref}`, { method: "DELETE", as: "ada@example.com" })).status, 204);
  assert.deepEqual(w.register(FIRST).pushTokens().map((t) => t.radio), [radio.ref], "signed out");
  assert.equal((await w.call(`/portal/api/people/${encodeURIComponent("ada@example.com")}`, { method: "DELETE", as: OWNER })).status, 204);
  assert.deepEqual(w.register(FIRST).pushTokens(), [], "removed with their Person");
});

test("the token is forgotten when its Channel leaves the Radio's list, and stays forgotten when it comes back", async () => {
  const { w, kitchen: k, hall, radio } = await kitchen();
  assert.equal((await register(radio, ptt(k.ref))).status, 200);
  const off = await w.call(`/portal/api/radios/${radio.ref}`, { method: "PATCH", as: OWNER, body: { channels: [hall.ref] } });
  assert.equal(off.status, 200);
  assert.deepEqual(w.register(FIRST).pushTokens(), []);
  const back = await w.call(`/portal/api/radios/${radio.ref}`, { method: "PATCH", as: OWNER, body: { channels: [k.ref, hall.ref] } });
  assert.equal(back.status, 200);
  assert.deepEqual(w.register(FIRST).pushTokens(), []);
});

test("archiving the Channel forgets its tokens; another Channel's stay", async () => {
  const { w, kitchen: k, hall, radio } = await kitchen();
  const den = await w.pair("Den R1", [hall.ref]);
  assert.equal((await register(radio, ptt(k.ref))).status, 200);
  assert.equal((await register(den, ptt(hall.ref, TOKEN_B))).status, 200);
  assert.equal((await w.call(`/portal/api/channels/${k.ref}`, { method: "PATCH", as: OWNER, body: { archived: true } })).status, 200);
  assert.deepEqual(w.register(FIRST).pushTokens().map((t) => t.radio), [den.ref]);
});

test("APNs answering 410, or 400 BadDeviceToken or DeviceTokenNotForTopic, forgets the token; other failures keep it", async () => {
  const answers = { [TOKEN_A]: { status: 410, reason: "Unregistered" }, [TOKEN_B]: { status: 400, reason: "BadDeviceToken" }, ["d4".repeat(32)]: { status: 400, reason: "DeviceTokenNotForTopic" } };
  const apns = fakeApns((p) => answers[p.token] ?? { status: 500, reason: "InternalServerError" });
  const { w, kitchen: k, radio } = await kitchen(apns);
  const radios = [radio, await w.pair("Den R1", [k.ref]), await w.pair("Loft R1", [k.ref]), await w.pair("Shed R1", [k.ref])];
  const tokens = [TOKEN_A, TOKEN_B, "d4".repeat(32), "e5".repeat(32)];
  for (const [i, r] of radios.entries()) assert.equal((await register(r, ptt(k.ref, tokens[i]))).status, 200);
  await turn(w);
  assert.equal(apns.sent.length, 4);
  assert.deepEqual(w.register(FIRST).pushTokens().map((t) => t.token), ["e5".repeat(32)]);
});

test("a token APNs refused is forgotten only if the Radio hasn't registered a new one since", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const apns = fakeApns(async () => (await gate, { status: 410 }));
  const { w, kitchen: k, radio } = await kitchen(apns);
  assert.equal((await register(radio, ptt(k.ref, TOKEN_A))).status, 200);
  const joined = await w.call("/channel/kitchen/ws?name=Pop", { token: TOKEN, headers: WS });
  assert.equal(joined.status, 101);
  const ch = w.object("kitchen");
  await ch.ch.webSocketMessage(ch.sockets.at(-1), JSON.stringify({ t: "floor" }));
  assert.equal((await register(radio, ptt(k.ref, TOKEN_B))).status, 200);
  release();
  await ch.settle();
  assert.deepEqual(w.register(FIRST).pushTokens().map((t) => t.token), [TOKEN_B]);
});

test("no more than 20 pushes a minute to one Radio; past that they are dropped", async () => {
  const { w, apns, kitchen: k, radio } = await kitchen();
  assert.equal((await register(radio, ptt(k.ref))).status, 200);
  const pop = await turn(w);
  const ch = w.object("kitchen");
  for (let i = 0; i < 24; i++) {
    await ch.ch.webSocketMessage(pop, JSON.stringify({ t: "end" }));
    await ch.ch.webSocketMessage(pop, JSON.stringify({ t: "floor" }));
  }
  await ch.settle();
  assert.equal(apns.sent.length, 20);
});

test("with no APNs key set, pushes are skipped with one log line, and the Turn goes on", async () => {
  const w = await world();
  const k = await w.make("kitchen");
  const radio = await w.pair("Kitchen R1", [k.ref]);
  assert.equal((await register(radio, ptt(k.ref))).status, 200);
  const logged = [];
  const [log, error] = [console.log, console.error];
  console.log = console.error = (...a) => logged.push(a.join(" "));
  try {
    const pop = await turn(w);
    assert.deepEqual(pop.sent.at(-1), { t: "granted" });
  } finally {
    [console.log, console.error] = [log, error];
  }
  const push = logged.filter((l) => l.includes("push"));
  assert.equal(push.length, 1, push.join("\n"));
  assert.match(push[0], /APNS_KEY_P8/);
  assert.ok(!push[0].includes(TOKEN_A), "never the token");
});
