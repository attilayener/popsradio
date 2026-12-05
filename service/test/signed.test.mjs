// Unit tests for a Radio's signed request (RFC 0003, "Signing a request"): the RFC's
// test vector, and the refusals that need no state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSigned, signedText, EMPTY_HASH } from "../src/signed.ts";
import { testRadio } from "./pair-radio.mjs";

// RFC 8032 test 1, as RFC 0003's example uses it.
const VECTOR = {
  seed: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
  key: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
  ts: 1764792000000,
  nonce: "AAECAwQFBgcICQoLDA0ODw",
  sig: "w-YQNopQEVxXJKB3DLP3U9W2cR7Ll32t8K_AAQn3HxX4G9cTpc20Tc4KEoBzcZhDcFivNT5S72M35ywTzh8OAA",
};
const VECTOR_URL = `https://pops-api.chrisbarlow.nz/radio/channels?key=${VECTOR.key}&ts=${VECTOR.ts}&nonce=${VECTOR.nonce}&sig=${VECTOR.sig}`;

test("the signed text is RFC 0003's five lines", () => {
  assert.equal(
    signedText("GET", "/radio/channels", `key=${VECTOR.key}&ts=${VECTOR.ts}&nonce=${VECTOR.nonce}`, EMPTY_HASH),
    `overline-v1\nGET\n/radio/channels\nkey=${VECTOR.key}&ts=${VECTOR.ts}&nonce=${VECTOR.nonce}\n${EMPTY_HASH}`,
  );
});

test("RFC 0003's test vector verifies", async () => {
  const got = await checkSigned(new Request(VECTOR_URL), null, VECTOR.ts);
  assert.deepEqual({ key: got.key, ts: got.ts, nonce: got.nonce }, { key: VECTOR.key, ts: VECTOR.ts, nonce: VECTOR.nonce });
});

test("the test Radio signs the vector byte for byte", async () => {
  const radio = await testRadio({ seed: Buffer.from(VECTOR.seed, "hex") });
  assert.equal(radio.key, VECTOR.key);
  const url = await radio.signUrl("GET", "https://pops-api.chrisbarlow.nz/radio/channels", undefined, { ts: VECTOR.ts, nonce: Buffer.from(VECTOR.nonce, "base64url") });
  assert.equal(url, VECTOR_URL);
});

test("a changed byte anywhere is a bad signature", async () => {
  const swaps = [
    VECTOR_URL.replace("/radio/channels", "/radio/channelz"),
    VECTOR_URL.replace(`ts=${VECTOR.ts}`, `ts=${VECTOR.ts + 1}`),
    VECTOR_URL.replace("&sig=", "&token=x&sig="),
  ];
  for (const url of swaps) assert.deepEqual(await checkSigned(new Request(url), null, VECTOR.ts), { status: 401, error: "Bad signature" }, url);
  const post = await checkSigned(new Request(VECTOR_URL, { method: "POST" }), new TextEncoder().encode("{}"), VECTOR.ts);
  assert.deepEqual(post, { status: 401, error: "Bad signature" }, "a method and body it didn't sign");
});

test("a ts more than 5 minutes off is 401 Clock, either way", async () => {
  for (const off of [-6, 6]) assert.deepEqual(await checkSigned(new Request(VECTOR_URL), null, VECTOR.ts + off * 60_000), { status: 401, error: "Clock" });
  assert.equal((await checkSigned(new Request(VECTOR_URL), null, VECTOR.ts + 4 * 60_000)).key, VECTOR.key);
});

test("sig not last, sig twice, or a parameter missing or malformed is 400", async () => {
  const q = `key=${VECTOR.key}&ts=${VECTOR.ts}&nonce=${VECTOR.nonce}`;
  const bad = [
    `sig=${VECTOR.sig}&${q}`,
    `${q}&sig=${VECTOR.sig}&x=1`,
    `${q}&sig=${VECTOR.sig}&sig=${VECTOR.sig}`,
    `ts=${VECTOR.ts}&nonce=${VECTOR.nonce}&sig=${VECTOR.sig}`,
    `key=${VECTOR.key}&key=${VECTOR.key}&ts=${VECTOR.ts}&nonce=${VECTOR.nonce}&sig=${VECTOR.sig}`,
    `${q.replace(String(VECTOR.ts), "17647920000.5")}&sig=${VECTOR.sig}`,
    `${q.replace(VECTOR.nonce, "AAEC")}&sig=${VECTOR.sig}`,
    `${q.replace(VECTOR.key, VECTOR.key + "A")}&sig=${VECTOR.sig}`,
    `${q.replace(VECTOR.key, VECTOR.key.replace(/.$/, "p"))}&sig=${VECTOR.sig}`, // not the canonical spelling
    `${q}&sig=${VECTOR.sig.slice(1)}`,
  ];
  for (const query of bad) assert.equal((await checkSigned(new Request(`https://h/radio/channels?${query}`), null, VECTOR.ts)).status, 400, query);
});
