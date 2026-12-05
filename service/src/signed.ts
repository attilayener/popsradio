// A request signed with a Radio's own key (RFC 0003, "Signing a request"). This file
// does the checks that need no state: the four parameters, the signature over the
// signed text, and the clock. What the key is, and whether its nonce was seen, is the
// Account's (src/radios.ts). Only the pairing (src/radio.ts) calls it, and only when the
// identity seam (src/identity.ts) hands it a signed request: no route reads a signature.

/** How far a Radio's `ts` may be from the service's clock, either way. */
export const CLOCK_MS = 5 * 60 * 1000;

/** The SHA-256 of no bytes, base64url: the body hash of a request with no body. */
export const EMPTY_HASH = "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU";

export interface Signed {
  key: string; // base64url, 43 characters
  ts: number;
  nonce: string; // base64url, 22 characters
}

/** Why a signed request was refused: its status and the words for `{"error"}`. */
export type Refusal = { status: 400 | 401; error: string };

const B64URL = /^[A-Za-z0-9_-]+$/;

/** base64url without padding, decoded, if it is exactly `bytes` long and in its one canonical spelling. */
function decode(text: string | null, bytes: number): Uint8Array | null {
  if (text === null || !B64URL.test(text) || text.length !== Math.ceil((bytes * 4) / 3)) return null;
  const raw = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const out = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  return out.length === bytes && encode(out) === text ? out : null;
}

export function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The five lines a Radio signs, joined by line feeds, with none at the end. */
export function signedText(method: string, path: string, query: string, bodyHash: string): string {
  return ["overline-v1", method, path, query, bodyHash].join("\n");
}

/** The request's path and query exactly as sent, from its URL. */
function asSent(url: string): { path: string; query: string } {
  const afterHost = url.indexOf("/", url.indexOf("//") + 2);
  const rest = afterHost < 0 ? "/" : url.slice(afterHost);
  const q = rest.indexOf("?");
  return q < 0 ? { path: rest, query: "" } : { path: rest.slice(0, q), query: rest.slice(q + 1) };
}

/**
 * Checks a signed request, steps 1 to 3 of RFC 0003: the parameters, the signature and
 * the clock. `body` is the request's body, which the signature covers; null for none.
 */
export async function checkSigned(request: Request, body: Uint8Array | null, now = Date.now()): Promise<Signed | Refusal> {
  const { path, query } = asSent(request.url);
  const parts = query.split("&");
  const sigs = parts.filter((p) => p.startsWith("sig="));
  const params = new URLSearchParams(query);
  const once = (name: string) => (params.getAll(name).length === 1 ? params.get(name) : null);
  const key = decode(once("key"), 32);
  const nonce = decode(once("nonce"), 16);
  const tsText = once("ts");
  if (sigs.length !== 1 || !parts[parts.length - 1].startsWith("sig=")) return { status: 400, error: "The sig parameter must come last, once" };
  const sig = decode(sigs[0].slice(4), 64);
  if (!key || !nonce || !sig || tsText === null || !/^\d{1,16}$/.test(tsText)) return { status: 400, error: "Key, ts, nonce and sig are needed, well formed" };

  const hash = encode(new Uint8Array(await crypto.subtle.digest("SHA-256", body ?? new Uint8Array())));
  const text = signedText(request.method, path, query.slice(0, query.length - sigs[0].length - 1), hash);
  let good = false;
  try {
    const pub = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, ["verify"]);
    good = await crypto.subtle.verify({ name: "Ed25519" }, pub, sig, new TextEncoder().encode(text));
  } catch {
    good = false; // a key that isn't a point on the curve
  }
  if (!good) return { status: 401, error: "Bad signature" };

  const ts = Number(tsText);
  if (Math.abs(now - ts) > CLOCK_MS) return { status: 401, error: "Clock" };
  return { key: encode(key), ts, nonce: encode(nonce) };
}
