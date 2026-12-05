// Unit tests for the Portal's admin API (#252): the Admin that Cloudflare Access let
// in is the Admin the register records, and the record of changes is behind the same
// Access check. The register itself is a stand-in here; the smoke checks run the real
// one under `wrangler dev`, as the Admin `local`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { portalApi } from "../src/admin.ts";

// Workers' own, for the test token; node has none.
crypto.subtle.timingSafeEqual ??= (a, b) => Buffer.from(a).equals(Buffer.from(b));

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-of-the-portal-app";

const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const keys = [{ ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" }];
const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const part = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
async function token(email, more = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${part({ alg: "RS256", kid: "k1", typ: "JWT" })}.${part({ aud: [AUD], iss: `https://${TEAM}`, email, iat: now, exp: now + 3600, ...more })}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(head));
  return `${head}.${b64url(new Uint8Array(sig))}`;
}

// Access's published keys, in place of the team's certs URL.
globalThis.fetch = async (url) => {
  assert.equal(String(url), `https://${TEAM}/cdn-cgi/access/certs`);
  return Response.json({ keys });
};

/** An env whose register records what it was asked, and answers like the real one. */
function envWith() {
  const calls = [];
  const register = new Proxy(
    {},
    {
      get: (_, method) => (...args) => {
        // Who is asking, and their role (#337): an Owner, and not one of the calls checked below.
        if (method === "roleOf") return "owner";
        // The paired Radios a change might tell (#207): none here.
        if (method === "pairedRadios") return [];
        // Forgetting Push tokens whose Channel left a list, after each change (#312): none here.
        if (method === "prunePush") return undefined;
        // Its region (#336): none here, so a new Channel's object isn't placed.
        if (method === "region") return null;
        // Not suspended by a Steward (#343).
        if (method === "suspended") return false;
        // Nor being deleted by an Owner (#345).
        if (method === "deleting") return null;
        calls.push([method, ...args]);
        if (method === "changes") return [{ at: "2026-12-05T01:02:03.000Z", admin: "chris@example.com", action: "created", ref: "a".repeat(32), name: "kitchen" }];
        if (method === "reorder") return [];
        return { ref: "a".repeat(32), name: args[0], position: 0, archived: false };
      },
    },
  );
  // The directory (#334): chris@example.com and the service token are in the Account "a1".
  const members = ["chris@example.com", "service:abc123.access"];
  const directory = { accountsOf: async (who) => (members.includes(who) ? [{ account: "a1", role: "owner" }] : []) };
  const env = {
    ACCESS_AUD: AUD,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCOUNT: { idFromString: (id) => id, get: (id) => (assert.equal(id, "a1"), register) },
    DIRECTORY: { idFromName: (n) => n, get: () => directory },
  };
  return { env, calls };
}

const call = async (env, path, { method = "GET", body, email, claims } = {}) => {
  const headers = { "Content-Type": "application/json" };
  if (email || claims) headers["Cf-Access-Jwt-Assertion"] = await token(email, claims);
  const url = new URL(`https://popsradio.chrisbarlow.nz${path}`);
  return portalApi(new Request(url, { method, headers, ...(body && { body: JSON.stringify(body) }) }), env, url);
};

test("a change through the Portal is recorded as the Admin Access let in", async () => {
  const { env, calls } = envWith();
  assert.equal((await call(env, "/portal/api/channels", { method: "POST", body: { name: "kitchen" }, email: "chris@example.com" })).status, 201);
  assert.deepEqual(calls, [["create", "kitchen", "chris@example.com", undefined]]);
  await call(env, `/portal/api/channels/${"a".repeat(32)}`, { method: "PATCH", body: { name: "pantry" }, email: "chris@example.com" });
  await call(env, "/portal/api/channels/order", { method: "PUT", body: { refs: [] }, email: "chris@example.com" });
  assert.deepEqual(calls.slice(1), [
    ["rename", "a".repeat(32), "pantry", "chris@example.com"],
    ["reorder", [], "chris@example.com"],
  ]);
});

test("a change made with an Access service token is recorded as service:<client id>", async () => {
  const { env, calls } = envWith();
  const r = await call(env, "/portal/api/channels", { method: "POST", body: { name: "kitchen" }, claims: { common_name: "abc123.access" } });
  assert.equal(r.status, 201);
  assert.deepEqual(calls, [["create", "kitchen", "service:abc123.access", undefined]]);
});

test("GET /portal/api/changes: the newest changes, 50 unless limit says otherwise, 500 at most", async () => {
  const { env, calls } = envWith();
  const r = await call(env, "/portal/api/changes", { email: "chris@example.com" });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).list[0].action, "created");
  await call(env, "/portal/api/changes?limit=3", { email: "chris@example.com" });
  await call(env, "/portal/api/changes?limit=9999", { email: "chris@example.com" });
  assert.deepEqual(calls, [["changes", 50], ["changes", 3], ["changes", 500]]);
});

