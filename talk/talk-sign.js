// Signing a request with the browser Radio's own key, as RFC 0003's "Signing a request"
// sets out. No DOM, so node --test checks it against the RFC's test vector.
//
// A signed request carries key, ts and nonce, then sig last. The signature covers five
// lines: overline-v1, the method, the path, the query up to &sig=, and the body's SHA-256.
// The query is signed exactly as sent, so every value in it goes through q(), which leaves
// nothing for a URL parser to re-encode.

/** base64url without padding. */
export function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * A query value, percent-encoded. encodeURIComponent leaves ! ' ( ) * alone, and a URL
 * parser encodes ' in a query, which would change the query from what was signed.
 */
export function q(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

const enc = new TextEncoder();

/**
 * The URL with key, ts, nonce and sig added, sig last. `key` is { privateKey, pub }: the
 * Radio's signing key and its public key in base64url. `url` may already have a query,
 * built with q(). `ts` is when, in ms (the Radio's clock plus its offset from the
 * service's); `nonce` is fixed only for the test vector; `body` is the bytes sent, if any.
 */
export async function signUrl(key, method, url, { ts = Date.now(), nonce = crypto.getRandomValues(new Uint8Array(16)), body = new Uint8Array(0) } = {}) {
  const at = url.indexOf("?");
  const head = at < 0 ? url : url.slice(0, at);
  const given = at < 0 ? "" : url.slice(at + 1);
  const query = `${given ? `${given}&` : ""}key=${key.pub}&ts=${Math.round(ts)}&nonce=${b64url(nonce)}`;
  const path = new URL(head).pathname;
  const bytes = typeof body === "string" ? enc.encode(body) : body;
  const hash = b64url(await crypto.subtle.digest("SHA-256", bytes));
  const text = ["overline-v1", method, path, query, hash].join("\n");
  const sig = b64url(await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, enc.encode(text)));
  return `${head}?${query}&sig=${sig}`;
}
