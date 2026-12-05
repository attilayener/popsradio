// Unit tests for the Cloudflare Access check on the Portal's admin API (#204).
// Tokens are signed here with a key made for the test, the way Access signs them (RS256).
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyAccess } from "../src/access.ts";

const ISSUER = "https://team.cloudflareaccess.com";
const AUD = "aud-of-the-portal-app";
const NOW = 1_800_000_000;

const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const other = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const keys = [{ ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" }];

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const part = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));

async function sign(claims, { kid = "k1", key = pair.privateKey, alg = "RS256" } = {}) {
  const head = `${part({ alg, kid, typ: "JWT" })}.${part(claims)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head));
  return `${head}.${b64url(new Uint8Array(sig))}`;
}

const good = { aud: [AUD], iss: ISSUER, email: "admin@example.com", iat: NOW - 60, nbf: NOW - 60, exp: NOW + 3600 };
const opts = { aud: AUD, issuer: ISSUER, keys, now: NOW };

test("a token Access signed for the Portal app: let in, with the Admin's email", async () => {
  assert.deepEqual(await verifyAccess(await sign(good), opts), { admin: "admin@example.com", email: "admin@example.com" });
});

test("aud as a plain string is accepted too", async () => {
  assert.deepEqual(await verifyAccess(await sign({ ...good, aud: AUD }), opts), { admin: "admin@example.com", email: "admin@example.com" });
});

test("no token, or not a token: refused", async () => {
  assert.equal(await verifyAccess(null, opts), "missing");
  assert.equal(await verifyAccess("", opts), "missing");
  assert.equal(await verifyAccess("not.a.token", opts), "malformed");
  assert.equal(await verifyAccess("onlyone", opts), "malformed");
});

test("signed by a key Access doesn't publish: refused", async () => {
  assert.equal(await verifyAccess(await sign(good, { key: other.privateKey }), opts), "bad signature");
  assert.equal(await verifyAccess(await sign(good, { kid: "k9" }), opts), "unknown key");
});

test("a changed payload breaks the signature", async () => {
  const [h, , s] = (await sign(good)).split(".");
  assert.equal(await verifyAccess(`${h}.${part({ ...good, email: "someone@else.com" })}.${s}`, opts), "bad signature");
});

test("only RS256", async () => {
  assert.equal(await verifyAccess(await sign(good, { alg: "none" }), opts), "malformed");
  assert.equal(await verifyAccess(await sign(good, { alg: "HS256" }), opts), "malformed");
});

test("for another Access app, or from another team: refused", async () => {
  assert.equal(await verifyAccess(await sign({ ...good, aud: ["some-other-app"] }), opts), "wrong audience");
  assert.equal(await verifyAccess(await sign({ ...good, iss: "https://evil.cloudflareaccess.com" }), opts), "wrong issuer");
});

test("expired, or not yet valid (past a minute of clock skew): refused", async () => {
  assert.equal(await verifyAccess(await sign({ ...good, exp: NOW - 120 }), opts), "expired");
  assert.equal(await verifyAccess(await sign({ ...good, nbf: NOW + 600 }), opts), "not yet valid");
  assert.equal(await verifyAccess(await sign({ ...good, exp: undefined }), opts), "expired");
});

test("no audience or issuer set up: everything refused", async () => {
  assert.equal(await verifyAccess(await sign(good), { ...opts, aud: "" }), "not set up");
  assert.equal(await verifyAccess(await sign(good), { ...opts, issuer: "" }), "not set up");
});

test("an Access service token (no email, its client ID as common_name): let in as service:<client id>", async () => {
  const { email, ...service } = good;
  assert.deepEqual(await verifyAccess(await sign({ ...service, common_name: "abc123.access" }), opts), { admin: "service:abc123.access" });
  assert.deepEqual(await verifyAccess(await sign({ ...service, email: "", common_name: "abc123.access" }), opts), { admin: "service:abc123.access" });
});

// A Person signing in on a Radio (#321): the sign-in app's token must be fresh, issued in the last 10 minutes.
test("with maxAge: a token issued too long ago, or with no iat, is refused; one issued in the future isn't valid yet", async () => {
  const fresh = { ...opts, maxAge: 600 };
  const pat = { admin: "admin@example.com", email: "admin@example.com" };
  assert.deepEqual(await verifyAccess(await sign({ ...good, iat: NOW - 590 }), fresh), pat);
  assert.equal(await verifyAccess(await sign({ ...good, iat: NOW - 660 }), fresh), "too old");
  assert.equal(await verifyAccess(await sign({ ...good, iat: undefined }), fresh), "too old");
  assert.equal(await verifyAccess(await sign({ ...good, iat: NOW + 600 }), fresh), "not yet valid");
  // Without maxAge, as the Portal checks, the age doesn't matter.
  assert.deepEqual(await verifyAccess(await sign({ ...good, iat: NOW - 86400 }), opts), pat);
});
