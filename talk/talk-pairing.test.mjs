// talk.html as a paired Radio: registering for a Pairing code, the Channel list, and what
// happens on a removal or a change to the list (RFCs 0003 and 0004). Against a stand-in
// for the service (fake-radio-service.mjs) that checks signatures as the real one does.
// Run: node --test talk/talk-pairing.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { RadioService, Pairing, whereNext, showCode } from "./talk-pairing.js";
import { fakeService } from "./fake-radio-service.mjs";

function memoryStore() {
  let kept;
  return { get: async () => kept, set: async (v) => { kept = v; } };
}

const KITCHEN = { ref: "3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21", name: "kitchen" };
const FAMILY = { ref: "a01b6c2d8e9f40718293a4b5c6d7e8f9", name: "family" };

function setup(opts) {
  const service = fakeService(opts);
  const radio = new RadioService({ base: "http://127.0.0.1:8787", store: memoryStore(), fetchImpl: service.fetch });
  return { service, radio };
}

test("a new browser registers its key and gets a Pairing code and what the QR carries", async () => {
  const { radio } = setup();
  const a = await radio.pair();
  assert.equal(a.state, "waiting");
  assert.match(a.code, /^[2-9A-HJKMNP-TV-Z]{6}$/);
  assert.equal(a.qr, `https://popsradio.chrisbarlow.nz/portal/add?code=${a.code}`);
  assert.ok(a.expires > Date.now());
  const again = await radio.pair();
  assert.equal(again.code, a.code, "the same code while it's live");
});

test("the code shows as two groups of three", () => {
  assert.equal(showCode("K7P2XM"), "K7P 2XM");
});

test("an unpaired key's Channel list is refused, so the browser shows its pairing screen", async () => {
  const { radio } = setup();
  assert.deepEqual(await radio.channels(), { state: "pairing" });
});

test("once an Admin adds it, pairing says so and the list comes in the Portal's order", async () => {
  const { service, radio } = setup();
  const { code } = await radio.pair();
  service.claim(code, "Nana's laptop", [KITCHEN, FAMILY]);
  assert.deepEqual(await radio.pair(), { state: "paired", name: "Nana's laptop" });
  assert.deepEqual(await radio.channels(), { state: "list", radio: "Nana's laptop", list: [KITCHEN, FAMILY] });
});

test("paired with no Channels is the pairing screen again", async () => {
  const { service, radio } = setup();
  service.claim((await radio.pair()).code, "Nana's laptop", [KITCHEN]);
  service.setList((await radio.key()).pub, []);
  assert.deepEqual(await radio.channels(), { state: "pairing", empty: true, radio: "Nana's laptop" });
});

test("removed (410): the browser makes a new key, and the new key gets a new code", async () => {
  const { service, radio } = setup();
  const first = await radio.pair();
  service.claim(first.code, "Nana's laptop", [KITCHEN]);
  const old = (await radio.key()).pub;
  service.remove(old);
  assert.deepEqual(await radio.channels(), { state: "removed" });
  const now = (await radio.key()).pub;
  assert.notEqual(now, old);
  const next = await radio.pair();
  assert.equal(next.state, "waiting");
  assert.notEqual(next.code, first.code);
});

test("removed, but the key store can't make a new key: a problem to try again, not a rejection", async () => {
  const service = fakeService();
  let kept;
  let failing = false;
  const store = { get: async () => kept, set: async (v) => { if (failing) throw new Error("no IndexedDB"); kept = v; } };
  const radio = new RadioService({ base: "http://127.0.0.1:8787", store, fetchImpl: service.fetch });
  const first = await radio.pair();
  service.claim(first.code, "Nana's laptop", [KITCHEN]);
  service.remove((await radio.key()).pub);
  failing = true;
  const got = await radio.channels();
  assert.equal(got.state, "error");
  assert.match(got.why, /no IndexedDB/);
});

test("a wrong clock: the browser takes the service's time from Date and tries once more", async () => {
  const { service, radio } = setup();
  service.skew(10 * 60 * 1000);
  const a = await radio.pair();
  assert.equal(a.state, "waiting");
  assert.equal(service.calls.length, 2);
  await radio.pair();
  assert.equal(service.calls.length, 3, "signed with the learnt offset from then on");
});

test("Clock in the protocol's sentence case is the same refusal as the service's clock", async () => {
  const { service, radio } = setup({ words: "sentence" });
  service.skew(10 * 60 * 1000);
  assert.equal((await radio.pair()).state, "waiting");
  assert.equal(service.calls.length, 2);
});

test("without a readable Date, a wrong clock is an error to show, not a loop", async () => {
  const { service, radio } = setup({ exposeDate: false });
  service.skew(10 * 60 * 1000);
  const a = await radio.pair();
  assert.equal(a.state, "error");
  assert.match(a.why, /clock/);
  assert.equal(service.calls.length, 1, "nothing to retry with");
});

