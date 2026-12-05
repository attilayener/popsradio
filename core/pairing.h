/* A Radio's place in its Account: pairing (RFC 0003) and its Channel list (RFC 0004).
 * The answers the service gives, read from their JSON, and the state machine that decides what the
 * Radio does next. Pure, like ptt.c: events in, actions out. The Radio does the HTTP, holds the
 * key and draws the screen. */
#ifndef PR_PAIRING_H
#define PR_PAIRING_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define PR_CODE_LEN 6
#define PR_REF_MAX 64          /* ref = 1*64( ALPHA / DIGIT / "-" / "_" ) */
#define PR_CHANNEL_NAME_MAX 64 /* bytes of UTF-8; a Channel name is 32 characters today */
#define PR_RADIO_NAME_MAX 128  /* 32 characters, up to 4 bytes each */
#define PR_QR_MAX 256
#define PR_MAX_CHANNELS 16     /* a longer list keeps its first 16 */
#define PR_ETAG_MAX 64

#define PR_POLL_MS 5000        /* RFC 0003: poll /radio/pair every 5 seconds while pairing */
#define PR_RETRY_MIN_MS 5000   /* after a failed request: 5 s, doubling */
#define PR_RETRY_MAX_MS 60000
#define PR_LIST_EVERY_MS (60 * 60 * 1000) /* RFC 0004: fetch the list at least once an hour */
#define PR_TOO_MANY_MIN_MS 1000   /* a 429 without Retry-After: the service allows one list a second */
#define PR_TOO_MANY_MAX_MS (24u * 60 * 60 * 1000) /* the longest Retry-After the Radio heeds */

/* True if code is six characters from the Pairing code's alphabet (2-9 and A-Z without I, L, O, U). */
bool pr_code_valid(const char *code);

/* The code as a Radio shows it, in two groups of three: "K7P 2XM". out holds 8 bytes. */
void pr_code_show(const char *code, char out[8]);

/* True if ref is a Channel's reference by RFC 0004's syntax. */
bool pr_ref_valid(const char *ref);

/* ---- what the service answers */

typedef enum { PR_PAIR_WAITING, PR_PAIR_PAIRED } pr_pair_state;

typedef struct {
    pr_pair_state state;
    char code[PR_CODE_LEN + 1]; /* waiting */
    int64_t expires;            /* waiting: ms since 1970 */
    char qr[PR_QR_MAX];         /* waiting: what the QR code carries, as given */
    char name[PR_RADIO_NAME_MAX + 1]; /* paired */
} pr_pair_answer;

/* A 200 answer to POST /radio/pair. Returns 0, or -1 if it isn't one. */
int pr_parse_pair(const char *json, size_t len, pr_pair_answer *out);

typedef struct {
    char ref[PR_REF_MAX + 1];
    char name[PR_CHANNEL_NAME_MAX + 1];
} pr_channel;

typedef struct {
    char radio[PR_RADIO_NAME_MAX + 1]; /* this Radio's name: the Member name it joins with */
    pr_channel list[PR_MAX_CHANNELS];  /* in the order the Radio uses them; the first is where it starts */
    size_t count;
    char etag[PR_ETAG_MAX + 1];        /* from the answer's ETag header, for If-None-Match; the Radio fills it */
} pr_channel_list;

/* A 200 answer to GET /radio/channels. An entry with a bad reference or name is left out. Returns
 * 0, or -1 if it isn't one. Leaves etag alone. */
int pr_parse_channels(const char *json, size_t len, pr_channel_list *out);

/* The words of an error answer, {"error":"removed"}, into out. Returns 0, or -1 if it isn't one. */
int pr_parse_error(const char *json, size_t len, char *out, size_t cap);

/* What an answer to a signed request means to the Radio, as the service answers on the final wire
 * (RFC 0003 and 0004, #281). The words of an error may be in either case: the protocol writes
 * `Clock`, the service's JSON says `clock`. */
typedef enum {
    PR_ANS_OK,         /* 200 */
    PR_ANS_SAME,       /* 304: the list with the ETag sent still holds */
    PR_ANS_CLOCK,      /* 401 Clock: take the time from this answer's Date and try once more */
    PR_ANS_NOT_PAIRED, /* 403 */
    PR_ANS_REMOVED,    /* 410 */
    PR_ANS_GONE,       /* 404: no such Channel, or archived */
    PR_ANS_TOO_MANY,   /* 429: wait for Retry-After */
    PR_ANS_CLOSED,     /* 423: the Account is closed; wait for Retry-After (core/closed.h) */
    PR_ANS_FAILED,     /* anything else: no answer, 400 unsigned or malformed, 401 Bad signature or Replayed, 5xx */
} pr_answer_kind;

