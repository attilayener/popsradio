// talk.html signed in for a Person (#324, RFC 0006; docs/protocol.md "Signing In",
// "Signing Out", "Following a Person"; docs/client-behaviour.md "Signing in"): the sign-in
// request and every answer, the sign-out, and which screen each state shows. Against the
// stand-in service (fake-radio-service.mjs), which checks signatures as the real one does
// and plays the sign-in provider in front of the sign-in URL.
// Run: node --test talk/talk-sign-in.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { RadioService } from "./talk-pairing.js";
import { signInStep, screenFor, signedInLine, emptyLine, refusal, holdSignIn, takeSignIn, PENDING_MS, accountName, accountButton } from "./talk-sign-in.js";
import { fakeService } from "./fake-radio-service.mjs";

function memoryStore() {
  let kept;
  return { get: async () => kept, set: async (v) => { kept = v; } };
}

const KITCHEN = { ref: "3f9c0a1e5b7d4c2a9e8f1b6d0c4a7e21", name: "kitchen" };
const FAMILY = { ref: "a01b6c2d8e9f40718293a4b5c6d7e8f9", name: "family" };
const BARLOWS = { id: "a7c41f0e", name: "The Barlows" };
const CLUB = { id: "5d02b9c3", name: "Harbour Running Club" };
const PAT = "pat@example.com";

function setup(opts) {
  const service = fakeService(opts);
  const radio = new RadioService({ base: "http://127.0.0.1:8787", signInUrl: "http://127.0.0.1:8091/radio/sign-in", store: memoryStore(), fetchImpl: service.fetch });
  return { service, radio };
}

/** Pat, in The Barlows with kitchen and family, signed in at the provider. */
function patSignedIn(opts) {
  const s = setup(opts);
  s.service.addPerson(PAT, BARLOWS, [KITCHEN, FAMILY]);
  s.service.provider(PAT);
  return s;
}

// Not signed in.

test("not signed in at the provider: the redirect means go to the provider's sign-in", async () => {
  const { radio, service } = setup();
  service.addPerson(PAT, BARLOWS, [KITCHEN]);
  assert.deepEqual(await radio.signIn(), { state: "provider" });
  assert.deepEqual(await signInStep(radio, {}), { go: "provider" });
});

