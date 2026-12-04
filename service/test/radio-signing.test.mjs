// The scripted Radio's signing (test/radio-signing.mjs) against RFC 0003's test vector.
import { test } from "node:test";
import assert from "node:assert/strict";
import { radioKey, signedUrl, signedText, bodyHash } from "./radio-signing.mjs";

const SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"; // RFC 8032 test 1

test("RFC 0003's test vector: the key, the signed text and the signature", () => {
  const key = radioKey(SEED);
  assert.equal(key.key, "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo");
  assert.equal(bodyHash(null), "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU");
  assert.equal(
    signedText("GET", "/radio/channels", "key=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&ts=1764792000000&nonce=AAECAwQFBgcICQoLDA0ODw", null),
    "overline-v1\nGET\n/radio/channels\nkey=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&ts=1764792000000&nonce=AAECAwQFBgcICQoLDA0ODw\n47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU",
  );
  const url = signedUrl(key, "GET", "https://pops-api.example/radio/channels", null, { ts: 1764792000000, nonce: "AAECAwQFBgcICQoLDA0ODw" });
  assert.equal(
    url,
    "https://pops-api.example/radio/channels?key=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&ts=1764792000000&nonce=AAECAwQFBgcICQoLDA0ODw" +
      "&sig=w-YQNopQEVxXJKB3DLP3U9W2cR7Ll32t8K_AAQn3HxX4G9cTpc20Tc4KEoBzcZhDcFivNT5S72M35ywTzh8OAA",
  );
});

test("a query already there, such as the token, is kept first and signed with the rest", () => {
  const url = new URL(signedUrl(radioKey(), "GET", "https://pops-api.example/ref/abc/ws?token=t"));
  assert.match(url.search, /^\?token=t&key=[\w-]{43}&ts=\d+&nonce=[\w-]{22}&sig=[\w-]{86}$/);
});
