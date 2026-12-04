// What a paired Radio's Channel list and joining by reference (#207, RFC 0004) need
// from pairing (#206, RFC 0003): the Radio a signed request comes from, and every
// paired Radio in the Account. That is all of it; the rest is #206's.
//
// TEMPORARY(#206): until pairing lands, `pairing(env)` is a stand-in. It keeps no
// Radios, so every signed request is refused 403 `not paired`, which is true: no
// Radio can pair yet. For local checks only, under ADMIN_PLACEHOLDER and the test
// token as /admin/channels is, `PUT /admin/radios/<key>` {"name","channels"} makes a
// key a paired Radio in this Worker's memory, and `DELETE` forgets it. The stand-in
// checks the signature parameters' shape (RFC 0003 check 1) but not the signature:
// that, the clock, the nonce and removed keys are #206's. When #206 lands, `pairing()`
// returns its implementation of `Pairing`, and the stand-in and /admin/radios go.

import { tokenOk } from "./token.ts";

/** A paired Radio's record, as much of it as the Channel list needs (RFC 0003, "The Admin's claim"). */
export interface PairedRadio {
  /** The Radio's own opaque reference. */
  ref: string;
  /** Its public key, base64url, as it signs with. */
  key: string;
  /** Its name, as the Admin chose it: the Member name it joins with. */
  name: string;
  /** The references of its Channels. Its list is the Account's order with only these (RFC 0004, "The order"). */
  channels: string[];
}

/** A signed request's Radio, or the refusal RFC 0003 gives: 400, 401, 403 `not paired`, 410 `removed`. */
export type Verified = { radio: PairedRadio } | { status: 400 | 401 | 403 | 410; error: string };

export interface Pairing {
  /**
   * RFC 0003's checks on a signed request, in its order: the parameters, the signature
   * over method, raw path, raw query up to `&sig=` and the hash of `body` (null for
   * none), the clock, the key's state, then the nonce.
   */
  verify(request: Request, url: URL, body: Uint8Array | null): Promise<Verified>;
  /** Every paired Radio in the Account. */
  radios(): Promise<PairedRadio[]>;
  /** False if this key was allowed within the last `ms` (RFC 0004's 429: one list a second). */
  allow(key: string, ms: number): Promise<boolean>;
}

/** The Account's pairing. TEMPORARY(#206): the stand-in below. */
export function pairing(_env: Env): Pairing {
  return standIn;
}

// --- TEMPORARY(#206): the stand-in, and its local-only admin route ---

const standInRadios = new Map<string, PairedRadio>();
const lastAllowed = new Map<string, number>();
const SIGNED = ["key", "ts", "nonce", "sig"];

const standIn: Pairing = {
  async verify(request) {
    const query = new URL(request.url).search.slice(1);
    const params = new URLSearchParams(query);
    const sigAt = query.lastIndexOf("&sig=");
    const wellFormed = SIGNED.every((p) => params.getAll(p).length === 1) && sigAt >= 0 && !query.slice(sigAt + 5).includes("&");
    if (!wellFormed) return { status: 400, error: "bad signature parameters" };
    const radio = standInRadios.get(params.get("key")!);
    return radio ? { radio } : { status: 403, error: "not paired" };
  },
  async radios() {
    return [...standInRadios.values()];
  },
  async allow(key, ms) {
    const now = Date.now();
    if (now - (lastAllowed.get(key) ?? -Infinity) < ms) return false;
    lastAllowed.set(key, now);
    return true;
  },
};

/**
 * /admin/radios/<key>, local only: PUT {"name","channels":[ref, …]} makes the key a
 * paired Radio (200, the record), DELETE forgets it (204). `change` wraps it so the
 * Radio hears `channels` (see channel-list.ts).
 */
export async function standInAdmin(
  request: Request,
  env: Env,
  url: URL,
  change: (env: Env, fn: () => Promise<Response>) => Promise<Response>,
): Promise<Response> {
  const on = (env as Env & { ADMIN_PLACEHOLDER?: string }).ADMIN_PLACEHOLDER === "on";
  if (!on || !(await tokenOk(url.searchParams.get("token"), env))) return new Response("Not found\n", { status: 404 });
  const key = /^\/admin\/radios\/([A-Za-z0-9_-]{43})$/.exec(url.pathname)?.[1];
  if (!key) return Response.json({ error: "No such admin route" }, { status: 404 });
  if (request.method === "DELETE") return change(env, async () => (standInRadios.delete(key), new Response(null, { status: 204 })));
  if (request.method !== "PUT") return Response.json({ error: "PUT or DELETE" }, { status: 405 });
  const b = (await request.json().catch(() => null)) as { name?: unknown; channels?: unknown } | null;
  if (typeof b?.name !== "string" || !Array.isArray(b.channels) || !b.channels.every((c) => typeof c === "string")) {
    return Response.json({ error: 'Give {"name", "channels": [ref, …]}' }, { status: 400 });
  }
  const radio: PairedRadio = { ref: standInRadios.get(key)?.ref ?? `stand-in-${key.slice(0, 8)}`, key, name: b.name, channels: b.channels as string[] };
  return change(env, async () => (standInRadios.set(key, radio), Response.json(radio)));
}