/* status is -1 for no answer. body is the answer's body, JSON or a plain-text line, or NULL. */
pr_answer_kind pr_answer(int status, const char *body, size_t len);

/* A Retry-After header (RFC 9110 section 10.2.3), seconds or an HTTP date, into how long to wait
 * from now_ms, the service's time. At most PR_TOO_MANY_MAX_MS. Returns 0, or -1 if it isn't one. */
int pr_retry_after(const char *value, int64_t now_ms, unsigned *ms);

/* ---- the state machine */

typedef enum {
    PR_LINK_STARTING, /* nothing asked yet */
    PR_LINK_PAIRING,  /* the pairing screen: polling POST /radio/pair */
    PR_LINK_LISTING,  /* fetching the Channel list, not on a Channel */
    PR_LINK_ON,       /* on a Channel from the list, or joining it */
    PR_LINK_CLOSED,   /* the Account is closed: the list and the Channel kept, the list asked again after a wait */
} pr_link_state;

typedef enum {
    PR_LEV_START,        /* the Radio has a key and the network */
    PR_LEV_PAIR_WAITING, /* POST /radio/pair answered waiting: show its code */
    PR_LEV_PAIR_PAIRED,  /* POST /radio/pair answered paired */
    PR_LEV_LIST,         /* GET /radio/channels answered 200: pass the list */
    PR_LEV_LIST_SAME,    /* GET /radio/channels answered 304 */
    PR_LEV_NOT_PAIRED,   /* any signed request answered 403 not paired */
    PR_LEV_REMOVED,      /* any signed request answered 410 removed */
    PR_LEV_CHANNELS,     /* the `channels` message */
    PR_LEV_JOIN_GONE,    /* the join by reference was refused 404 */
    PR_LEV_JOIN_REFUSED, /* the join by reference was refused 401: the token, the signature or the clock */
    PR_LEV_REF_GONE,     /* POST /transcribe by reference was refused 404 */
    PR_LEV_CLOSED_GONE,  /* the service closed the connection with the reason archived or deleted */
    PR_LEV_HOURLY,       /* an hour since the last fetch of the list */
    PR_LEV_JOINED,       /* `joined` arrived on the Channel joined by reference */
    PR_LEV_CHECK_CLOSED, /* a press while the Account is closed, that core/closed.h lets check now */
    PR_LEV_FAILED,       /* the request went wrong some other way: no answer, 429, 5xx, a 401 after its retry */
} pr_link_event;

/* Carry out the actions in ascending bit order. */
enum {
    PR_LACT_NEW_KEY      = 1 << 0, /* forget the key and make a new one */
    PR_LACT_LEAVE        = 1 << 1, /* leave the Channel */
    PR_LACT_SHOW_PAIRING = 1 << 2, /* show the pairing screen with the latest code, or none yet */
    PR_LACT_JOIN         = 1 << 3, /* join list.list[on] by reference, leaving any other */
    PR_LACT_RELABEL      = 1 << 4, /* still on list.list[on]: its name or the Radio's changed */
    PR_LACT_PAIR         = 1 << 5, /* POST /radio/pair, after wait_ms */
    PR_LACT_FETCH_LIST   = 1 << 6, /* GET /radio/channels with list.etag, after wait_ms */
};

typedef struct {
    pr_link_state state;
    pr_channel_list list; /* the last list the service gave */
    int on;               /* which of list.list the Radio is on, or -1 */
    unsigned wait_ms;     /* how long to wait before the request asked for */
    unsigned retry_ms;    /* the next wait after a failure; back to the least once pairing answers or a join works */
    bool rejoin;          /* the next list joins list.list[on] again, even if it is still there */
} pr_link;

void pr_link_init(pr_link *l);

/* list is the new list for PR_LEV_LIST, and NULL otherwise. */
unsigned pr_link_step(pr_link *l, pr_link_event ev, const pr_channel_list *list);

/* The request just made was answered 429: ask the same again after retry_after_ms, at least
 * PR_TOO_MANY_MIN_MS, and no faster than the poll while pairing. The backoff doesn't grow. */
unsigned pr_link_too_many(pr_link *l, unsigned retry_after_ms);

/* The Account is closed (docs/protocol.md, "Closed Accounts"): a 423 to a signed request, or the
 * connection closed with the reason `closed`. Keeps the key, the list and the Channel, and fetches
 * the list after wait_ms, the wait core/closed.h gives. A list that answers then joins the Channel
 * the Radio was on again, or the first. While pairing, which a closed Account doesn't change, it
 * only puts the next poll off. */
unsigned pr_link_closed(pr_link *l, unsigned wait_ms);

#endif
