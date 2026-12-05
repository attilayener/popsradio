// A closed Account (#447, RFC 0008, docs/protocol.md "Closed Accounts"): while a Steward has
// it suspended (#343) or an Owner is deleting it (#345), every connection on its Channels is
// closed with 1000 `closed`, and every request for it is answered 423 `Account closed` with
// Retry-After: 60, JSON or plain text as the endpoint is. Through the real Worker, directory
// and registers, with real Channel objects (fake-channel.mjs) and a stand-in clock.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { world as pairedWorld, clock, B, FIRST, TOKEN, WS } from "./paired-world.mjs";
import { testRadio } from "./pair-radio.mjs";

const STEWARD = "stew@example.com";
const DAY = 86_400_000;
const START = Date.parse("2026-12-05T21:14:00Z");
const ERASES = START + 30 * DAY;
const MAX = Number.MAX_SAFE_INTEGER;
const AUDIO = { "Content-Type": "audio/wav" };
const JSON_BODY = { "Content-Type": "application/json" };

let time;
afterEach(() => time?.restore());

/** `seconds` of silence as a WAV: 16 kHz mono 16-bit, as a Turn is sent. */
function wav(seconds) {
  const b = Buffer.alloc(44 + seconds * 32000);
  b.write("RIFF", 0);
  b.write("WAVE", 8);
  return b;
}

/** An answer as one line: its status, its Retry-After, and its body. */
const line = async (r) => `${r.status} ${r.headers.get("Retry-After") ?? "-"} ${(await r.text()).trim()}`;
const CLOSED_JSON = '423 60 {"error":"Account closed"}';
const CLOSED_TEXT = "423 60 Account closed";

/**
 * The first Account with a kitchen and a garden, and the Garden R1 paired on both; Bea's B
 * with a shed and its Shed R1; a Steward; the clock at START. `suspend` and `restore` the
 * first Account as the Steward; `startDeleting` and `cancel` as its Owner.
 */
async function closedWorld() {
  time = clock();
  const w = await pairedWorld();
  w.env.STEWARDS = STEWARD;
  w.clock.at = START;
  const kitchen = await w.make("kitchen");
  const garden = await w.make("garden");
  const shed = await w.make("shed", B);
  const gardenRadio = await w.pair("Garden R1", [garden.ref, kitchen.ref]);
  const shedRadio = await w.pair("Shed R1", [shed.ref], B);
  const objects = { kitchen: w.object("kitchen"), garden: w.object("garden"), shed: w.object("shed", B) };
  const steward = (path) => w.call(`/portal/api/beta/accounts/${encodeURIComponent(FIRST)}/${path}`, { method: "POST", as: STEWARD });
  const deletion = (method, account = FIRST, as = "chris@example.com") =>
    w.call("/portal/api/account/deletion", { method, as, headers: { "Pops-Account": account }, ...(method === "POST" && { body: { confirm: account } }) });
  const ok = async (r) => (assert.equal(r.status, 200, await r.clone().text()), r);
  return {
    w,
    kitchen,
    garden,
    shed,
    gardenRadio,
    shedRadio,
    objects,
    suspend: () => steward("suspend").then(ok),
    restore: () => steward("restore").then(ok),
    startDeleting: (account) => deletion("POST", account, account === B ? "bea@example.com" : undefined).then(ok),
    cancel: () => deletion("DELETE").then(ok),
    /** The Radio's Channel list, past its one-a-second limit. */
    list: (radio = gardenRadio) => (time.tick(), radio.call("/radio/channels")),
    joinByRef: (radio = gardenRadio, ref = garden.ref) => radio.call(`/ref/${ref}/ws`, { headers: WS }),
    joinByName: (channel = "kitchen") => w.call(`/channel/${channel}/ws?name=Pop`, { token: TOKEN, headers: WS }),
  };
}

