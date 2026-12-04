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

/* ---- the state machine */

typedef enum {
    PR_LINK_STARTING, /* nothing asked yet */
    PR_LINK_PAIRING,  /* the pairing screen: polling POST /radio/pair */
    PR_LINK_LISTING,  /* fetching the Channel list, not on a Channel */
    PR_LINK_ON,       /* on a Channel from the list, or joining it */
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
    PR_LEV_CLOSED_GONE,  /* the service closed the connection with the reason archived or deleted */
    PR_LEV_HOURLY,       /* an hour since the last fetch of the list */
    PR_LEV_JOINED,       /* `joined` arrived on the Channel joined by reference */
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
} pr_link;

void pr_link_init(pr_link *l);

/* list is the new list for PR_LEV_LIST, and NULL otherwise. */
unsigned pr_link_step(pr_link *l, pr_link_event ev, const pr_channel_list *list);

#endif
