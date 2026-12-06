// The identity seam (#330, spec #327 "Identity seam"): one check turns a request into
// exactly one of a Person, a Steward, a Radio or nobody. Every route asks it; nothing
// else reads a token, a header that carries one, or a signature. Replacing Cloudflare
// Access with the service's own sign-in later changes only this file and access.ts.
//
// The first of these the request carries that checks out decides:
//
//   1. a Cf-Access-Jwt-Assertion header: Cloudflare Access's token (src/access.ts). A
//      Person, by their email (or `service:<client id>` for an Access service token);
//      a Steward if that is on the STEWARDS list.
//   2. a `sig` query parameter: a request signed with a Radio's key (RFC 0003), which
//      the pairing checks (src/radio.ts): the directory says which Account has the key,
//      and that Account's register knows the Radio (#206, #334). A Radio, by its key,
//      with its Account and the Person it belongs to: signed in for them (#320), or
//      linked to them (#340); null for none.
//   3. a `token` query parameter. TEMPORARY(hack day): the shared test token
//      (src/token.ts). A Radio with no key of its own.
//
// POST /radio/sign-in is the one request that is two of these at once (#321): a Radio's
// key, which may be new, and a Person's sign-in from the sign-in app (#319). It asks
// signingIn() below instead, which checks the signature as /radio/pair's does (no key
// state) and the token against the sign-in app's audience, never the Portal's.
//
// None that checks out is nobody, with the pairing's refusal if a signature was
// refused. The routes answer as they did before the seam, when each read only its own
// credential: a route that needs a Radio's own key asks for `key !== null`, so the
// test token beside a refused signature doesn't pass for one.
//
// STEWARDS is a plain var: emails, or `service:<client id>` for an Access service
// token, separated by commas or spaces, matched without regard to case. Empty by
// default; set by hand.

import { accessPerson, signInPerson } from "./access.ts";
import { checkSigned } from "./signed.ts";
import { tokenOk } from "./token.ts";
import { pairing } from "./radio.ts";
import type { PairedRadio } from "./radios.ts";

/** What the Account's pairing knows of a Radio. A PairedRadio (src/radios.ts) is one. */
export interface KnownRadio {
  /** Its public key, base64url, as it signs with. */
  key: string;
}

/**
 * The Account's check of a request signed with a Radio's key (RFC 0003), in its order:
 * the parameters, the signature over the request and `body` (null for none), the
 * clock, the key's state, the nonce. `pairing(env)` (src/radio.ts) is one.
 */
export interface RadioCheck {
  verify(request: Request, url: URL, body: Uint8Array | null): Promise<RadioFound | { status: number; error: string }>;
}

/**
 * A Radio the pairing admitted: what it knows of it, and, from the service's own pairing,
 * the Account the directory has its key in and the Person it belongs to (#320), null for
 * none. A stand-in pairing may leave those out.
 */
export interface RadioFound {
  radio: KnownRadio;
  account?: string;
  person?: string | null;
}

export type Identity =
  /** Someone Access let through: their email, or `service:<client id>` for a service token. */
  | { kind: "person"; who: string }
  /** A Person on the service's Steward list. */
  | { kind: "steward"; who: string }
  /**
   * A Radio, by its key. TEMPORARY(hack day): `key: null` is the shared test token, with
   * `refused` if a signature beside it was refused: a route that needs a Radio's own key
   * (RFC 0004, by reference) answers with that.
   */
  | { kind: "radio"; key: string; radio: KnownRadio; account?: string; person?: string | null }
  | { kind: "radio"; key: null; refused?: Refusal }
  /** No one the service knows. `refused` is RFC 0003's answer when a Radio's signature was refused. */
  | { kind: "nobody"; refused?: Refusal };

export interface IdentifyOpts {
  /** The request's body, for a signed request: its signature covers it. */
  body?: Uint8Array | null;
  /** The pairing, which checks Radio keys. `pairing(env)` (src/radio.ts) unless given. */
  pairing?: RadioCheck;
}

/** Who is asking: a Person, a Steward, a Radio, or nobody. */
export async function identify(request: Request, env: Env, opts: IdentifyOpts = {}): Promise<Identity> {
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  const who = jwt === null ? null : await accessPerson(jwt, env);
  if (who !== null) return { kind: stewards(env).has(who.toLowerCase()) ? "steward" : "person", who };

  const url = new URL(request.url);
  let refused: Refusal | undefined;
  if (url.searchParams.has("sig")) {
    const got = await (opts.pairing ?? pairing(env)).verify(request, url, opts.body ?? null);
    if ("radio" in got) {
      const { radio, account, person } = got;
      return { kind: "radio", key: radio.key, radio, ...(account !== undefined && { account, person: person ?? null }) };
    }
    console.log(`radio signature refused: ${got.status} ${got.error}`);
    refused = { status: got.status, error: got.error };
  }

  const token = url.searchParams.get("token");
  if (token !== null && (await tokenOk(token, env))) return refused ? { kind: "radio", key: null, refused } : { kind: "radio", key: null };
  return refused ? { kind: "nobody", refused } : { kind: "nobody" };
}

/** RFC 0003's answer when a Radio's signature was refused, or a route's refusal of a request. */
export interface Refusal {
  status: number;
  error: string;
}

/** A Radio, by its own key. */
export type RadioByKey = Extract<Identity, { kind: "radio"; key: string }>;

/**
 * `who` as a Radio by its own key, with its record as the pairing admitted it (a
 * PairedRadio, src/radio.ts); or why a route that needs one (RFC 0004, by reference)
 * refuses it. TEMPORARY(hack day): the test token alone is a signature parameter
 * missing (400), and beside a refused signature, the refusal.
 */
export function byKey(who: Identity): { who: RadioByKey; radio: PairedRadio } | Refusal {
  const unsigned = { status: 400, error: "Sign the request with the Radio's key: key, ts, nonce and sig" };
  switch (who.kind) {
    case "radio":
      return who.key !== null ? { who, radio: who.radio as PairedRadio } : (who.refused ?? unsigned);
    case "nobody":
      return who.refused ?? unsigned;
    default:
      return { status: 401, error: "Unauthorised" };
  }
}

/** A Radio's key signing in for a Person (#321): the key and nonce it signed with, and the Person's email from the sign-in token. */
export interface SigningIn {
  key: string;
  nonce: string;
  who: string;
}

/**
 * POST /radio/sign-in's check (docs/protocol.md "Signing In"): the request is signed with a
 * Radio's key, steps 1 to 3 of "Signing a Request" (the key may be new, so its state and
 * nonce are the sign-in's own to check), and carries a token from the sign-in app naming a
 * Person: 401 `Not signed in` without one, or for a Portal token, or one too old.
 */
export async function signingIn(request: Request, env: Env, body: Uint8Array): Promise<SigningIn | Refusal> {
  const signed = await checkSigned(request, body);
  if ("status" in signed) return signed;
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  const who = jwt === null ? null : await signInPerson(jwt, env);
  if (who === null) return { status: 401, error: "Not signed in" };
  return { key: signed.key, nonce: signed.nonce, who: who.toLowerCase() };
}

/** TEMPORARY(hack day): true for the holder of the shared test token. */
export const hasTestToken = (who: Identity): boolean => who.kind === "radio" && who.key === null;

function stewards(env: Env): Set<string> {
  const list = (env as Env & { STEWARDS?: string }).STEWARDS ?? "";
  return new Set(list.toLowerCase().split(/[\s,]+/).filter(Boolean));
}
