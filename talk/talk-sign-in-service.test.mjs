// talk.html's sign-in (#324) against the real Channel service: the page's own RadioService
// signs in with a token signed as Access signs one, lists and follows the Person's
// Channels, signs out, and is removed with the Person. Access is played (fake-access.mjs),
// standing in front of /radio/sign-in as it does on the site.
// Needs the Channel service under `wrangler dev`, as CI runs it:
//   cd service && npx wrangler dev --local --port 8787 --var ADMIN_PLACEHOLDER:on --var ACCESS_CERTS_URL:http://127.0.0.1:8798/certs
//   node --test talk/talk-sign-in-service.test.mjs     (BASE and CERTS_PORT for other ports)
// Skipped if the service isn't there, or doesn't take this run's Access key.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { RadioService } from "./talk-pairing.js";
import { signInStep, screenFor } from "./talk-sign-in.js";
import { playAccess } from "./fake-access.mjs";
import { makeChannel, TOKEN } from "../service/test/radio.mjs";

const BASE = (process.env.BASE ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const RUN = Math.random().toString(36).slice(2, 8);
const PAT = `pat-${RUN}@example.com`;
const IP = `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const reachable = await fetch(BASE).then(() => true, () => false);
const access = reachable ? await playAccess({ certsPort: Number(process.env.CERTS_PORT ?? 8798) }).catch(() => null) : null;
after(() => access?.close());

/** The Portal API as the first Account's Owner. */
async function portal(path, method = "GET", body) {
  const r = await fetch(`${BASE}/portal/api${path}`, {
    method,
    headers: { "Cf-Access-Jwt-Assertion": await access.token(access.PORTAL_AUD, access.OWNER), ...(body !== undefined && { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: r.status === 204 ? null : await r.json().catch(() => null) };
}

const ready = access && (await portal("/me")).status === 200;
const skip = !reachable ? `no service at ${BASE}` : !ready ? "wrangler dev doesn't take this run's Access key: start it with ADMIN_PLACEHOLDER on and ACCESS_CERTS_URL" : false;

/**
 * A browser Radio as talk.html makes it. Its sign-in goes through Access, played: with
 * `who` signed in there, the request reaches the Worker with Cf-Access-Jwt-Assertion
 * added; with no one, Access's redirect to its login page.
 */
function browser() {
  let who = null;
  let kept;
  const signInUrl = `${BASE}/radio/sign-in`;
  const fetchImpl = async (url, init = {}) => {
    const headers = { ...init.headers, "CF-Connecting-IP": IP };
    if (url.startsWith(signInUrl)) {
      if (!who) return new Response("<p>Sign in</p>", { status: 302, headers: { Location: "/cdn-cgi/access/login", "Content-Type": "text/html" } });
      headers["Cf-Access-Jwt-Assertion"] = await access.token(access.SIGN_IN_AUD, who);
    }
    return fetch(url, { ...init, headers });
  };
  const service = new RadioService({ base: BASE, signInUrl, store: { get: async () => kept, set: async (v) => { kept = v; } }, fetchImpl });
  return { service, signInAt: (email) => { who = email; } };
}

test("signed in: the Person's Channels, following them, then signed out with a new key", { skip }, async () => {
  const [kitchen, hall] = await Promise.all([`tk-${RUN}`, `th-${RUN}`].map((n) => makeChannel(n, { base: BASE, token: TOKEN })));
  assert.equal((await portal("/people", "POST", { who: PAT, role: "none", channels: [] })).status, 201);

  const { service, signInAt } = browser();
  // Not signed in at Access: go there.
  assert.deepEqual(await signInStep(service, {}), { go: "provider" });

  signInAt(PAT);
  const name = `Pat's laptop ${RUN}`;
  const step = await signInStep(service, { name });
  assert.equal(step.show, "signed-in", JSON.stringify(step));
  assert.equal(step.radio, name);
  assert.equal(step.person, PAT);
  const signedIn = { person: step.person, account: step.account };

  // No Channels yet: asking for them, no Pairing code.
  let got = await service.channels();
  assert.equal(screenFor(got, signedIn).screen, "empty");

  // The Owner gives Pat two: the Radio's list is Pat's.
  assert.equal((await portal(`/people/${encodeURIComponent(PAT)}/channels`, "PUT", { channels: [kitchen, hall] })).status, 200);
  await sleep(1100); // one list a second per key
  got = await service.channels();
  assert.equal(got.state, "list");
  assert.deepEqual(got.list.map((c) => c.ref), [kitchen, hall]);
  assert.equal(got.radio, name);
  // The first Account has no name, so the service gives its id, which the line leaves out (#503).
  assert.equal(step.account.name, step.account.id);
  assert.deepEqual(screenFor(got, signedIn), { screen: "setup", line: `Signed in as ${PAT}` });

  // Signing out: the key goes, a new one is made, and that one is no one's.
  const old = (await service.key()).pub;
  assert.deepEqual(await service.signOut(), { state: "signed-out" });
  assert.notEqual((await service.key()).pub, old);
  await sleep(1100);
  got = await service.channels();
  assert.deepEqual(screenFor(got, null), { screen: "pairing" });
});

test("removed with the Person: 410, a new key, and the pairing screen", { skip }, async () => {
  const sam = `sam-${RUN}@example.com`;
  const porch = await makeChannel(`tp-${RUN}`, { base: BASE, token: TOKEN });
  assert.equal((await portal("/people", "POST", { who: sam, role: "none", channels: [porch] })).status, 201);
  const { service, signInAt } = browser();
  signInAt(sam);
  const step = await signInStep(service, {});
  assert.equal(step.show, "signed-in", JSON.stringify(step));
  assert.doesNotMatch(step.radio, /sam|@/, "the service never names it from the email");
  const old = (await service.key()).pub;

  assert.equal((await portal(`/people/${encodeURIComponent(sam)}`, "DELETE")).status, 204);
  const got = await service.channels();
  assert.deepEqual(screenFor(got, { person: sam, account: step.account }), { screen: "pairing", forget: true });
  assert.notEqual((await service.key()).pub, old);
});

test("a Person in no Account is asked to get an Admin to add them", { skip }, async () => {
  const { service, signInAt } = browser();
  signInAt(`nobody-${RUN}@example.com`);
  const step = await signInStep(service, {});
  assert.equal(step.error, "Not in an Account");
});
