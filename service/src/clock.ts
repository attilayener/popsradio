// The time, for what lasts a while (#338: an Invite's 7 days). Tests give the Worker a
// stand-in clock as CLOCK (test/accounts-world.mjs), so an Invite can expire without
// waiting a week while Access tokens keep the real time.

/** How long an Invite lasts (spec #327, "Invites"): 7 days. */
export const INVITE_DAYS = 7;
export const INVITE_MS = INVITE_DAYS * 24 * 60 * 60 * 1000;

/** The time now, in ms since the epoch: CLOCK's in a test, otherwise the real one. */
export function now(env: Env): number {
  return (env as Env & { CLOCK?: () => number }).CLOCK?.() ?? Date.now();
}