for (const [how, close] of [
  ["suspending", (c) => c.suspend()],
  ["starting a deletion", (c) => c.startDeleting()],
]) {
  test(`${how} closes every connection on every Channel of the Account with 1000 closed, by reference and by name; another Account's stay on`, async () => {
    const c = await closedWorld();
    assert.equal((await c.joinByRef()).status, 101);
    const byRef = c.objects.garden.sockets.at(-1);
    assert.equal((await c.joinByName()).status, 101);
    const byName = c.objects.kitchen.sockets.at(-1);
    assert.equal((await c.joinByRef(c.shedRadio, c.shed.ref)).status, 101);
    const theirs = c.objects.shed.sockets.at(-1);

    await close(c);
    assert.deepEqual(byRef.closedWith, [1000, "closed"]);
    assert.deepEqual(byName.closedWith, [1000, "closed"]);
    assert.equal(theirs.closedWith, undefined, "B's Radio is still on");
  });
}

/** Every request the issue lists, from the Garden R1 or as the test token: what it asks, and what a closed Account answers. */
const REQUESTS = (c) => [
  ["GET /radio/channels", () => c.list(), CLOSED_JSON],
  ["the join by reference", () => c.joinByRef(), CLOSED_TEXT],
  ["the join by name", () => c.joinByName(), CLOSED_TEXT],
  ["/transcribe by reference", () => c.gardenRadio.call(`/transcribe?ref=${c.garden.ref}&who=1&spurt=1`, { method: "POST", rawBody: wav(1), headers: AUDIO }), CLOSED_JSON],
  ["/transcribe by name", () => c.w.call("/transcribe?channel=kitchen&who=1&spurt=1", { method: "POST", rawBody: wav(1), headers: AUDIO, token: TOKEN }), CLOSED_JSON],
  ["/transcribe with no Channel, signed", () => c.gardenRadio.call("/transcribe", { method: "POST", rawBody: wav(1), headers: AUDIO }), CLOSED_JSON],
  ["/transcribe with no Channel, as the test token", () => c.w.call("/transcribe", { method: "POST", rawBody: wav(1), headers: AUDIO, token: TOKEN }), CLOSED_JSON],
  ["/transcribe with bad parameters", () => c.w.call("/transcribe?channel=kitchen&who=x", { method: "POST", rawBody: wav(1), headers: AUDIO, token: TOKEN }), CLOSED_JSON],
  ["/transcripts by reference", () => c.gardenRadio.call(`/transcripts?ref=${c.garden.ref}&before=${MAX}`), CLOSED_JSON],
  ["/transcripts by name", () => c.w.call(`/transcripts?channel=kitchen&before=${MAX}`, { token: TOKEN }), CLOSED_JSON],
  [
    "POST /radio/push",
    () => c.gardenRadio.call("/radio/push", { method: "POST", rawBody: JSON.stringify({ kind: "apns-ptt", token: "a1".repeat(32), env: "production", ref: c.garden.ref }), headers: JSON_BODY }),
    CLOSED_JSON,
  ],
];

for (const [how, close] of [
  ["suspended", (c) => c.suspend()],
  ["being deleted", (c) => c.startDeleting()],
]) {
  test(`while ${how}, each request answers 423 Account closed with Retry-After: 60, and says nothing of why or when`, async () => {
    const c = await closedWorld();
    await close(c);
    for (const [what, ask, want] of REQUESTS(c)) {
      const r = await ask();
      const json = r.headers.get("Content-Type") ?? "";
      const got = await line(r);
      assert.equal(got, want, what);
      assert.doesNotMatch(got, /suspend|delet|archiv|20\d\d|January|December/i, what);
      if (want === CLOSED_JSON) assert.match(json, /application\/json/, what);
    }
    // Nothing was kept, and the Account's day has no Turns.
    assert.deepEqual(c.w.register(FIRST).pushTokens(), []);
    // Another Account's Radio carries on.
    assert.equal((await c.list(c.shedRadio)).status, 200);
    assert.equal((await c.joinByRef(c.shedRadio, c.shed.ref)).status, 101);
  });
}