test("GET /portal/api/changes: a bad limit is 400, and the register isn't asked", async () => {
  const { env, calls } = envWith();
  for (const q of ["0", "-1", "abc", "1.5", ""]) {
    assert.equal((await call(env, `/portal/api/changes?limit=${q}`, { email: "chris@example.com" })).status, 400, `limit=${q}`);
  }
  assert.deepEqual(calls, []);
});

test("GET /portal/api/changes without a good Access token is 401", async () => {
  const { env, calls } = envWith();
  assert.equal((await call(env, "/portal/api/changes")).status, 401);
  assert.deepEqual(calls, []);
});

test("anything but GET on /portal/api/changes is 405", async () => {
  const { env } = envWith();
  assert.equal((await call(env, "/portal/api/changes", { method: "POST", body: {}, email: "chris@example.com" })).status, 405);
});

test("a Steward gets in as any Person does, and is recorded by their email (#330)", async () => {
  const { env, calls } = envWith();
  env.STEWARDS = "chris@example.com";
  assert.equal((await call(env, "/portal/api/channels", { method: "POST", body: { name: "kitchen" }, email: "chris@example.com" })).status, 201);
  assert.deepEqual(calls, [["create", "kitchen", "chris@example.com", undefined]]);
});

test("a refused change writes nothing: no Access token, a bad one, or only the test token (#330)", async () => {
  const { env, calls } = envWith();
  env.TEST_TOKEN = "the-test-token";
  const url = "https://popsradio.chrisbarlow.nz/portal/api/channels";
  const post = (u, headers = {}) => portalApi(new Request(u, { method: "POST", headers, body: JSON.stringify({ name: "kitchen" }) }), env, new URL(u));
  assert.equal((await post(url)).status, 401);
  assert.equal((await post(url, { "Cf-Access-Jwt-Assertion": "not.a.token" })).status, 401);
  assert.equal((await post(`${url}?token=the-test-token`)).status, 401);
  assert.deepEqual(calls, []);
});

test("a Person Access let in who is in no Account gets 404 on every route, and nothing is written (#334)", async () => {
  const { env, calls } = envWith();
  for (const [path, method, body] of [
    ["/portal/api/channels", "GET"],
    ["/portal/api/channels", "POST", { name: "kitchen" }],
    [`/portal/api/channels/${"a".repeat(32)}`, "PATCH", { name: "pantry" }],
    ["/portal/api/changes", "GET"],
  ]) {
    const r = await call(env, path, { method, body, email: "stranger@example.com" });
    assert.equal(r.status, 404, `${method} ${path}`);
    assert.deepEqual(await r.json(), { error: "No such Account" });
  }
  env.STEWARDS = "steward@example.com";
  assert.equal((await call(env, "/portal/api/channels", { email: "steward@example.com" })).status, 404, "a Steward in no Account too");
  assert.deepEqual(calls, []);
});