test("any answer from the sign-in URL that isn't the service's JSON is the provider's: an HTML page, a 401 of its own", async () => {
  for (const answer of [
    new Response("<html>Sign in</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
    new Response(JSON.stringify({ error: "invalid_token" }), { status: 401, headers: { "Content-Type": "application/json" } }),
    { type: "opaqueredirect", status: 0, headers: new Headers(), json: async () => { throw new Error("opaque"); } },
  ]) {
    const radio = new RadioService({ base: "http://x", signInUrl: "http://site/radio/sign-in", store: memoryStore(), fetchImpl: async () => answer });
    assert.deepEqual(await radio.signIn(), { state: "provider" });
  }
});

test("the sign-in goes to the sign-in URL, without following redirects, and the rest to the service host", async () => {
  const { radio, service } = patSignedIn();
  await radio.signIn();
  await radio.channels();
  assert.deepEqual(service.calls.map((c) => `${c.method} ${c.url.split("?")[0]} ${c.redirect ?? ""}`.trim()), [
    "POST http://127.0.0.1:8091/radio/sign-in manual",
    "GET http://127.0.0.1:8787/radio/channels",
  ]);
});

test("back from the provider and still not signed in: a problem to show, never a loop", async () => {
  const { radio } = setup();
  const step = await signInStep(radio, { back: true });
  assert.equal(step.show, "problem");
  assert.match(step.words, /didn't go through/);
});

test("the provider's token refused (401 Not signed in): the provider's sign-in again, once", async () => {
  const { radio, service } = patSignedIn();
  service.refuseToken(true);
  assert.deepEqual(await radio.signIn(), { state: "provider" });
  assert.equal((await signInStep(radio, { back: true })).show, "problem");
});

// Signed in.

test("signed in: the Radio follows Pat, and its list is Pat's Channels", async () => {
  const { radio } = patSignedIn();
  const step = await signInStep(radio, { name: "Pat's laptop" });
  assert.deepEqual(step, { show: "signed-in", radio: "Pat's laptop", person: PAT, account: BARLOWS });
  assert.equal(signedInLine(step), "Signed in as pat@example.com, in The Barlows");
  const got = await radio.channels();
  assert.deepEqual(got, { state: "list", radio: "Pat's laptop", list: [KITCHEN, FAMILY] });
  assert.deepEqual(screenFor(got, step), { screen: "setup", line: "Signed in as pat@example.com, in The Barlows" });
});

test("without a name, the service chooses one, and the page never makes one from the email", async () => {
  const { radio, service } = patSignedIn();
  await radio.signIn();
  assert.equal(service.lastSignIn().name, undefined);
  await radio.signIn({ name: "  " });
  assert.equal(service.lastSignIn().name, undefined, "a blank name is no name");
});

test("signing in again with the same key changes nothing", async () => {
  const { radio } = patSignedIn();
  const first = await radio.signIn({ name: "Pat's laptop" });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await radio.signIn({ name: "Pat's laptop" }), first);
});

test("a Person in several Accounts chooses one, and the request goes again with it", async () => {
  const { radio, service } = patSignedIn();
  service.addPerson(PAT, CLUB, [{ ref: "c".repeat(32), name: "runs" }]);
  const step = await signInStep(radio, {});
  assert.deepEqual(step, { show: "choose", accounts: [BARLOWS, CLUB] });
  const chosen = await signInStep(radio, { account: CLUB.id });
  assert.equal(chosen.show, "signed-in");
  assert.deepEqual(chosen.account, CLUB);
  assert.deepEqual((await radio.channels()).list.map((c) => c.name), ["runs"]);
});

test("an Account Pat isn't in any more (404 No such Account): signs in again without it", async () => {
  const { radio } = patSignedIn();
  const step = await signInStep(radio, { account: "gone" });
  assert.equal(step.show, "signed-in");
  assert.deepEqual(step.account, BARLOWS);
});

// Signed in, with no Channels.

test("signed in with no Channels: 'Ask an Admin to give you Channels', never a Pairing code", async () => {
  const { radio, service } = setup();
  service.addPerson(PAT, BARLOWS, []);
  service.provider(PAT);
  const step = await signInStep(radio, {});
  const got = await radio.channels();
  assert.deepEqual(got, { state: "pairing", empty: true, radio: "browser" });
  assert.deepEqual(screenFor(got, step), { screen: "empty", line: "Signed in as pat@example.com. Ask an Admin to give you Channels" });
  assert.equal(emptyLine(step), "Signed in as pat@example.com. Ask an Admin to give you Channels");
  // An Admin gives Pat a Channel: the next look (every 15 s on that screen) has it.
  service.setPersonChannels(PAT, BARLOWS.id, [KITCHEN]);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(screenFor(await radio.channels(), step).screen, "setup");
});

test("a Radio paired by code with no Channels is the pairing screen, as before", () => {
  assert.deepEqual(screenFor({ state: "pairing", empty: true, radio: "Kitchen R1" }, null), { screen: "pairing" });
  assert.deepEqual(screenFor({ state: "pairing" }, null), { screen: "pairing" });
  assert.deepEqual(screenFor({ state: "list", radio: "x", list: [KITCHEN] }, null), { screen: "setup", line: null });
});

// Refusals.

test("each refusal in the site's voice", async () => {
  assert.equal(refusal("Not in an Account"), "Ask an Admin to add you, then sign in again");
  assert.equal(refusal("Already paired"), "This Radio is already set up. Ask an Admin to link it to you");
  assert.equal(refusal("Name taken"), "Another Radio has that name. Choose another");
  assert.equal(refusal("Bad name"), "Choose a name of 1 to 32 characters");
  assert.equal(refusal("Account closed"), "This Account isn't open just now. Ask its Owner.");
});

test("a Person in no Account is asked to get an Admin to add them", async () => {
  const { radio, service } = setup();
  service.provider("nobody@example.com");
  assert.deepEqual(await signInStep(radio, {}), { show: "problem", words: "Ask an Admin to add you, then sign in again", error: "Not in an Account" });
});

test("a name another Radio has: asked for another", async () => {
  const { radio, service } = patSignedIn();
  service.nameTaken("Pat's laptop");
  const step = await signInStep(radio, { name: "Pat's laptop" });
  assert.equal(step.error, "Name taken");
  assert.equal(step.words, "Another Radio has that name. Choose another");
});

test("a key paired by code is refused: an Admin links it instead", async () => {
  const { radio, service } = patSignedIn();
  const { code } = await radio.pair();
  service.claim(code, "Kitchen browser", [KITCHEN]);
  const step = await signInStep(radio, {});
  assert.equal(step.error, "Already paired");
});

test("a waiting key signs in, and stops waiting", async () => {
  const { radio, service } = patSignedIn();
  assert.equal((await radio.pair()).state, "waiting");
  assert.equal((await signInStep(radio, {})).show, "signed-in");
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await radio.pair()).state, "paired");
  assert.equal(service.radio((await radio.key()).pub).code, null);
});

test("a closed Account: the closed line, and nothing bound", async () => {
  const { radio, service } = patSignedIn();
  service.close(BARLOWS.id);
  const step = await signInStep(radio, {});
  assert.equal(step.words, "This Account isn't open just now. Ask its Owner.");
  assert.equal(service.radio((await radio.key()).pub)?.person, undefined);
});

test("a removed key (410) makes a new key and signs in with that, once", async () => {
  const { radio, service } = patSignedIn();
  const old = (await radio.key()).pub;
  service.removeKey(old);
  const step = await signInStep(radio, {});
  assert.equal(step.show, "signed-in");
  assert.notEqual((await radio.key()).pub, old);
});

