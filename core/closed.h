/* Whether the Radio's Account is closed, and when it may check again (docs/protocol.md "Closed
 * Accounts", docs/client-behaviour.md "Account closed", RFC 0008). The R1's AccountClosed.kt in C:
 * every check on the service goes through pr_closed_wait_left, so nothing asks sooner than
 * Retry-After. Pure: the caller gives the time, in milliseconds that may wrap. */
#ifndef PR_CLOSED_H
#define PR_CLOSED_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* The one steady line under CLOSED: the Portal's words to a Person with no role. */
#define PR_CLOSED_LINE "This Account isn't open just now. Ask its Owner."

/* After a close, which carries no Retry-After, and the least a Retry-After can make it. */
#define PR_CLOSED_WAIT_MS 60000u
/* A press checks again at most this often. */
#define PR_CLOSED_PRESS_EVERY_MS 60000u
/* The most a Retry-After can make it: a day, well inside the clock's wrap. */
#define PR_CLOSED_MAX_WAIT_MS (24u * 60 * 60 * 1000)

typedef struct {
    bool closed;
    uint32_t not_before; /* while closed: no check before this */
    bool pressed;        /* a press has checked since the Account closed */
    uint32_t last_press;
} pr_closed;

void pr_closed_init(pr_closed *g);

/* Closed with `closed`, or a 423: no check for retry_ms from now. Gives how long that is. A later
 * answer never shortens it. */
uint32_t pr_closed_closed(pr_closed *g, uint32_t now, uint32_t retry_ms);

/* An answer that isn't 423: carry on as it says. */
void pr_closed_opened(pr_closed *g);

/* How long until it may ask the service again: 0 for now, and always 0 while open. */
uint32_t pr_closed_wait_left(const pr_closed *g, uint32_t now);

/* A press of the talk button while closed: true if it should check now, so someone just told it's
 * open again can try at once. At most once a minute, and never before Retry-After. */
bool pr_closed_press_checks(pr_closed *g, uint32_t now);

/* A Retry-After header's value, or NULL for none, as the wait in milliseconds: its whole seconds,
 * never under a minute. A date, or anything else it can't read, is a minute. */
uint32_t pr_closed_retry_ms(const char *retry_after);

/* Whether a WebSocket close's reason (len bytes, no terminator needed) says the Account is closed. */
bool pr_closed_reason(const char *reason, size_t len);

#endif
