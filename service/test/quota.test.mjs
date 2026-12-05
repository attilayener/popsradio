// The daily quota of transcribed minutes (#342, spec #327 "Quotas", RFC 0007), through the
// real Worker, directory and registers, with real Channel objects (fake-channel.mjs), a
// stand-in clock (CLOCK) and the stand-in transcriber (FAKE_TRANSCRIPT). Past the quota,
// /transcribe answers 429 `Transcripts paused` and every connection on every Channel of
// the Account hears {"t":"paused"}; Turns themselves never change. The day is 00:00 UTC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world as pairedWorld, B, FIRST, TOKEN, WS } from "./paired-world.mjs";

const STEWARD = "stew@example.com";
const AUDIO = { "Content-Type": "audio/wav" };
const MAX = Number.MAX_SAFE_INTEGER;
/** 21:14 UTC on 5 Dec 2026, as in RFC 0007's example; its 00:00 UTC next is 1796515200000. */
const EVENING = Date.parse("2026-12-05T21:14:00Z");
const MIDNIGHT = Date.parse("2026-12-06T00:00:00Z");

/** `seconds` of silence as a WAV: 16 kHz mono 16-bit, as a Turn is sent. */
function wav(seconds) {
  const b = Buffer.alloc(44 + seconds * 32000);
  b.write("RIFF", 0);
  b.write("WAVE", 8);
  return b;
}

/** The first Account with a kitchen and a garden, Bea's B with a shed, a Steward, and the clock at EVENING. */
async function quotaWorld() {
  const w = await pairedWorld();
  w.env.STEWARDS = STEWARD;
  w.clock.at = EVENING;
  await w.make("kitchen");
  await w.make("garden");
  await w.make("shed", B);
  await w.seat("ada@example.com", FIRST, "admin");
  await w.seat("pat@example.com", FIRST, "none");
  /** A Turn of `seconds` from Member `who` on the Channel `channel`, as the test token. */
  const say = (seconds, channel = "kitchen", who = 1) =>
    w.call(`/transcribe?channel=${channel}&who=${who}&spurt=1`, { method: "POST", rawBody: wav(seconds), headers: AUDIO, token: TOKEN });
  /** A Steward sets Account `account`'s quota. */
  const setQuota = (account, minutes, as = STEWARD) => w.call(`/portal/api/beta/accounts/${encodeURIComponent(account)}/quota`, { method: "PUT", as, body: { minutes } });
  /** Today's use, as `as` sees it in the Portal. */
  const use = (as = "chris@example.com", account = FIRST) => w.call("/portal/api/quota", { as, headers: { "Pops-Account": account } });
  /** A Member who joins the first Account's `channel` by name through the Worker, as the test token: its socket. */
  const join = async (channel, name = "Pop") => {
    await w.call(`/channel/${channel}/ws?name=${name}`, { token: TOKEN, headers: WS });
    return w.object(channel).sockets.at(-1);
  };
  /** A Radio paired in B with its shed, joined by reference through the Worker: its socket. */
  const joinShed = async () => {
    const ref = w.register(B).resolve("shed").ref;
    const radio = await w.pair("Shed R1", [ref], B);
    await radio.call(`/ref/${ref}/ws`, { headers: WS });
    return Object.assign(w.object("shed", B).sockets.at(-1), { radio, ref });
  };
  return { w, say, setQuota, use, join, joinShed };
}

const pausedMessages = (socket) => socket.sent.filter((m) => m.t === "paused");

test("under the quota a Turn is transcribed, and its seconds count towards today's use", async () => {
  const { w, say, use, join } = await quotaWorld();
  const pop = await join("kitchen");
  const r = await say(30);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { text: "Dinner's at six" });
  assert.equal(pop.sent.at(-1).text, "Dinner's at six");
  assert.deepEqual(await (await use()).json(), { minutes: 15, usedSeconds: 30, paused: false, resumes: MIDNIGHT });
  // A Turn with no Channel (the words-only answer) counts against the Account too.
  assert.equal((await w.call("/transcribe", { method: "POST", rawBody: wav(10), headers: AUDIO, token: TOKEN })).status, 200);
  assert.equal((await (await use()).json()).usedSeconds, 40);
});