test("a network failure is an error, not a crash", async () => {
  const radio = new RadioService({ base: "http://127.0.0.1:1", store: memoryStore(), fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  assert.equal((await radio.pair()).state, "error");
  assert.equal((await radio.channels()).state, "error");
});

test("the join by reference is signed, carries the token, and no name", async () => {
  const { radio } = setup();
  const url = await radio.joinUrl(KITCHEN.ref, "t'ok");
  assert.match(url, /^ws:\/\/127\.0\.0\.1:8787\/ref\/3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21\/ws\?token=t%27ok&key=[A-Za-z0-9_-]{43}&ts=\d+&nonce=[A-Za-z0-9_-]{22}&sig=[A-Za-z0-9_-]{86}$/);
  assert.equal(new URL(url).searchParams.has("name"), false);
});

test("Transcripts go by reference and are signed", async () => {
  const { radio } = setup();
  const up = await radio.transcribeUrl("tok", { ref: KITCHEN.ref, who: 3, spurt: 12 }, new Uint8Array([1, 2]));
  assert.match(up, /\/transcribe\?token=tok&ref=3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21&who=3&spurt=12&key=.+&sig=/);
  const older = await radio.transcriptsUrl("tok", KITCHEN.ref, 1764792000000);
  assert.match(older, /\/transcripts\?token=tok&ref=3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21&before=1764792000000&key=.+&sig=/);
});

test("a new list: stay on the Channel if it's still there, renamed or moved", () => {
  assert.equal(whereNext([FAMILY, { ...KITCHEN, name: "kitchen-upstairs" }], KITCHEN.ref), KITCHEN.ref);
});

test("a new list without the Channel it's on: go to the first", () => {
  assert.equal(whereNext([FAMILY, KITCHEN], "gone"), FAMILY.ref);
  assert.equal(whereNext([FAMILY, KITCHEN], null), FAMILY.ref);
});

test("an empty list: nowhere, which is the pairing screen", () => {
  assert.equal(whereNext([], KITCHEN.ref), null);
});

test("a ?channel= link picks that Channel by name from the list", () => {
  assert.equal(whereNext([FAMILY, KITCHEN], null, "kitchen"), KITCHEN.ref);
  assert.equal(whereNext([FAMILY, KITCHEN], null, "nope"), FAMILY.ref);
});

// The pairing screen: it shows the code, polls every 5 s, and hands over the list once added.
function fakeTimers() {
  const due = [];
  return {
    setTimeout: (fn, ms) => { due.push({ fn, ms }); return due.length; },
    clearTimeout: (id) => { if (due[id - 1]) due[id - 1].fn = null; },
    async run() { const t = due.find((d) => d.fn); const fn = t.fn; t.fn = null; await fn(); return t.ms; },
    pending: () => due.filter((d) => d.fn).length,
  };
}

test("the pairing screen polls every 5 s until added, then hands over the Channel list", async () => {
  const { service, radio } = setup();
  const timers = fakeTimers();
  const seen = [];
  const pairing = new Pairing({ service: radio, timers, onCode: (c) => seen.push(["code", c.code]), onPaired: (l) => seen.push(["paired", l]), onProblem: (w) => seen.push(["problem", w]) });
  await pairing.start();
  assert.equal(seen[0][0], "code");
  assert.equal(await timers.run(), 5000);
  assert.equal(seen.length, 2, "the same code again");
  service.claim(seen[0][1], "Nana's laptop", [KITCHEN]);
  await timers.run();
  assert.deepEqual(seen.at(-1), ["paired", { state: "list", radio: "Nana's laptop", list: [KITCHEN] }]);
  assert.equal(timers.pending(), 0, "no more polling");
});

test("stopping the pairing screen stops its polling", async () => {
  const { radio } = setup();
  const timers = fakeTimers();
  const pairing = new Pairing({ service: radio, timers, onCode: () => {}, onPaired: () => {}, onProblem: () => {} });
  await pairing.start();
  pairing.stop();
  assert.equal(timers.pending(), 0);
});

test("a problem on the pairing screen is shown, and it tries again", async () => {
  const radio = new RadioService({ base: "http://x", store: memoryStore(), fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  const timers = fakeTimers();
  const problems = [];
  const pairing = new Pairing({ service: radio, timers, onCode: () => {}, onPaired: () => {}, onProblem: (w) => problems.push(w) });
  await pairing.start();
  assert.equal(problems.length, 1);
  assert.equal(timers.pending(), 1);
});

// The service's rates (RFCs 0003 and 0004): one /radio/pair every 2 s and one list a
// second, per key. A 429 is waited out, not shown.
test("a pairing screen asked again too soon waits for Retry-After, and shows no problem", async () => {
  const { radio } = setup({ limits: true });
  await radio.pair(); // a reload, say, just after the last poll
  const timers = fakeTimers();
  const seen = [];
  const pairing = new Pairing({ service: radio, timers, onCode: (c) => seen.push(["code", c.code]), onPaired: () => {}, onProblem: (w) => seen.push(["problem", w]) });
  await pairing.start();
  assert.deepEqual(seen, []);
  assert.equal(await timers.run(), 2000, "asks again when the service says it may");
});

test("started again while a poll is still out (the screen went off and on), only one loop polls", async () => {
  const { radio } = setup();
  const timers = fakeTimers();
  const pairing = new Pairing({ service: radio, timers, onCode: () => {}, onPaired: () => {}, onProblem: () => {} });
  const first = pairing.start(); // its /radio/pair is still on its way
  await pairing.start();
  await first;
  assert.equal(timers.pending(), 1, "the earlier poll's answer is dropped");
  pairing.stop();
  assert.equal(timers.pending(), 0);
});

test("a list asked for twice within the second says when to ask again", async () => {
  const { service, radio } = setup({ limits: true });
  const { code } = await radio.pair();
  service.claim(code, "Nana's laptop", [KITCHEN]);
  assert.equal((await radio.channels()).state, "list");
  assert.deepEqual(await radio.channels(), { state: "busy", retryAfter: 1 });
});
