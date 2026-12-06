// talk.html signed in for a Person (#324, RFC 0006): what each sign-in answer means for the
// page, which screen each state shows, and the words, as docs/client-behaviour.md "Signing in"
// has them. The requests themselves are RadioService's (talk-pairing.js). No DOM, so
// node --test checks it.
//
// A browser signs in through the provider (Cloudflare Access, one-time PIN) by going there,
// top level, at the sign-in URL; Access sends it back to talk.html, which then signs in
// same-origin. The sign-in is held in sessionStorage across that trip (holdSignIn), and
// taken once on the way back (takeSignIn), so it never happens by itself after that.

/** How long a held sign-in waits for the trip to the provider: long enough to fetch a PIN. */
export const PENDING_MS = 15 * 60 * 1000;

const HELD = "talk-sign-in";

/** The longest Retry-After a sign-in waits out by itself, in seconds. */
const SHORT_WAIT_S = 5;

/** The refusals a person can act on, in the site's voice. */
export const REFUSALS = {
  "Not in an Account": "Ask an Admin to add you, then sign in again",
  "Already paired": "This Radio is already set up. Ask an Admin to link it to you",
  "Name taken": "Another Radio has that name. Choose another",
  "Bad name": "Choose a name of 1 to 32 characters",
  "Account closed": "This Account isn't open just now. Ask its Owner.",
  "No such Account": "That Account isn't one of yours now. Sign in again",
};

export const refusal = (error) => REFUSALS[error] ?? `Can't sign in: ${error}`;

/**
 * An Account's name as the page says it, or null for one with none yet: the service then
 * gives its id as its name (the first Account), which means nothing to a person (#503).
 */
export const accountName = ({ id, name }) => (name && name !== id ? name : null);

/** An Account on the "Which Account?" buttons: its name, or "Account" and the start of its id. */
export const accountButton = (a) => accountName(a) ?? `Account ${a.id.slice(0, 8)}`;

/** Shown while signed in, in the Radio's settings: who, and in which Account if it has a name. */
export const signedInLine = ({ person, account }) => {
  const name = accountName(account);
  return name ? `Signed in as ${person}, in ${name}` : `Signed in as ${person}`;
};

/** Shown while signed in with no Channels, in place of a Pairing code. */
export const emptyLine = ({ person }) => `Signed in as ${person}. Ask an Admin to give you Channels`;

/**
 * One go at signing in: what the page does next.
 *   { go: "provider" }                         go to the provider's sign-in, then come back
 *   { show: "signed-in", radio, person, account }
 *   { show: "choose", accounts }               the Person's Accounts, to choose one
 *   { show: "problem", words, error? }         say so, and offer Sign in again
 * `back`: just back from the provider, so not signed in there is a problem, never a loop.
 * A short 429 (the service takes one sign-in per key every 2 s, so a quick tap on an
 * Account after choose meets it) is waited out and tried once more.
 */
export async function signInStep(service, { account, name, back = false, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const tryIt = (o) => service.signIn(o).catch((e) => ({ state: "error", why: e.message || String(e) }));
  let got = await tryIt({ account, name });
  if (got.state === "busy" && got.retryAfter <= SHORT_WAIT_S) {
    await wait(got.retryAfter * 1000);
    got = await tryIt({ account, name });
  }
  // An Account they aren't in any more: sign in again without it, as the protocol says.
  if (got.state === "refused" && got.error === "No such Account" && account) got = await tryIt({ name });
  switch (got.state) {
    case "signed-in":
      return { show: "signed-in", radio: got.radio, person: got.person, account: got.account };
    case "choose":
      return { show: "choose", accounts: got.accounts };
    case "provider":
      return back ? { show: "problem", words: "The sign-in didn't go through. Try again." } : { go: "provider" };
    case "refused":
      return { show: "problem", words: refusal(got.error), error: got.error };
    case "busy":
      return { show: "problem", words: `Too many tries just now. Try again in ${got.retryAfter} seconds.` };
    default:
      return { show: "problem", words: `Can't sign in: ${got.why}` };
  }
}

/**
 * Which screen a Channel list answer shows, for a Radio signed in as `signedIn`
 * ({ person, account }) or null for one that isn't:
 *   { screen: "setup", line }    its Channels, with who is signed in (null if no one)
 *   { screen: "empty", line }    signed in with none: ask an Admin, and no Pairing code
 *   { screen: "pairing", forget? }  the pairing screen with the sign-in beneath; forget:
 *                                the Radio isn't signed in any more (removed, or unknown)
 *   null                         no answer to act on (busy, or a problem)
 */
export function screenFor(got, signedIn) {
  if (got.state === "list") return { screen: "setup", line: signedIn ? signedInLine(signedIn) : null };
  if (got.state === "removed") return { screen: "pairing", forget: true };
  if (got.state !== "pairing") return null;
  if (!signedIn) return { screen: "pairing" };
  return got.empty ? { screen: "empty", line: emptyLine(signedIn) } : { screen: "pairing", forget: true };
}

/** Holds a sign-in across the trip to the provider: the page's query, and the name asked for. */
export function holdSignIn(storage, { search, name }, now = Date.now()) {
  try {
    storage.setItem(HELD, JSON.stringify({ search, name, at: now }));
  } catch {}
}

/** The held sign-in, once, if it was held lately: { search, name }, or null. */
export function takeSignIn(storage, now = Date.now()) {
  try {
    const raw = storage.getItem(HELD);
    storage.removeItem(HELD);
    const held = JSON.parse(raw);
    if (!held || typeof held.at !== "number" || now - held.at > PENDING_MS) return null;
    return { search: String(held.search ?? ""), name: String(held.name ?? "") };
  } catch {
    return null;
  }
}
