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
//      the Account's pairing checks. A Radio, by its key.
//   3. a `token` query parameter. TEMPORARY(hack day): the shared test token
//      (src/token.ts). A Radio with no key of its own.
//
// None that checks out is nobody, with the pairing's refusal if a signature was
// refused. The routes answer as they did before the seam, when each read only its own
// credential: a route that needs a Radio's own key asks for `key !== null`, so the
// test token beside a refused signature doesn't pass for one.
//
// STEWARDS is a plain var: emails, or `service:<client id>` for an Access service
// token, separated by commas or spaces, matched without regard to case. Empty by
// default; set by hand.

import { accessPerson } from "./access.ts";
import { tokenOk } from "./token.ts";

/** What the Account's pairing knows of a Radio. #207's PairedRadio (src/paired.ts) is one. */
export interface KnownRadio {
  /** Its public key, base64url, as it signs with. */
  key: string;
}

/**
 * The Account's check of a request signed with a Radio's key (RFC 0003), in its order:
 * the parameters, the signature over the request and `body` (null for none), the
 * clock, the key's state, the nonce. #207's `Pairing` (src/paired.ts) is one.
 */
export interface RadioCheck {
  verify(request: Request, url: URL, body: Uint8Array | null): Promise<{ radio: KnownRadio } | { status: number; error: string }>;
}

export type Identity =
  /** Someone Access let through: their email, or `service:<client id>` for a service token. */
  | { kind: "person"; who: string }
  /** A Person on the service's Steward list. */
  | { kind: "steward"; who: string }
  /** A Radio, by its key. TEMPORARY(hack day): `key: null` is the shared test token. */
  | { kind: "radio"; key: string; radio: KnownRadio }
  | { kind: "radio"; key: null }
  /** No one the service knows. `refused` is RFC 0003's answer when a Radio's signature was refused. */
  | { kind: "nobody"; refused?: { status: number; error: string } };

export interface IdentifyOpts {
  /** The request's body, for a signed request: its signature covers it. */
  body?: Uint8Array | null;
  /** The Account's pairing, which checks Radio keys. */
  pairing?: RadioCheck;
}

/**
 * TEMPORARY(#206, #207): main has no pairing yet, so no Radio key is known and every
 * signed request is nobody, 403 `not paired`. When #207 lands, `identify` gets its
 * `pairing(env)` here in place of this.
 */
const NO_PAIRING: RadioCheck = {
  async verify() {
    return { status: 403, error: "not paired" };
  },
};

/** Who is asking: a Person, a Steward, a Radio, or nobody. */
export async function identify(request: Request, env: Env, opts: IdentifyOpts = {}): Promise<Identity> {
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  const who = jwt === null ? null : await accessPerson(jwt, env);
  if (who !== null) return { kind: stewards(env).has(who.toLowerCase()) ? "steward" : "person", who };

  const url = new URL(request.url);
  let refused: { status: number; error: string } | undefined;
  if (url.searchParams.has("sig")) {
    const got = await (opts.pairing ?? NO_PAIRING).verify(request, url, opts.body ?? null);
    if ("radio" in got) return { kind: "radio", key: got.radio.key, radio: got.radio };
    console.log(`radio signature refused: ${got.status} ${got.error}`);
    refused = { status: got.status, error: got.error };
  }

  const token = url.searchParams.get("token");
  if (token !== null && (await tokenOk(token, env))) return { kind: "radio", key: null };
  return refused ? { kind: "nobody", refused } : { kind: "nobody" };
}

/** TEMPORARY(hack day): true for the holder of the shared test token. */
export const hasTestToken = (who: Identity): boolean => who.kind === "radio" && who.key === null;

function stewards(env: Env): Set<string> {
  const list = (env as Env & { STEWARDS?: string }).STEWARDS ?? "";
  return new Set(list.toLowerCase().split(/[\s,]+/).filter(Boolean));
}
