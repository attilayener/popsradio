// A Radio signed in for a Person (#320, spec #313): the service's side of signing in on a
// Radio, which the sign-in exchange (#321, RFC 0005 / 0006) calls once the Radio has
// proved the Person's sign-in together with its own key. Pop's Radio's own: no route here.
//
// A signed-in Radio is a paired Radio with its own key, as RFC 0003 has it, whose Channels
// are its Person's, live, as a Radio an Admin linked to them is (#340):
//
//   - the directory records its key, its Person and its Account, so the identity seam
//     resolves its signed requests to both (src/identity.ts)
//   - its list, ETag and RFC 0004's {"t":"channels"} follow the Person's Channels
//   - removing the Person (#339), or signing it out (in the Portal, DELETE
//     /portal/api/me/radios/<ref>, or from the Radio, signOut() below), removes it as
//     #280 does: 410 `removed`, closed on its Channels
//
// Each writes one entry in the Account's record of changes, by the Person: `signed in
// Radio` and `signed out Radio`. A refused one writes nothing.

import { directory, registerOf } from "./which-account.ts";
import { closeIn } from "./admin.ts";
import type { RadioEntry } from "./radios.ts";

/** What signing a key in asks for: the Radio's key, the Person who signed in and the Account, and a Member name for it. */
export interface SignIn {
  key: string;
  who: string;
  account: string;
  /** A Member name, free among the Account's Radios: 1 to 32 characters, no control characters. */
  name: string;
  /** The Radio's model, if it said (RFC 0003's `model`); a key that registered keeps the one it gave then. */
  model: string | null;
}

/**
 * Why signing in was refused, writing nothing:
 *   "no person"     `who` isn't in the Account (or there is no such Account)
 *   "in an Account" the key is in one already: paired, signed in for someone else, or
 *                   removed (a removed key is refused for good: the Radio makes a new one)
 *   "bad name"      the name isn't a Member name
 *   "taken"         another Radio in the Account has the name
 */
export type SignInRefusal = "no person" | "in an Account" | "bad name" | "taken";

/**
 * Signs `key` in for `who` in `account`, named `name`: the Radio, as the Portal lists it,
 * with `person` set. Signing in the same key for the same Person in the same Account again
 * is that Radio, as it is, and writes nothing. The directory takes the key first; if the
 * Account then refuses it, the directory gives it back.
 */
export async function signIn(env: Env, s: SignIn): Promise<RadioEntry | SignInRefusal> {
  const dir = directory(env);
  const reg = registerOf(env, s.account);
  const w = await dir.signIn(s.key, s.who, s.account, s.model);
  if (w === "signed in") {
    // The register is the truth, which the directory only indexes.
    const had = await reg.radioOfKey(s.key);
    return had !== null && had.person === s.who.toLowerCase() ? had.radio : "in an Account";
  }
  if (typeof w === "string") return w;
  const done = await reg.signIn(w, s.who, s.name);
  if (typeof done !== "string") return done;
  await dir.unclaim(w);
  return done === "no code" ? "in an Account" : done;
}

/**
 * A signed-in Radio signs itself out, by its key (for #321's exchange): removed and closed
 * on its Channels, with one `signed out Radio` entry by its Person. "unknown", writing
 * nothing, for a key in no Account, or whose Radio isn't signed in or linked to anyone.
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
