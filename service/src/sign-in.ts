// A Radio signed in for a Person (#320, #321, spec #313, docs/protocol.md "Signing In",
// "Signing Out", "Following a Person"): a Person proves their sign-in together with the
// Radio's own key, and the Radio is theirs, with no Pairing code and no Admin.
//
//   POST /radio/sign-in?key=…&ts=…&nonce=…&sig=…    on the site's host, behind the sign-in
//   with Access's token for the Person            Access app (#319); signed as RFC 0003
//   {"alg":"Ed25519","model"?,"name"?,"account"?}     says, the key may be new
//
//   200 {"state":"signed-in","radio","person","account":{"id","name"}}, or
//       {"state":"choose","accounts":[{"id","name"},…]} for a Person in several Accounts
//   400, 400 Bad name, 401 (signature, or Not signed in), 403 Not in an Account,
//   403 Bad origin, 404 No such Account, 409 Already paired, 409 Name taken, 410 Removed,
//   415, 423 Account closed with Retry-After: 60 for a closed Account, named or the Person's
//   only one, binding nothing (#447; `choose` still lists it), 429 Too many with
//   Retry-After. No CORS: OPTIONS is 405.
//
//   POST /radio/sign-out?key=…&ts=…&nonce=…&sig=…   {} on the service host, with /radio/pair's CORS
//   200 {"state":"signed-out"}; 400, 401, 403 Not paired, 410 Removed from the signature;
//   409 Not signed in for a Radio that follows no one
//
// A signed-in Radio is a paired Radio with its own key, as RFC 0003 has it, whose Channels
// are its Person's, live, as a Radio an Admin linked to them is (#340):
//
//   - the directory records its key, its Person and its Account, so the identity seam
//     resolves its signed requests to both (src/identity.ts)
//   - its list, ETag and RFC 0004's {"t":"channels"} follow the Person's Channels
//   - removing the Person (#339), or signing it out (in the Portal, DELETE
//     /portal/api/me/radios/<ref>, or from the Radio, POST /radio/sign-out), removes it as
//     #280 does: 410 `Removed`, closed on its Channels
//
// Each writes one entry in the Account's record of changes, by the Person: `signed in
// Radio` and `signed out Radio`. A refused one writes nothing.

import { directory, registerOf } from "./which-account.ts";
import { closeIn } from "./admin.ts";
import { byKey, identify, signingIn } from "./identity.ts";
import { cors, ipHash, modelOf } from "./radio.ts";
import { validName } from "./params.ts";
import type { RadioEntry } from "./radios.ts";
import { ACCOUNT_CLOSED, CLOSED_STATUS, RETRY_AFTER } from "./closed.ts";

/** What signing a key in asks for: the Radio's key, the Person who signed in and the Account, and a Member name for it. */
export interface SignIn {
  key: string;
  who: string;
  account: string;
  /** A Member name, free among the Account's Radios: 1 to 32 characters, no control characters. Null: the service chooses one from the model. */
  name: string | null;
  /** The Radio's model, if it said (RFC 0003's `model`); a key that registered keeps the one it gave then. */
  model: string | null;
  /** From POST /radio/sign-in: the request's nonce and address (hashed), for the replay check and the limit on new keys. */
  signed?: { nonce: string; ip: string };
}

/**
 * Why signing in was refused, writing nothing:
 *   "no person"     `who` isn't in the Account (or there is no such Account)
 *   "in an Account" the key is in one already: paired, signed in for someone else, or
 *                   removed (a removed key is refused for good: the Radio makes a new one)
 *   "bad name"      the name isn't a Member name
 *   "taken"         another Radio in the Account has the name
 *   "replayed"      the request's nonce was seen with this key before
 *   retryAfter      over the limit of new keys from the address, in seconds
 */
export type SignInRefusal = "no person" | "in an Account" | "bad name" | "taken" | "replayed" | { retryAfter: number };

/**
 * Signs `key` in for `who` in `account`, named `name`: the Radio, as the Portal lists it,
 * with `person` set. Signing in the same key for the same Person in the same Account again
 * is that Radio, as it is, and writes nothing. The directory takes the key first; if the
 * Account then refuses it, the directory gives it back.
 */
export async function signIn(env: Env, s: SignIn): Promise<RadioEntry | SignInRefusal> {
  const dir = directory(env);
  const reg = registerOf(env, s.account);
  const w = await dir.signIn(s.key, s.who, s.account, s.model, s.signed);
  if (w === "signed in") {
    // The register is the truth, which the directory only indexes.
    const had = await reg.radioOfKey(s.key);
    return had !== null && had.person === s.who.toLowerCase() ? had.radio : "in an Account";
  }
  if (typeof w === "string" || "retryAfter" in w) return w;
  const done = await reg.signIn(w, s.who, s.name);
  if (typeof done !== "string") return done;
  await dir.unclaim(w);
  return done;
}

/**
 * A signed-in Radio signs itself out, by its key: removed and closed on its Channels, with
 * one `signed out Radio` entry by its Person. "unknown", writing nothing, for a key in no
 * Account, or whose Radio isn't signed in or linked to anyone.
 */
export async function signOut(env: Env, key: string): Promise<true | "unknown"> {
  const dir = directory(env);
  const found = await dir.radioOfKey(key);
  if (found === null) return "unknown";
  const reg = registerOf(env, found.account);
  const done = await reg.signOutKey(key);
  if (done === "unknown") return done;
  await dir.indexRadios(found.account, [key], null);
  await closeIn(env, reg, [done.ref]);
  return true;
}

/** The web Radio's own origin: the only one /radio/sign-in takes a request from, besides none (a phone app). */
const SITE = "https://popsradio.chrisbarlow.nz";

