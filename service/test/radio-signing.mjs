// A scripted paired Radio's side of RFC 0003: its Ed25519 key, and signing a request.
// For the smoke checks and laptop tools; the service's own check is pairing's (#206).
//
//   import { radioKey, signedUrl } from "./radio-signing.mjs";
//   const key = radioKey();                                      // a new key pair
//   const url = signedUrl(key, "GET", `${BASE}/radio/channels`);  // ...&key=…&ts=…&nonce=…&sig=…
//   await fetch(url);
//
// The signed text is five lines: `overline-v1`, the method, the path as sent, the query
// as sent up to `&sig=`, and the body's SHA-256 (base64url, no padding).

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

/** A Radio's key pair: a new one, or from a 32-byte seed (hex) such as RFC 8032's test 1. */
export function radioKey(seedHex) {
  const privateKey = seedHex
    ? createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seedHex, "hex")]), format: "der", type: "pkcs8" })
    : generateKeyPairSync("ed25519").privateKey;
  const pub = createPublicKey(privateKey).export({ format: "jwk" }).x; // 32 raw bytes, base64url
  return { privateKey, key: pub };
}

/** The SHA-256 of a body, base64url: of no bytes for a request without one. */
export const bodyHash = (body) => b64url(createHash("sha256").update(body ?? new Uint8Array(0)).digest());

/** The signed text, as RFC 0003 sets it out. */
export const signedText = (method, path, query, body) => ["overline-v1", method, path, query, bodyHash(body)].join("\n");

/**
 * `url` with key, ts and nonce added to its query and sig last, signed for `method`
 * and `body`. `ts` and `nonce` may be given, for the test vector.
 */
export function signedUrl({ privateKey, key }, method, url, body = null, { ts = Date.now(), nonce = b64url(randomBytes(16)) } = {}) {
  const u = new URL(url);
  const query = `${u.search.slice(1)}${u.search.length > 1 ? "&" : ""}key=${key}&ts=${ts}&nonce=${nonce}`;
  const sig = b64url(sign(null, Buffer.from(signedText(method, u.pathname, query, body)), privateKey));
  return `${u.origin}${u.pathname}?${query}&sig=${sig}`;
}
