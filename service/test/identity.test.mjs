// Unit tests for the identity seam (#330): one check turns a request into a Person, a
// Steward, a Radio or nobody. Access tokens are signed here with a key made for the
// test, the way Access signs them (RS256); the team's certs URL is a stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { register } from "node:module";
import { identify } from "../src/identity.ts";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-of-the-portal-app";
const TOKEN = "the-test-token";
// Workers' own; node has none.
crypto.subtle.timingSafeEqual ??= (a, b) => Buffer.from(a).equals(Buffer.from(b));

const rsa = () =>
  crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
const pair = await rsa();
const other = await rsa();
const keys = [{ ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" }];

globalThis.fetch = async (url) => {
  assert.equal(String(url), `https://${TEAM}/cdn-cgi/access/certs`);
  return Response.json({ keys });
};

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const part = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
async function signed(claims, { kid = "k1", key = pair.privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = `${part({ alg: "RS256", kid, typ: "JWT" })}.${part({ aud: [AUD], iss: `https://${TEAM}`, iat: now, exp: now + 3600, ...claims })}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head));
  return `${head}.${b64url(new Uint8Array(sig))}`;
}

const env = (more = {}) => ({ ACCESS_AUD: AUD, ACCESS_TEAM_DOMAIN: TEAM, TEST_TOKEN: TOKEN, STEWARDS: "", ...more });
const req = (query = "", headers = {}) => new Request(`https://pops-api.chrisbarlow.nz/x${query}`, { headers });
const withAccess = async (claims, opts) => req("", { "Cf-Access-Jwt-Assertion": await signed(claims, opts) });

test("a good Access token: a Person, by their email", async () => {
  assert.deepEqual(await identify(await withAccess({ email: "pop@example.com" }), env()), { kind: "person", who: "pop@example.com" });
});

test("an Access service token: a Person named service:<client id>, as the record of changes names it", async () => {
  assert.deepEqual(await identify(await withAccess({ common_name: "abc123.access" }), env()), { kind: "person", who: "service:abc123.access" });
});

test("a Person on the Steward list: a Steward, whatever the case of their email", async () => {
  const stewards = env({ STEWARDS: "chris@example.com, Richard@Example.com" });
  assert.deepEqual(await identify(await withAccess({ email: "chris@example.com" }), stewards), { kind: "steward", who: "chris@example.com" });
  assert.deepEqual(await identify(await withAccess({ email: "richard@example.com" }), stewards), { kind: "steward", who: "richard@example.com" });
  assert.deepEqual(await identify(await withAccess({ email: "pop@example.com" }), stewards), { kind: "person", who: "pop@example.com" });
});

test("a service token named on the Steward list: a Steward", async () => {
  const stewards = env({ STEWARDS: "chris@example.com service:abc123.access" });
  assert.deepEqual(await identify(await withAccess({ common_name: "abc123.access" }), stewards), { kind: "steward", who: "service:abc123.access" });
});

test("the Steward list is empty by default: nobody is a Steward", async () => {
  const { STEWARDS, ...unset } = env();
  assert.deepEqual(await identify(await withAccess({ email: "chris@example.com" }), unset), { kind: "person", who: "chris@example.com" });
});

test("a wrong issuer, wrong audience, expired token, unknown key or bad signature: nobody", async () => {
  const now = Math.floor(Date.now() / 1000);
  const bad = [
    await withAccess({ email: "pop@example.com", iss: "https://evil.cloudflareaccess.com" }),
    await withAccess({ email: "pop@example.com", aud: ["another-app"] }),
    await withAccess({ email: "pop@example.com", exp: now - 3600 }),
    await withAccess({ email: "pop@example.com" }, { kid: "k9" }),
    await withAccess({ email: "pop@example.com" }, { key: other.privateKey }),
    req("", { "Cf-Access-Jwt-Assertion": "not.a.token" }),
  ];
  for (const r of bad) assert.equal((await identify(r, env({ STEWARDS: "pop@example.com" }))).kind, "nobody");
});

test("an Access token but no audience or team set up: nobody", async () => {
  assert.equal((await identify(await withAccess({ email: "pop@example.com" }), env({ ACCESS_AUD: "" }))).kind, "nobody");
});

// A Radio's key is checked by the Account's pairing (RFC 0003; #206 and #207), handed
// to the seam. Here a stand-in pairing that knows one key and one good signature.
const KEY = "k".repeat(43);
const pairing = {
  seen: [],
  async verify(request, url, body) {
    this.seen.push([request, url.search, body]);
    const p = url.searchParams;
    if (p.get("key") !== KEY) return { status: 403, error: "Not paired" };
    if (p.get("sig") !== "good") return { status: 401, error: "Bad signature" };
    return { radio: { ref: "r1", key: KEY, name: "Pop", channels: [] } };
  },
};

test("a good Radio signature: a Radio, by its key, with what the pairing knows of it", async () => {
  const body = new Uint8Array([1, 2, 3]);
  const r = req(`?key=${KEY}&ts=1&nonce=n&sig=good`);
  assert.deepEqual(await identify(r, env(), { pairing, body }), { kind: "radio", key: KEY, radio: { ref: "r1", key: KEY, name: "Pop", channels: [] } });
  assert.deepEqual(pairing.seen.at(-1).slice(1), [`?key=${KEY}&ts=1&nonce=n&sig=good`, body]);
});

test("a Radio the pairing finds in an Account comes with that Account and its Person (#320), or null for none", async () => {
  const found = (person) => ({ verify: async () => ({ radio: { ref: "r1", key: KEY, name: "Pop", channels: [] }, account: "acct-a", person }) });
  const r = () => req(`?key=${KEY}&ts=1&nonce=n&sig=good`);
  const radio = { ref: "r1", key: KEY, name: "Pop", channels: [] };
  assert.deepEqual(await identify(r(), env(), { pairing: found("pat@example.com") }), { kind: "radio", key: KEY, radio, account: "acct-a", person: "pat@example.com" });
  assert.deepEqual(await identify(r(), env(), { pairing: found(null) }), { kind: "radio", key: KEY, radio, account: "acct-a", person: null });
});

test("an unknown key or a bad Radio signature: nobody, with the pairing's refusal", async () => {
  assert.deepEqual(await identify(req(`?key=${"x".repeat(43)}&ts=1&nonce=n&sig=good`), env(), { pairing }), { kind: "nobody", refused: { status: 403, error: "Not paired" } });
  assert.deepEqual(await identify(req(`?key=${KEY}&ts=1&nonce=n&sig=forged`), env(), { pairing }), { kind: "nobody", refused: { status: 401, error: "Bad signature" } });
});

test("a signed request with no pairing given: the service's own, which refuses a bad signature before asking any Account", async () => {
  const got = await identify(req(`?key=${KEY}&ts=1&nonce=n&sig=good`), env());
  assert.equal(got.kind, "nobody");
  assert.equal(got.refused.status, 400); // env() has no directory: the signature is refused before it is asked
});

test("TEMPORARY(hack day): the shared test token is a Radio with no key of its own", async () => {
  assert.deepEqual(await identify(req(`?token=${TOKEN}&name=Pop`), env()), { kind: "radio", key: null });
  assert.equal((await identify(req("?token=wrong"), env())).kind, "nobody");
  assert.equal((await identify(req("?token="), env())).kind, "nobody");
  assert.equal((await identify(req(`?token=${TOKEN}`), env({ TEST_TOKEN: "" }))).kind, "nobody");
});

test("no credential at all: nobody", async () => {
  assert.deepEqual(await identify(req(), env()), { kind: "nobody" });
});

test("the first credential that checks out decides: a refused one beside the test token leaves the token's Radio, as before the seam", async () => {
  const badAccess = { "Cf-Access-Jwt-Assertion": "not.a.token" };
  assert.deepEqual(await identify(req(`?token=${TOKEN}`, badAccess), env()), { kind: "radio", key: null });
  // The refusal comes with it, for a route that needs a Radio's own key (#207, by reference).
  assert.deepEqual(await identify(req(`?key=${KEY}&ts=1&nonce=n&sig=forged&token=${TOKEN}`), env(), { pairing }), { kind: "radio", key: null, refused: { status: 401, error: "Bad signature" } });
  const tokenBesideRefused = await identify(req(`?key=${KEY}&ts=1&nonce=n&sig=good&token=${TOKEN}`), env());
  assert.equal(tokenBesideRefused.kind, "radio");
  assert.equal(tokenBesideRefused.key, null);
  assert.equal(tokenBesideRefused.refused.status, 400);
  // A good Access token comes first, as the Portal API has always taken it.
  assert.equal((await identify(await withAccess({ email: "pop@example.com" }).then((r) => req(`?token=${TOKEN}`, Object.fromEntries(r.headers))), env())).kind, "person");
});

test("a Radio route answers the test token as before, whatever else the request carries", async () => {
  // Lets Node load transcribe.ts's imports, which leave off ".ts" (as no-speech.test.mjs does).
  register("data:text/javascript," + encodeURIComponent(`export function resolve(spec, ctx, next) { return next(/^\\.\\/[\\w-]+$/.test(spec) ? spec + ".ts" : spec, ctx); }`));
  const { transcripts } = await import("../src/transcribe.ts");
  const ask = async (query, headers = {}) => {
    const url = new URL(`https://pops-api.chrisbarlow.nz/transcripts?channel=Bad_Name&before=5${query}`);
    // One open Account, as a bad channel asks whether the Radio's Account is closed first (#447).
    const accounts = { DIRECTORY: { idFromName: () => "directory", get: () => ({ firstAccount: async () => "first" }) }, ACCOUNT: { idFromString: (id) => id, get: () => ({ closed: async () => false }) } };
    return (await transcripts(new Request(url, { headers }), env(accounts), url)).status;
  };
  // Past the check, the bad channel is 400; refused at it, 401.
  assert.equal(await ask(`&token=${TOKEN}`), 400);
  assert.equal(await ask(`&token=${TOKEN}&key=${KEY}&ts=1&nonce=n&sig=x`), 400);
  assert.equal(await ask(`&token=${TOKEN}`, { "Cf-Access-Jwt-Assertion": "not.a.token" }), 400);
  assert.equal(await ask("&token=wrong"), 401);
  assert.equal(await ask(""), 401);
});

test("a refused signature and a wrong token: nobody, with the pairing's refusal", async () => {
  assert.deepEqual(await identify(req(`?key=${KEY}&ts=1&nonce=n&sig=forged&token=wrong`), env(), { pairing }), { kind: "nobody", refused: { status: 401, error: "Bad signature" } });
});

// Nothing but the seam reads a credential (#330). The seam's own files may; any other
// file in src/ that does fails here, and so fails CI.
const SEAM = new Set(["identity.ts", "access.ts", "token.ts"]);
const READS = [/Cf-Access-Jwt-Assertion/i, /\.get\(\s*["'](token|sig|key)["']\s*\)/, /\btokenOk\b/, /\bverifyAccess\b/, /\baccessPerson\b/, /\bheaders\.get\(\s*["']Authorization["']/i];

test("no route reads a token or signature except through the seam", async () => {
  const dir = new URL("../src/", import.meta.url);
  const found = [];
  for (const f of await readdir(dir)) {
    if (!f.endsWith(".ts") || SEAM.has(f)) continue;
    const text = await readFile(new URL(f, dir), "utf8");
    for (const re of READS) if (re.test(text)) found.push(`${f}: ${re}`);
  }
  assert.deepEqual(found, []);
});