/** The origins /radio/sign-in takes: the site's; and, local only (ADMIN_PLACEHOLDER on, never deployed), a page on this machine. */
function goodOrigin(origin: string | null, env: Env): boolean {
  if (origin === null || origin === SITE) return true;
  const local = (env as Env & { ADMIN_PLACEHOLDER?: string }).ADMIN_PLACEHOLDER === "on";
  return local && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

/** A /radio/sign-in answer: JSON, with Date, and no CORS. */
const answer = (body: object, status = 200, more: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", Date: new Date().toUTCString(), ...more } });

const tooMany = (retryAfter: number) => answer({ error: "Too many" }, 429, { "Retry-After": String(retryAfter) });

/** An Account as a sign-in answer names it: its id, and its name, or its id for one with none (the first Account). */
async function named(env: Env, account: string): Promise<{ id: string; name: string }> {
  return { id: account, name: (await registerOf(env, account).accountName()) ?? account };
}

/** POST /radio/sign-in: a Radio's key signs in for the Person whose sign-in token it carries. */
export async function radioSignIn(request: Request, env: Env): Promise<Response> {
  // A browser's top-level visit, through Access's sign-in page (#319), goes back to talk.html,
  // which then signs in same-origin. Always there: never a place the request names.
  if (request.method === "GET" || request.method === "HEAD") return new Response(null, { status: 303, headers: { Location: "/talk.html", Date: new Date().toUTCString() } });
  if (request.method !== "POST") return answer({ error: "Only POST" }, 405, { Allow: "GET, HEAD, POST" });
  if (!goodOrigin(request.headers.get("Origin"), env)) return answer({ error: "Bad origin" }, 403);
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("Content-Type") ?? "")) return answer({ error: "The body is application/json" }, 415);

  const body = new Uint8Array(await request.arrayBuffer());
  const s = await signingIn(request, env, body);
  if ("error" in s) return answer({ error: s.error }, s.status);
  const dir = directory(env);
  const wait = await dir.paceSignIn(s.key);
  if (wait !== null) return tooMany(wait);

  let b: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    b = parsed as Record<string, unknown>;
  } catch {
    return answer({ error: "The body is a JSON object" }, 400);
  }
  if (b.alg !== "Ed25519") return answer({ error: "alg is Ed25519" }, 400);
  const model = modelOf(b.model);
  if (model === undefined) return answer({ error: "model is 1 to 32 characters" }, 400);
  if (b.name !== undefined && (typeof b.name !== "string" || !validName(b.name))) return answer({ error: "Bad name" }, 400);
  if (b.account !== undefined && typeof b.account !== "string") return answer({ error: "account is an Account's id" }, 400);
  const name = (b.name as string | undefined) ?? null;

  // Which Account: the one asked for, which must be one of theirs; their only one; or they choose.
  const theirs = (await dir.accountsOf(s.who)).map((m) => m.account);
  if (theirs.length === 0) return answer({ error: "Not in an Account" }, 403);
  let account: string;
  if (b.account !== undefined) {
    if (!theirs.includes(b.account as string)) return answer({ error: "No such Account" }, 404);
    account = b.account as string;
  } else if (theirs.length === 1) {
    account = theirs[0];
  } else {
    return answer({ state: "choose", accounts: await Promise.all(theirs.map((a) => named(env, a))) });
  }

  // A key in an Account already: its state and nonce are that Account's, as on every signed
  // request (410 Removed, 401 Replayed). The same Person's in the same Account is signed in
  // already, and changes nothing; any other is refused.
  // A closed Account (#447, RFC 0008) is refused after the key's own state, binding nothing.
  const closed = () => registerOf(env, account).closed();
  const refused = () => answer({ error: ACCOUNT_CLOSED }, CLOSED_STATUS, RETRY_AFTER);
  const known = await dir.radioOfKey(s.key);
  if (known !== null) {
    const admitted = await registerOf(env, known.account).admit(s.key, s.nonce);
    if (!("radio" in admitted)) return answer({ error: admitted.error }, admitted.status);
    if (await closed()) return refused();
    if (known.account !== account || admitted.person !== s.who) return answer({ error: "Already paired" }, 409);
    return answer({ state: "signed-in", radio: admitted.radio.name, person: s.who, account: await named(env, account) });
  }
  if (await closed()) return refused();

  const done = await signIn(env, { key: s.key, who: s.who, account, name, model, signed: { nonce: s.nonce, ip: await ipHash(request) } });
  if (typeof done === "object" && "retryAfter" in done) return tooMany(done.retryAfter);
  switch (done) {
    case "no person":
      return answer({ error: "Not in an Account" }, 403); // removed from it since
    case "in an Account":
      return answer({ error: "Already paired" }, 409);
    case "bad name":
      return answer({ error: "Bad name" }, 400);
    case "taken":
      return answer({ error: "Name taken" }, 409);
    case "replayed":
      return answer({ error: "Replayed" }, 401);
  }
  return answer({ state: "signed-in", radio: done.name, person: s.who, account: await named(env, account) });
}

/** POST /radio/sign-out: a Radio that follows a Person signs itself out, by its own key. */
export async function radioSignOut(request: Request, env: Env): Promise<Response> {
  const json = (body: object, status = 200, more: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", Date: new Date().toUTCString(), ...cors(request), ...more } });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (request.method !== "POST") return json({ error: "Only POST" }, 405, { Allow: "POST, OPTIONS" });
  const body = new Uint8Array(await request.arrayBuffer());
  const signed = byKey(await identify(request, env, { body }));
  if ("error" in signed) return json({ error: signed.error }, signed.status);
  if ((await signOut(env, signed.who.key)) === "unknown") return json({ error: "Not signed in" }, 409);
  return json({ state: "signed-out" });
}
