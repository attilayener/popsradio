// Signing a request with the browser Radio's own key (RFC 0003). Run: node --test talk/talk-sign.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { signUrl, q } from "./talk-sign.js";

// RFC 0003's test vector: RFC 8032's test 1 key, as a PKCS #8 for WebCrypto.
const SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const vectorKey = async () => ({
  privateKey: await crypto.subtle.importKey("pkcs8", Buffer.from(`302e020100300506032b657004220420${SEED}`, "hex"), { name: "Ed25519" }, false, ["sign"]),
  pub: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
});
const nonce = Uint8Array.from({ length: 16 }, (_, i) => i);
const EMPTY = "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU";

async function verifies(pubText, method, path, query, hash = EMPTY) {
  const [signed, sig] = query.split("&sig=");
  const text = ["overline-v1", method, path, signed, hash].join("\n");
  const pub = await crypto.subtle.importKey("raw", Buffer.from(pubText, "base64url"), { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "Ed25519" }, pub, Buffer.from(sig, "base64url"), new TextEncoder().encode(text));
}

test("signs RFC 0003's test vector exactly", async () => {
  const url = await signUrl(await vectorKey(), "GET", "https://pops-api.chrisbarlow.nz/radio/channels", { ts: 1764792000000, nonce });
  assert.equal(
    url,
    "https://pops-api.chrisbarlow.nz/radio/channels?key=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&ts=1764792000000&nonce=AAECAwQFBgcICQoLDA0ODw" +
      "&sig=w-YQNopQEVxXJKB3DLP3U9W2cR7Ll32t8K_AAQn3HxX4G9cTpc20Tc4KEoBzcZhDcFivNT5S72M35ywTzh8OAA",
  );
});

test("the query already in the URL is signed as sent, and sig comes last", async () => {
  const key = await vectorKey();
  const url = await signUrl(key, "GET", "ws://127.0.0.1:8787/ref/3f9c/ws?token=a%27b", { ts: 1, nonce });
  const [path, query] = url.replace("ws://127.0.0.1:8787", "").split("?");
  assert.equal(path, "/ref/3f9c/ws");
  assert.match(query, /^token=a%27b&key=11qY[^&]+&ts=1&nonce=AAECAwQFBgcICQoLDA0ODw&sig=[A-Za-z0-9_-]{86}$/);
  assert.ok(await verifies(key.pub, "GET", path, query));
});

test("a body is signed by its SHA-256", async () => {
  const key = await vectorKey();
  const body = new TextEncoder().encode('{"alg":"Ed25519","model":"browser"}');
  const url = await signUrl(key, "POST", "http://localhost:8787/radio/pair", { ts: 5, nonce, body });
  const hash = Buffer.from(await crypto.subtle.digest("SHA-256", body)).toString("base64url");
  assert.ok(await verifies(key.pub, "POST", "/radio/pair", url.split("?")[1], hash));
});

test("a nonce is new for every request", async () => {
  const key = await vectorKey();
  const a = await signUrl(key, "GET", "http://localhost/radio/channels", { ts: 1 });
  const b = await signUrl(key, "GET", "http://localhost/radio/channels", { ts: 1 });
  assert.notEqual(new URL(a).searchParams.get("nonce"), new URL(b).searchParams.get("nonce"));
  assert.match(new URL(a).searchParams.get("nonce"), /^[A-Za-z0-9_-]{22}$/);
});

test("q encodes so that a URL parser leaves the query exactly as signed", () => {
  const raw = "a'b!c(d)*e f&g";
  assert.equal(q(raw), "a%27b%21c%28d%29%2Ae%20f%26g");
  assert.equal(new URL(`ws://h/x?token=${q(raw)}`).search, `?token=${q(raw)}`);
});
