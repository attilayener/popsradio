// A closed Account's answers (#447, RFC 0008, docs/protocol.md "Closed Accounts"). An Account
// is closed while a Steward has it suspended (#343) or an Owner is deleting it (#345): the
// register's closed(). The wire has one word for it, whatever the reason, and no date.
//
//   - every connection on its Channels is closed with 1000 `closed` (channel.ts suspend())
//   - every request for it is answered 423 `Account closed` with Retry-After: 60, JSON on
//     /radio/ and the Transcript endpoints, plain text on the WebSocket joins. The check
//     sits after the signature, clock and key, and before the Channel is resolved
//   - no push goes out (account.ts toWake())
//
// /radio/pair and /radio/sign-out answer as before.

/** The 423's error, the same on every endpoint. */
export const ACCOUNT_CLOSED = "Account closed";

/** The close reason a closed Account's connections hear. */
export const CLOSE_REASON = "closed";

/** 423 Locked (RFC 4918, 11.3). */
export const CLOSED_STATUS = 423;

/** The soonest a Radio should ask again, in seconds: a pace, not a promise of when it reopens. */
export const RETRY_AFTER = { "Retry-After": "60" };

/** The answer to a join while the Account is closed, before the upgrade: a plain-text line. */
export function closedJoin(): Response {
  return new Response(`${ACCOUNT_CLOSED}\n`, { status: CLOSED_STATUS, headers: RETRY_AFTER });
}