test("the Turn that crosses the line is transcribed in full; then every Channel hears paused, and the next Turn is 429", async () => {
  const { w, say, setQuota, use, join, joinShed } = await quotaWorld();
  assert.equal((await setQuota(FIRST, 1)).status, 200);
  const pop = await join("kitchen");
  const gran = await join("garden", "Gran");
  const bea = await joinShed();
  assert.equal((await say(40)).status, 200);
  assert.deepEqual(pausedMessages(pop), [], "still under the quota");

  const crossing = await say(40); // 80 s of a 60 s quota: transcribed all the same
  assert.equal(crossing.status, 200);
  assert.deepEqual(await crossing.json(), { text: "Dinner's at six" });
  const told = { t: "paused", on: true, resumes: MIDNIGHT };
  assert.deepEqual(pop.sent.at(-1), told, "after the crossing Turn's Transcript");
  assert.equal(pop.sent.at(-2).t, "transcript");
  assert.deepEqual(pausedMessages(gran), [told], "every Channel of the Account");
  assert.deepEqual(pausedMessages(bea), [], "and none of another Account's");

  const sent = pop.sent.length;
  const refused = await say(5);
  assert.equal(refused.status, 429);
  assert.deepEqual(await refused.json(), { error: "Transcripts paused", resumes: MIDNIGHT });
  assert.equal(refused.headers.get("Retry-After"), String((MIDNIGHT - EVENING) / 1000));
  assert.equal(pop.sent.length, sent, "nothing is sent for the refused Turn");
  assert.equal((await w.object("kitchen").ch.transcripts()).length, 2, "nor kept");
  assert.deepEqual(await (await use()).json(), { minutes: 1, usedSeconds: 80, paused: true, resumes: MIDNIGHT }, "nor counted");

  // Reading kept Transcripts isn't limited, and another Account is still transcribed.
  assert.equal((await w.call(`/transcripts?channel=kitchen&before=${MAX}`, { token: TOKEN })).status, 200);
  const theirs = await bea.radio.call(`/transcribe?ref=${bea.ref}&who=1&spurt=1`, { method: "POST", rawBody: wav(5), headers: AUDIO });
  assert.equal(theirs.status, 200);
  assert.equal(bea.sent.at(-1).t, "transcript");
});

test("Retry-After is whole seconds to resumes, rounded up", async () => {
  const { w, say, setQuota } = await quotaWorld();
  await setQuota(FIRST, 0);
  w.clock.at = MIDNIGHT - 1500;
  const r = await say(1);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("Retry-After"), "2");
});

test("a Private Channel still answers 409 past the quota: Private wins", async () => {
  const { w, say, setQuota } = await quotaWorld();
  await setQuota(FIRST, 0);
  const pop = await w.object("kitchen").join("Pop");
  await w.object("kitchen").ch.webSocketMessage(pop, '{"t":"private","on":true}');
  assert.equal((await say(5)).status, 409);
  assert.equal((await say(5, "garden")).status, 429);
});

test("past the quota the audio isn't read: the 429 comes before the body", async () => {
  const { w, setQuota } = await quotaWorld();
  await setQuota(FIRST, 0);
  const body = new ReadableStream({ pull: () => assert.fail("the body was read") });
  const r = await w.call(`/transcribe?channel=kitchen&who=1&spurt=1`, { method: "POST", rawBody: body, headers: AUDIO, token: TOKEN });
  assert.equal(r.status, 429);
  // And the body's own checks come after: a non-WAV is 429, not 400.
  const notWav = await w.call(`/transcribe?channel=kitchen&who=1&spurt=1`, { method: "POST", rawBody: "hello", headers: AUDIO, token: TOKEN });
  assert.equal(notWav.status, 429);
});

test("at 00:00 UTC transcription resumes, with no message: today's use starts again", async () => {
  const { w, say, setQuota, use, join } = await quotaWorld();
  await setQuota(FIRST, 1);
  const pop = await join("kitchen");
  await say(61);
  assert.equal((await say(1)).status, 429);
  const heard = pop.sent.length;
  w.clock.at = MIDNIGHT - 1;
  assert.equal((await say(1)).status, 429, "still the 5th, UTC");
  w.clock.at = MIDNIGHT;
  assert.equal(pop.sent.length, heard, "no message at midnight");
  assert.equal((await say(1)).status, 200);
  assert.deepEqual(await (await use()).json(), { minutes: 1, usedSeconds: 1, paused: false, resumes: MIDNIGHT + 86_400_000 });
});

test("a Radio joining while paused hears joined, transcripts, then paused; not paused, no paused", async () => {
  const { w, setQuota, join, joinShed } = await quotaWorld();
  const before = await join("kitchen");
  assert.deepEqual(before.sent.map((m) => m.t), ["joined", "transcripts"]);
  await setQuota(FIRST, 0);
  const after = await join("kitchen", "Gran");
  assert.deepEqual(after.sent.map((m) => m.t), ["joined", "transcripts", "paused"]);
  assert.deepEqual(after.sent[2], { t: "paused", on: true, resumes: MIDNIGHT });
  // By reference too.
  const ref = w.register(FIRST).resolve("garden").ref;
  const radio = await w.pair("Garden R1", [ref]);
  await radio.call(`/ref/${ref}/ws`, { headers: WS });
  assert.deepEqual(w.object("garden").sockets.at(-1).sent.map((m) => m.t), ["joined", "transcripts", "paused"]);
  // Another Account's join hears nothing of it.
  const bea = await joinShed();
  assert.deepEqual(bea.sent.map((m) => m.t), ["joined", "transcripts"]);
});

