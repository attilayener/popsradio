/* The puck as a paired Radio (RFC 0003, RFC 0004): its own key, the pairing screen, its Channel
 * list, and which Channel the session joins by reference. core/pairing.c decides; this does the
 * HTTP, keeps the key, and tells the session and the screen. */
#ifndef RADIO_H
#define RADIO_H

#include <stddef.h>
#include <stdint.h>

#include "pairing.h"

/* Loads or makes the key and starts the Radio's task. Call once, after Wi-Fi is up and after
 * session_start. */
void radio_start(void);

/* Something the session heard that the Radio acts on: PR_LEV_CHANNELS, PR_LEV_JOIN_GONE,
 * PR_LEV_REF_GONE, PR_LEV_CLOSED_GONE, PR_LEV_NOT_PAIRED, PR_LEV_REMOVED or PR_LEV_JOINED. Safe
 * from any task; never blocks. */
void radio_nudge(pr_link_event ev);

/* The service's clock, from the Date header of any answer to a signed request (RFC 0003,
 * "Clocks"). Ignores NULL, empty or unreadable. Safe from any task. */
void radio_saw_date(const char *date);

/* Signs url in place with this Radio's key and the service's clock (RFC 0003): appends key, ts,
 * nonce and sig. body_hash is the SHA-256 of the body, or NULL for none. Returns the new length,
 * or -1 if it doesn't fit. Safe from any task. */
int radio_sign_url(const char *method, char *url, size_t cap, const uint8_t body_hash[32]);

#endif
