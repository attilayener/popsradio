// The APNs sender (#312, protocol "When the Service Pushes"): the request it builds for a
// Push to Talk push, against a fake APNs (a stand-in for fetch). Token-based auth: an
// ES256 JWT from the .p8 key, reused for up to an hour, never logged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";

const { apnsSender, TOPIC } = await import("../src/apns.ts");

/** A .p8 key as Apple gives it: a P-256 private key, PKCS #8 in PEM. */
function p8() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(), publicKey };
}

const DEVICE = "0f".repeat(32);

/** A fake APNs: each request it was sent, answered with `status` and `reason`. */
function fakeFetch(status = 200, reason) {
  const seen = [];
  const fn = async (url, init) => {
    seen.push({ url: String(url), method: init.method, headers: new Headers(init.headers), body: init.body });
    return new Response(reason ? JSON.stringify({ reason }) : null, { status, headers: { "apns-id": "an-id" } });
  };
  return { seen, fn };
}

const part = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

function config(key, more = {}) {
  return { APNS_KEY_P8: key.pem, APNS_KEY_ID: "ABC123DEFG", APPLE_TEAM_ID: "TEAM456789", ...more };
}

test("a push is a POST to the environment's host with the Push to Talk headers and the ref alone", async () => {
  const key = p8();
  const apns = fakeFetch();
  const send = apnsSender(config(key), apns.fn);
  assert.deepEqual(await send.send({ token: DEVICE, env: "production", payload: { ref: "3f9c" } }), { status: 200 });
  assert.deepEqual(await send.send({ token: DEVICE, env: "sandbox", payload: { ref: "3f9c" } }), { status: 200 });
  assert.deepEqual(
    apns.seen.map((r) => r.url),
    [`https://api.push.apple.com/3/device/${DEVICE}`, `https://api.sandbox.push.apple.com/3/device/${DEVICE}`],
  );
  const [r] = apns.seen;
  assert.equal(r.method, "POST");
  assert.equal(r.headers.get("apns-push-type"), "pushtotalk");
  assert.equal(r.headers.get("apns-topic"), "nz.chrisbarlow.popsradio.voip-ptt");
  assert.equal(TOPIC, "nz.chrisbarlow.popsradio.voip-ptt");
  assert.equal(r.headers.get("apns-priority"), "10");
  assert.equal(r.headers.get("apns-expiration"), "0");
  assert.equal(r.body, '{"ref":"3f9c"}');
});

test("the topic is the service's setting when APNS_TOPIC is set", async () => {
  const apns = fakeFetch();
  await apnsSender(config(p8(), { APNS_TOPIC: "nz.example.other.voip-ptt" }), apns.fn).send({ token: DEVICE, env: "production", payload: { ref: "r" } });
  assert.equal(apns.seen[0].headers.get("apns-topic"), "nz.example.other.voip-ptt");
});

test("the JWT is ES256 from the .p8 key, with the key id and the team, and verifies", async () => {
  const key = p8();
  const apns = fakeFetch();
  const before = Math.floor(Date.now() / 1000);
  await apnsSender(config(key), apns.fn).send({ token: DEVICE, env: "production", payload: { ref: "r" } });
  const auth = apns.seen[0].headers.get("authorization");
  assert.match(auth, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  const [h, c, s] = auth.slice(7).split(".");
  assert.deepEqual(part(h), { alg: "ES256", kid: "ABC123DEFG" });
  const claims = part(c);
  assert.equal(claims.iss, "TEAM456789");
  assert.ok(claims.iat >= before && claims.iat <= Math.ceil(Date.now() / 1000));
  const ok = verify("sha256", Buffer.from(`${h}.${c}`), { key: key.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
  assert.ok(ok, "the signature verifies with the key's public half");
});

test("the JWT is reused for under an hour, then made again", async () => {
  const key = p8();
  const apns = fakeFetch();
  let now = 1_800_000_000_000;
  const send = apnsSender(config(key), apns.fn, () => now);
  const push = { token: DEVICE, env: "production", payload: { ref: "r" } };
  await send.send(push);
  now += 30 * 60 * 1000;
  await send.send(push);
  now += 30 * 60 * 1000;
  await send.send(push);
  const jwts = apns.seen.map((r) => r.headers.get("authorization"));
  assert.equal(jwts[0], jwts[1], "the same token half an hour on");
  assert.notEqual(jwts[1], jwts[2], "a new one an hour on");
  assert.equal(part(jwts[2].slice(7).split(".")[1]).iat, now / 1000);
});

test("a refused JWT is made again for the next push", async () => {
  const key = p8();
  let now = 1_800_000_000_000;
  const apns = fakeFetch(403, "ExpiredProviderToken");
  const send = apnsSender(config(key), apns.fn, () => now);
  const push = { token: DEVICE, env: "production", payload: { ref: "r" } };
  assert.deepEqual(await send.send(push), { status: 403, reason: "ExpiredProviderToken" });
  now += 1000;
  await send.send(push);
  assert.notEqual(apns.seen[0].headers.get("authorization"), apns.seen[1].headers.get("authorization"));
});

test("APNs' answer comes back as its status and reason; a failed fetch as status 0", async () => {
  const key = p8();
  assert.deepEqual(await apnsSender(config(key), fakeFetch(410, "Unregistered").fn).send({ token: DEVICE, env: "production", payload: { ref: "r" } }), { status: 410, reason: "Unregistered" });
  assert.deepEqual(await apnsSender(config(key), fakeFetch(400, "BadDeviceToken").fn).send({ token: DEVICE, env: "sandbox", payload: { ref: "r" } }), { status: 400, reason: "BadDeviceToken" });
  const logged = [];
  const error = console.error;
  console.error = (...a) => logged.push(a.join(" "));
  try {
    // A runtime may name the URL, device token and all, in its error: it is scrubbed.
    const broken = async (url) => {
      throw new TypeError(`Server returned invalid HTTP response for ${url}`);
    };
    assert.deepEqual(await apnsSender(config(key), broken).send({ token: DEVICE, env: "production", payload: { ref: "r" } }), {
      status: 0,
      reason: "Server returned invalid HTTP response for https://api.push.apple.com/3/device/<token>",
    });
  } finally {
    console.error = error;
  }
  assert.equal(logged.length, 1);
  assert.ok(!logged[0].includes(DEVICE), "never the device token");
});

test("nothing the sender logs carries the key or the JWT", async () => {
  const key = p8();
  const logged = [];
  const [log, error, warn] = [console.log, console.error, console.warn];
  console.log = console.error = console.warn = (...a) => logged.push(a.map(String).join(" "));
  const apns = fakeFetch(403, "InvalidProviderToken");
  try {
    await apnsSender(config(key), apns.fn).send({ token: DEVICE, env: "production", payload: { ref: "r" } });
  } finally {
    [console.log, console.error, console.warn] = [log, error, warn];
  }
  const jwt = apns.seen[0].headers.get("authorization").slice(7);
  const body = key.pem.split("\n")[1];
  for (const l of logged) {
    assert.ok(!l.includes(jwt) && !l.includes(jwt.split(".")[2]), "no JWT");
    assert.ok(!l.includes(body), "no key");
  }
});