test("a Steward sets an Account's quota: one entry in the Steward record and one in the Account's record of changes", async () => {
  const { w, setQuota, use } = await quotaWorld();
  const r = await setQuota(FIRST, 30);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { minutes: 30, usedSeconds: 0, paused: false, resumes: MIDNIGHT });
  assert.equal((await (await use()).json()).minutes, 30);
  const [entry] = w.register(FIRST).changes(1);
  assert.deepEqual({ ...entry, at: undefined }, { at: undefined, admin: STEWARD, action: "quota changed", ref: null, name: null, from: "15", minutes: 30 });
  const record = await (await w.call("/portal/api/beta/record", { as: STEWARD })).json();
  assert.deepEqual({ ...record.list[0], at: undefined }, { at: undefined, by: STEWARD, action: "set quota", account: FIRST, minutes: 30, from: 15 });
  // The same quota again changes nothing and writes nothing.
  const changes = w.register(FIRST).changes(500).length;
  assert.equal((await setQuota(FIRST, 30)).status, 200);
  assert.equal(w.register(FIRST).changes(500).length, changes);
  assert.equal((await (await w.call("/portal/api/beta/record", { as: STEWARD })).json()).list.length, record.list.length);
});

test("a Steward raising the quota above today's use sends paused off; lowering it below sends paused on", async () => {
  const { say, setQuota, join } = await quotaWorld();
  const pop = await join("kitchen");
  await say(30);
  await setQuota(FIRST, 0);
  assert.deepEqual(pop.sent.at(-1), { t: "paused", on: true, resumes: MIDNIGHT });
  await setQuota(FIRST, 2);
  assert.deepEqual(pop.sent.at(-1), { t: "paused", on: false });
  assert.equal((await say(5)).status, 200);
  const heard = pop.sent.length;
  await setQuota(FIRST, 3); // still not paused: nothing to say
  assert.equal(pop.sent.length, heard);
});

test("only a Steward sets a quota: an Owner, an Admin, a Person and a Radio get 404, and nothing is written", async () => {
  const { w, setQuota, use } = await quotaWorld();
  const before = { changes: w.register(FIRST).changes(500), record: await w.env.DIRECTORY.get().stewardRecord(500) };
  for (const as of ["chris@example.com", "ada@example.com", "pat@example.com"]) {
    const r = await setQuota(FIRST, 60, as);
    assert.equal(`${r.status} ${await r.text()}`, "404 Not found\n", as);
  }
  const radio = await w.call(`/portal/api/beta/accounts/${encodeURIComponent(FIRST)}/quota`, { method: "PUT", token: TOKEN, body: { minutes: 60 } });
  assert.equal(radio.status, 404);
  // A Steward's bad requests write nothing either.
  for (const minutes of [-1, 1.5, "30", 1441, null]) assert.equal((await setQuota(FIRST, minutes)).status, 400, String(minutes));
  assert.equal((await setQuota("id(nowhere)", 30)).status, 404);
  assert.deepEqual({ changes: w.register(FIRST).changes(500), record: await w.env.DIRECTORY.get().stewardRecord(500) }, before);
  assert.equal((await (await use()).json()).minutes, 15);
});

test("an Owner or Admin reads today's use; a Person with no role can't", async () => {
  const { say, use } = await quotaWorld();
  await say(12);
  for (const as of ["chris@example.com", "ada@example.com"]) {
    const r = await use(as);
    assert.equal(r.status, 200, as);
    assert.equal((await r.json()).usedSeconds, 12);
  }
  assert.equal((await use("pat@example.com")).status, 403);
  // Bea's B has used nothing.
  assert.equal((await (await use("bea@example.com", B)).json()).usedSeconds, 0);
});

test("the local Steward (/admin/beta, hack day) reaches only the first Account", async () => {
  const { w } = await quotaWorld();
  const put = (account) => w.call(`/admin/beta/accounts/${encodeURIComponent(account)}/quota`, { method: "PUT", token: TOKEN, body: { minutes: 5 } });
  assert.equal((await put(FIRST)).status, 200);
  assert.equal((await put(B)).status, 404);
  const named = await w.call("/admin/beta/accounts/first/quota", { method: "PUT", token: TOKEN, body: { minutes: 6 } });
  assert.equal((await named.json()).minutes, 6, "the first Account, as `first`, since a local check can't know its id");
  assert.equal((await w.call("/portal/api/beta/accounts/first/quota", { method: "PUT", as: STEWARD, body: { minutes: 6 } })).status, 404, "only there");
  assert.equal(w.register(FIRST).changes(1)[0].admin, "local");
});
