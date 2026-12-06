/* A Radio's signed request (RFC 0003, "Signing a request"), and the clock it signs with.
 * Pure C: no allocation, no crypto library. The Ed25519 signature itself comes from the caller
 * (libsodium on the puck), so this builds anywhere and the test can bring its own. */
#ifndef PR_SIGN_H
#define PR_SIGN_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define PR_KEY_BYTES 32
#define PR_SIG_BYTES 64
#define PR_NONCE_BYTES 16
#define PR_KEY_CHARS 43   /* base64url without padding */
#define PR_SIG_CHARS 86
#define PR_NONCE_CHARS 22
#define PR_HASH_CHARS 43  /* a SHA-256 */
#define PR_SIGNED_TEXT_MAX 1024 /* the longest signed text pr_sign_url builds */

/* Ed25519: signs len bytes of msg with the Radio's private key, into sig. */
typedef void (*pr_sign_fn)(void *ctx, const uint8_t *msg, size_t len, uint8_t sig[PR_SIG_BYTES]);

typedef struct {
    uint8_t key[PR_KEY_BYTES]; /* the public half */
    pr_sign_fn sign;
    void *ctx;
} pr_signer;

/* base64url without padding (RFC 4648 section 5). Writes a terminated string; returns its length,
 * or 0 if it doesn't fit in cap. */
size_t pr_base64url(char *out, size_t cap, const uint8_t *in, size_t len);

void pr_sha256(const uint8_t *data, size_t len, uint8_t out[32]);

/* SHA-256 a piece at a time, for a body too big to hold in one go. */
typedef struct {
    uint32_t h[8];
    uint64_t bytes;
    uint8_t block[64];
} pr_sha256_ctx;
void pr_sha256_init(pr_sha256_ctx *c);
void pr_sha256_add(pr_sha256_ctx *c, const uint8_t *data, size_t len);
void pr_sha256_end(pr_sha256_ctx *c, uint8_t out[32]);

/* The five lines a Radio signs, joined by line feeds, with none at the end. Returns the length,
 * or 0 if it doesn't fit. */
size_t pr_signed_text(char *out, size_t cap, const char *method, const char *path, size_t path_len, const char *query,
                      size_t query_len, const char body_hash[PR_HASH_CHARS + 1]);

/* Signs url in place. url is the whole request URL as it will be sent, with or without a query
 * already (`wss://host/ref/<ref>/ws?token=...`); this appends key, ts and nonce, then sig last.
 * body_hash is the SHA-256 of the body (NULL for no body, as for GET and the WebSocket join).
 * ts_ms is the service's time, nonce 16 fresh random bytes. Returns the new length, or -1 if the
 * URL has no path or doesn't fit in cap. */
int pr_sign_url(const pr_signer *k, const char *method, char *url, size_t cap, int64_t ts_ms,
                const uint8_t nonce[PR_NONCE_BYTES], const uint8_t body_hash[32]);

/* The service's clock, from the HTTP Date header of its answers (RFC 0003, "Clocks"): the puck has
 * no clock of its own, so it keeps the difference between its uptime and the last Date it saw. */
typedef struct {
    int64_t offset_ms; /* service time minus local time */
    bool set;
} pr_clock;

/* Parses an IMF-fixdate (RFC 9110 section 5.6.7), `Sun, 06 Nov 1994 08:49:37 GMT`, into
 * milliseconds since 1970. Returns 0, or -1 if it isn't one. */
int pr_http_date(const char *text, int64_t *ms);

/* Takes the difference from a Date header seen at local_ms. Returns 0, or -1 if it isn't a date. */
int pr_clock_set(pr_clock *c, const char *date, int64_t local_ms);

/* The service's time now, as best this Radio knows it. */
int64_t pr_clock_now(const pr_clock *c, int64_t local_ms);

#endif