test("/transcribe's 423 comes before Private's 409 and the quota's 429, and an unsigned Turn's audio is never read", async () => {
  const c = await closedWorld();
  // The kitchen is Private, and the Account's quota of a minute is used up.
  assert.equal((await c.joinByName()).status, 101);
  const pop = c.objects.kitchen.sockets.at(-1);
  await c.objects.kitchen.ch.webSocketMessage(pop, '{"t":"private","on":true}');
  const quota = await c.w.call(`/portal/api/beta/accounts/${encodeURIComponent(FIRST)}/quota`, { method: "PUT", as: STEWARD, body: { minutes: 1 } });
  assert.equal(quota.status, 200);
  const turn = (channel = "") => c.w.call(`/transcribe${channel && `?channel=${channel}&who=1&spurt=1`}`, { method: "POST", rawBody: wav(61), headers: AUDIO, token: TOKEN });
  assert.equal((await turn("kitchen")).status, 409);
  assert.equal((await turn()).status, 200, "a minute's Turn uses the quota up");
  assert.equal((await turn()).status, 429);

  await c.suspend();
  assert.equal(await line(await turn("kitchen")), CLOSED_JSON);
  assert.equal(await line(await turn("garden")), CLOSED_JSON);
  assert.equal(await line(await turn()), CLOSED_JSON);
  // A body that says if it was read.
  let read = false;
  const body = new ReadableStream({ pull: (ctl) => ((read = true), ctl.enqueue(wav(1)), ctl.close()) }, { highWaterMark: 0 });
  const r = await c.w.call("/transcribe?channel=kitchen&who=1&spurt=1", { method: "POST", rawBody: body, headers: AUDIO, token: TOKEN });
  assert.equal(await line(r), CLOSED_JSON);
  assert.equal(read, false, "the audio is never read");
});

test("the key comes first: a removed key still gets 410 and an unknown one 403; /radio/pair and /radio/sign-out answer as before", async () => {
  const c = await closedWorld();
  const removed = await c.w.pair("Old R1", [c.garden.ref]);
  const gone = await c.w.call(`/portal/api/radios/${removed.ref}`, { method: "DELETE", as: "chris@example.com", headers: { "Pops-Account": FIRST } });
  assert.equal(gone.status, 204);
  const stranger = await testRadio();
  const strangerCall = c.w.signer(stranger);
  const pairAgain = async (radio) => {
    time.tick(60_000); // past /radio/pair's own pace
    const body = JSON.stringify({ alg: "Ed25519", model: "R1" });
    const r = await c.w.signer(radio)("/radio/pair", { method: "POST", rawBody: body, headers: JSON_BODY });
    const { code, qr, expires, ...rest } = await r.json(); // a waiting key's code is new each time
    return { status: r.status, code: typeof code, ...rest };
  };
  const signOut = async (radio) => line(await radio.call("/radio/sign-out", { method: "POST", rawBody: "{}", headers: JSON_BODY }));
  const before = { pair: await pairAgain(c.gardenRadio.radio), stranger: await pairAgain(stranger), signOut: await signOut(c.gardenRadio) };

  await c.suspend();
  time.tick();
  assert.equal(await line(await removed.call("/radio/channels")), '410 - {"error":"Removed"}');
  assert.equal(await line(await removed.call(`/ref/${c.garden.ref}/ws`, { headers: WS })), "410 - Removed");
  time.tick();
  assert.equal((await strangerCall("/radio/channels")).status, 403);
  assert.equal(await line(await strangerCall(`/ref/${c.garden.ref}/ws`, { headers: WS })), "403 - Not paired");
  assert.deepEqual({ pair: await pairAgain(c.gardenRadio.radio), stranger: await pairAgain(stranger), signOut: await signOut(c.gardenRadio) }, before);
});

test("a join the Worker let through just before is refused by the Channel's object: 423 Account closed, before the Channel's own archived answer", async () => {
  const c = await closedWorld();
  await c.suspend();
  const late = await c.objects.kitchen.connect("Late", WS);
  assert.equal(await line(late), CLOSED_TEXT);
  await c.objects.kitchen.ch.setArchived(true, 1);
  assert.equal(await line(await c.objects.kitchen.connect("Later", WS, "&radio=abc")), CLOSED_TEXT);
});

