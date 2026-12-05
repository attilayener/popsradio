// A closed Account on the browser Radio (RFC 0008; docs/protocol.md "Closed Accounts";
// docs/client-behaviour.md "Account closed"; #449). The R1's AccountClosed.kt, for the page.
//
// The service closes every connection with 1000 `closed`, and answers a signed request
// (the Channel list, /transcribe, /transcripts, the sign-in) 423 `Account closed` with
// Retry-After. A browser can't see a refused join's 423, only that it failed.
//
// Every check (a list fetch, or a join by name) goes through one gate, so nothing asks
// sooner than Retry-After, or 60 s after a close, which carries none. No DOM.

import { pausedLine } from "./talk-log.js";

/** The one steady line where the newest Transcript sits: the Portal's words to a Person with no role. */
export const CLOSED_LINE = "This Account isn't open just now. Ask its Owner.";

/** How long after a close with `closed` before the first check, and the least any 423 waits. */
export const CLOSED_WAIT_MS = 60_000;

/** A press of the talk button checks again at most this often. */
export const PRESS_EVERY_MS = 60_000;

/** The wait a 423's Retry-After (seconds, or none) asks for, never less than a minute, as the R1 does. */
export const closedWait = (retryAfterS) => Math.max(CLOSED_WAIT_MS, (Number(retryAfterS) || 0) * 1000);

/** A 423 `Account closed` from /transcribe or /transcripts, with its Retry-After in seconds (0 for none). */
export class AccountIsClosed extends Error {
  constructor(retryAfter = 0) {
    super("Account closed");
    this.retryAfter = retryAfter;
  }
}

/** Whether the Account is closed, and when it may check again. */
export class AccountClosed {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.isClosed = false;
    this.notBefore = 0;
    this.lastPress = -Infinity;
  }

  /** Closed with `closed`, or a 423: no check for `retryMs`. Returns how long that is. A later answer never shortens it. */
  closed(retryMs = CLOSED_WAIT_MS) {
    const now = this.now();
    this.isClosed = true;
    this.notBefore = Math.max(this.notBefore, now + retryMs);
    return this.notBefore - now;
  }

  /** An answer that isn't 423: carry on as it says. */
  opened() {
    this.isClosed = false;
    this.notBefore = 0;
  }

  /** How long until it may ask the service again: 0 for now. */
  waitLeft() {
    return this.isClosed ? Math.max(0, this.notBefore - this.now()) : 0;
  }

  /**
   * A press of the talk button while closed: true if it should check now, so someone just
   * told it's open again can try at once. At most once a minute, never before Retry-After.
   */
  pressChecks() {
    const now = this.now();
    if (!this.isClosed || this.waitLeft() > 0 || now - this.lastPress < PRESS_EVERY_MS) return false;
    this.lastPress = now;
    return true;
  }
}

/** The steady line where the newest Transcript sits: the Account closed, else Transcripts paused, else none. */
export function steadyLine({ closed, paused }, now) {
  if (closed) return CLOSED_LINE;
  return paused != null ? pausedLine(paused, now) : null;
}