test("too many (429): says to wait, with the service's Retry-After", async () => {
  const { radio, service } = patSignedIn();
  service.busy(7);
  const step = await signInStep(radio, {});
  assert.equal(step.show, "problem");
  assert.match(step.words, /7 seconds/);
});

test("a short wait (a quick tap on an Account after choose): waits Retry-After and goes again, once", async () => {
  const { radio, service } = patSignedIn();
  service.busy(2);
  const waited = [];
  const step = signInStep(radio, { wait: async (ms) => { waited.push(ms); service.busy(0); } });
  assert.equal((await step).show, "signed-in");
  assert.deepEqual(waited, [2000]);
});

// Signed out.

test("signed out: the key is given up, a new one made, and the pairing screen shows", async () => {
  const { radio, service } = patSignedIn();
  await signInStep(radio, {});
  const old = (await radio.key()).pub;
  assert.deepEqual(await radio.signOut(), { state: "signed-out" });
  assert.equal(service.radio(old).state, "removed");
  const fresh = (await radio.key()).pub;
  assert.notEqual(fresh, old);
  const got = await radio.channels();
  assert.deepEqual(got, { state: "pairing" });
  assert.deepEqual(screenFor(got, null), { screen: "pairing" });
  assert.equal((await radio.pair()).state, "waiting", "the new key gets a Pairing code");
});

test("sign-out goes to the service host, signed, with an empty JSON body", async () => {
  const { radio, service } = patSignedIn();
  await radio.signIn();
  await radio.signOut();
  const last = service.calls.at(-1);
  assert.equal(`${last.method} ${last.url.split("?")[0]}`, "POST http://127.0.0.1:8787/radio/sign-out");
  assert.equal(last.body, "{}");
});

test("signing out a Radio that was removed already still ends signed out, with a new key", async () => {
  const { radio, service } = patSignedIn();
  await radio.signIn();
  const old = (await radio.key()).pub;
  service.removeKey(old);
  assert.deepEqual(await radio.signOut(), { state: "signed-out" });
  assert.notEqual((await radio.key()).pub, old);
});

test("a Radio paired by code can't sign itself out: only an Admin removes it", async () => {
  const { radio, service } = setup();
  const { code } = await radio.pair();
  service.claim(code, "Kitchen browser", [KITCHEN]);
  await new Promise((r) => setTimeout(r, 5));
  const out = await radio.signOut();
  assert.equal(out.state, "error");
  assert.match(out.why, /Not signed in/);
});

// Removed.

test("removed (Pat taken out of the Account): 410, a new key, the pairing screen, and no sign-in by itself", async () => {
  const { radio, service } = patSignedIn();
  const step = await signInStep(radio, {});
  const old = (await radio.key()).pub;
  service.removePerson(PAT, BARLOWS.id);
  const got = await radio.channels();
  assert.deepEqual(got, { state: "removed" });
  assert.deepEqual(screenFor(got, step), { screen: "pairing", forget: true });
  assert.notEqual((await radio.key()).pub, old);
  assert.equal(service.signIns(), 1, "it didn't sign in again by itself");
});

test("a signed-in key the service no longer knows (403 Not paired): forgotten, the pairing screen", () => {
  assert.deepEqual(screenFor({ state: "pairing" }, { person: PAT, account: BARLOWS }), { screen: "pairing", forget: true });
});

// Across the trip to the provider.

test("a sign-in held across the trip to the provider comes back once, with the page's query", () => {
  const box = new Map();
  const storage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v), removeItem: (k) => box.delete(k) };
  holdSignIn(storage, { search: "?base=http://127.0.0.1:8787&debug", name: "Pat's laptop" }, 1000);
  assert.deepEqual(takeSignIn(storage, 2000), { search: "?base=http://127.0.0.1:8787&debug", name: "Pat's laptop" });
  assert.equal(takeSignIn(storage, 2000), null, "taken once: a reload doesn't sign in again");
  holdSignIn(storage, { search: "", name: "" }, 1000);
  assert.equal(takeSignIn(storage, 1000 + PENDING_MS + 1), null, "one left from long ago is dropped");
  assert.equal(takeSignIn({ getItem: () => "not json", removeItem: () => {} }, 0), null);
});

test("an Account with no name yet: its id, as the service gives it, is never shown as its name (#503)", () => {
  const id = "ea7760b617c508f7612c9288bf1ac85b772346a00ed68f0eda972fc6c23a843c";
  assert.equal(accountName({ id, name: id }), null);
  assert.equal(accountName({ id, name: "The Barlows" }), "The Barlows");
  assert.equal(signedInLine({ person: "me@example.com", account: { id, name: id } }), "Signed in as me@example.com");
  assert.equal(signedInLine({ person: "me@example.com", account: { id, name: "The Barlows" } }), "Signed in as me@example.com, in The Barlows");
  assert.equal(accountButton({ id, name: id }), "Account ea7760b6");
  assert.equal(accountButton({ id, name: "The Barlows" }), "The Barlows");
});