test("no push goes out while the Account is closed", async () => {
  const c = await closedWorld();
  const apns = { sent: [], send: async (p) => (apns.sent.push(p), { status: 200 }) };
  c.w.env.APNS = apns;
  const reg = await c.gardenRadio.call("/radio/push", { method: "POST", rawBody: JSON.stringify({ kind: "apns-ptt", token: "a1".repeat(32), env: "production", ref: c.kitchen.ref }), headers: JSON_BODY });
  assert.equal(reg.status, 200);
  // Pop is on the kitchen, and the Account closes with the register alone, as if its Channels weren't told yet.
  assert.equal((await c.joinByName()).status, 101);
  const pop = c.objects.kitchen.sockets.at(-1);
  c.w.register(FIRST).setSuspended(true, STEWARD);
  await c.objects.kitchen.ch.webSocketMessage(pop, JSON.stringify({ t: "floor" }));
  await c.objects.kitchen.settle();
  assert.deepEqual(pop.sent.at(-1), { t: "granted" });
  assert.deepEqual(apns.sent, []);
  // Open again, the next Turn pushes.
  c.w.register(FIRST).setSuspended(false, STEWARD);
  await c.objects.kitchen.ch.webSocketMessage(pop, JSON.stringify({ t: "end" }));
  await c.objects.kitchen.ch.webSocketMessage(pop, JSON.stringify({ t: "floor" }));
  await c.objects.kitchen.settle();
  assert.equal(apns.sent.length, 1);
});

/** Each request's status, as REQUESTS lists them. */
const statuses = async (c) => {
  const got = {};
  for (const [what, ask] of REQUESTS(c)) got[what] = (await ask()).status;
  return got;
};

test("restoring, or cancelling the deletion, answers every request as before; restoring a suspension under a deletion still answers 423", async () => {
  const c = await closedWorld();
  const open = await statuses(c);
  assert.equal(open["GET /radio/channels"], 200);
  assert.equal(open["the join by reference"], 101);

  await c.suspend();
  await c.restore();
  assert.deepEqual(await statuses(c), open, "restored");

  await c.startDeleting();
  await c.cancel();
  assert.deepEqual(await statuses(c), open, "cancelled");

  // Both at once: undoing one leaves it closed.
  await c.startDeleting();
  await c.suspend();
  await c.restore();
  assert.equal(await line(await c.list()), CLOSED_JSON);
  assert.equal(await line(await c.joinByRef()), CLOSED_TEXT);
  await c.cancel();
  assert.deepEqual(await statuses(c), open, "neither");
});

test("/radio/channels never answers 404 or archived for a closed Account; a join names the Account, whatever the Channel", async () => {
  const c = await closedWorld();
  // Archive the garden while open, so the Account has an archived Channel and one in use.
  const archived = await c.w.call(`/portal/api/channels/${c.garden.ref}`, { method: "PATCH", as: "chris@example.com", headers: { "Pops-Account": FIRST }, body: { archived: true } });
  assert.equal(archived.status, 200);
  await c.suspend();
  assert.equal(await line(await c.list()), CLOSED_JSON);
  assert.equal(await line(await c.joinByRef()), CLOSED_TEXT);
  assert.equal(await line(await c.joinByRef(c.gardenRadio, c.shed.ref)), CLOSED_TEXT, "another Account's reference");
  assert.equal(await line(await c.joinByName("nowhere")), CLOSED_TEXT);
});

test("once the deletion's 30 days are up and it is erased, a signed request gets 403 Not paired", async () => {
  const c = await closedWorld();
  await c.startDeleting(B);
  assert.equal(await line(await c.list(c.shedRadio)), CLOSED_JSON);
  c.w.clock.at = ERASES;
  await c.w.env.DIRECTORY.get().alarm();
  assert.equal(await line(await c.list(c.shedRadio)), '403 - {"error":"Not paired"}');
  assert.equal(await line(await c.joinByRef(c.shedRadio, c.shed.ref)), "403 - Not paired");
  // The first Account's Radio never noticed.
  assert.equal((await c.list()).status, 200);
});
