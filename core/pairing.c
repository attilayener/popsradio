#include "pairing.h"

#include <string.h>

#include "json.h"
#include "sign.h"

static const char CODE_ALPHABET[] = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

bool pr_code_valid(const char *code) {
    if (strlen(code) != PR_CODE_LEN) return false;
    for (const char *c = code; *c; c++) {
        if (!strchr(CODE_ALPHABET, *c)) return false;
    }
    return true;
}

void pr_code_show(const char *code, char out[8]) {
    memcpy(out, code, 3);
    out[3] = ' ';
    memcpy(out + 4, code + 3, 3);
    out[7] = '\0';
}

bool pr_ref_valid(const char *ref) {
    size_t n = strlen(ref);
    if (n < 1 || n > PR_REF_MAX) return false;
    for (const char *c = ref; *c; c++) {
        bool ok = (*c >= 'a' && *c <= 'z') || (*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9') || *c == '-' || *c == '_';
        if (!ok) return false;
    }
    return true;
}

/* ---- answers */

static bool member_string(pr_json obj, const char *key, char *out, size_t cap) {
    pr_json v;
    return pr_json_member(obj, key, &v) && pr_json_string(v, out, cap);
}

int pr_parse_pair(const char *json, size_t len, pr_pair_answer *out) {
    pr_json root, v;
    char state[16];
    memset(out, 0, sizeof *out);
    if (!pr_json_parse(json, len, &root) || !member_string(root, "state", state, sizeof state)) return -1;
    if (strcmp(state, "paired") == 0) {
        out->state = PR_PAIR_PAIRED;
        if (!member_string(root, "name", out->name, sizeof out->name)) out->name[0] = '\0'; /* only shown */
        return 0;
    }
    if (strcmp(state, "waiting") != 0) return -1;
    out->state = PR_PAIR_WAITING;
    if (!member_string(root, "code", out->code, sizeof out->code) || !pr_code_valid(out->code)) return -1;
    if (!pr_json_member(root, "expires", &v) || !pr_json_int(v, &out->expires)) return -1;
    if (!member_string(root, "qr", out->qr, sizeof out->qr)) return -1;
    return 0;
}

int pr_parse_channels(const char *json, size_t len, pr_channel_list *out) {
    pr_json root, list, item;
    char etag[PR_ETAG_MAX + 1];
    memcpy(etag, out->etag, sizeof etag);
    memset(out, 0, sizeof *out);
    memcpy(out->etag, etag, sizeof etag);
    if (!pr_json_parse(json, len, &root) || !member_string(root, "radio", out->radio, sizeof out->radio)) return -1;
    if (!pr_json_member(root, "list", &list) || list.p[0] != '[') return -1;
    for (size_t i = 0; out->count < PR_MAX_CHANNELS && pr_json_index(list, i, &item); i++) {
        pr_channel *c = &out->list[out->count];
        if (!member_string(item, "ref", c->ref, sizeof c->ref) || !pr_ref_valid(c->ref)) continue;
        if (!member_string(item, "name", c->name, sizeof c->name) || !c->name[0]) continue;
        out->count++;
    }
    return 0;
}

int pr_parse_error(const char *json, size_t len, char *out, size_t cap) {
    pr_json root;
    return pr_json_parse(json, len, &root) && member_string(root, "error", out, cap) ? 0 : -1;
}

static bool same_word(const char *a, const char *b) {
    for (; *a && *b; a++, b++) {
        char x = *a >= 'A' && *a <= 'Z' ? (char)(*a + 32) : *a, y = *b >= 'A' && *b <= 'Z' ? (char)(*b + 32) : *b;
        if (x != y) return false;
    }
    return *a == *b;
}

/* The words of a refusal: {"error":"…"} on HTTP, or a plain-text line on the WebSocket join. */
static void refusal_words(const char *body, size_t len, char *out, size_t cap) {
    out[0] = '\0';
    if (!body || len == 0) return;
    if (pr_parse_error(body, len, out, cap) == 0) return;
    out[0] = '\0'; /* a failed parse may have left part of a string, unterminated */
    while (len > 0 && (body[len - 1] == '\n' || body[len - 1] == '\r' || body[len - 1] == ' ')) len--;
    if (len >= cap) return;
    memcpy(out, body, len);
    out[len] = '\0';
}

pr_answer_kind pr_answer(int status, const char *body, size_t len) {
    char words[32];
    switch (status) {
    case 200: return PR_ANS_OK;
    case 304: return PR_ANS_SAME;
    case 401:
        refusal_words(body, len, words, sizeof words);
        return same_word(words, "clock") ? PR_ANS_CLOCK : PR_ANS_FAILED;
    case 403: return PR_ANS_NOT_PAIRED;
    case 404: return PR_ANS_GONE;
    case 410: return PR_ANS_REMOVED;
    case 423: return PR_ANS_CLOSED;
    case 429: return PR_ANS_TOO_MANY;
    default: return PR_ANS_FAILED;
    }
}

int pr_retry_after(const char *value, int64_t now_ms, unsigned *ms) {
    if (!value) return -1;
    while (*value == ' ') value++;
    int64_t wait;
    if (*value >= '0' && *value <= '9') {
        uint64_t seconds = 0;
        const char *c = value;
        for (; *c >= '0' && *c <= '9'; c++) {
            if (seconds < PR_TOO_MANY_MAX_MS) seconds = seconds * 10 + (uint64_t)(*c - '0');
        }
        while (*c == ' ') c++;
        if (*c) return -1;
        wait = seconds >= PR_TOO_MANY_MAX_MS / 1000 ? (int64_t)PR_TOO_MANY_MAX_MS : (int64_t)seconds * 1000;
    } else {
        int64_t at;
        if (pr_http_date(value, &at) != 0) return -1;
        wait = at - now_ms;
    }
    *ms = wait <= 0 ? 0 : wait > (int64_t)PR_TOO_MANY_MAX_MS ? PR_TOO_MANY_MAX_MS : (unsigned)wait;
    return 0;
}

/* ---- the state machine */

void pr_link_init(pr_link *l) {
    memset(l, 0, sizeof *l);
    l->state = PR_LINK_STARTING;
    l->on = -1;
    l->retry_ms = PR_RETRY_MIN_MS;
}

static unsigned to_pairing(pr_link *l) {
    unsigned acts = (l->on >= 0 ? PR_LACT_LEAVE : 0) | PR_LACT_SHOW_PAIRING | PR_LACT_PAIR;
    l->state = PR_LINK_PAIRING;
    l->on = -1;
    l->rejoin = false;
    memset(&l->list, 0, sizeof l->list);
    l->wait_ms = 0;
    return acts;
}

static unsigned fetch(pr_link *l, unsigned wait_ms) {
    l->wait_ms = wait_ms;
    return PR_LACT_FETCH_LIST;
}

static unsigned backoff(pr_link *l) {
    unsigned wait = l->retry_ms;
    l->retry_ms = l->retry_ms * 2 > PR_RETRY_MAX_MS ? PR_RETRY_MAX_MS : l->retry_ms * 2;
    return wait;
}

/* A list arrived (or a 304 said the one we have still holds): stay on the Channel the Radio is on
 * if it is still there, else go to the first; with none, back to the pairing screen. */
static unsigned take_list(pr_link *l, const pr_channel_list *next) {
    if (next->count == 0) return to_pairing(l);
    char was_ref[PR_REF_MAX + 1] = "", was_name[PR_CHANNEL_NAME_MAX + 1] = "", was_radio[PR_RADIO_NAME_MAX + 1];
    if (l->on >= 0) {
        strcpy(was_ref, l->list.list[l->on].ref);
        strcpy(was_name, l->list.list[l->on].name);
    }
    strcpy(was_radio, l->list.radio);
    if (next != &l->list) l->list = *next;
    l->state = PR_LINK_ON;
    for (size_t i = 0; i < l->list.count; i++) {
        if (was_ref[0] && strcmp(l->list.list[i].ref, was_ref) == 0) {
            l->on = (int)i;
            bool renamed = strcmp(l->list.list[i].name, was_name) != 0 || strcmp(l->list.radio, was_radio) != 0;
            return renamed ? PR_LACT_RELABEL : 0;
        }
    }
    l->on = 0;
    return PR_LACT_JOIN;
}

/* After a closed Account or a refused join the session is joined to nothing, so join even the
 * Channel the Radio was already on. */
static unsigned rejoin(pr_link *l, const pr_channel_list *next) {
    l->rejoin = false;
    unsigned acts = take_list(l, next);
    return l->state == PR_LINK_ON ? (acts & ~PR_LACT_RELABEL) | PR_LACT_JOIN : acts;
}

unsigned pr_link_step(pr_link *l, pr_link_event ev, const pr_channel_list *list) {
    const bool listed = l->state == PR_LINK_LISTING || l->state == PR_LINK_ON;
    const bool closed = l->state == PR_LINK_CLOSED;
    switch (ev) {
    case PR_LEV_START:
        if (l->state != PR_LINK_STARTING) return 0;
        l->state = PR_LINK_LISTING;
        return fetch(l, 0);

    case PR_LEV_PAIR_WAITING:
        if (l->state != PR_LINK_PAIRING) return 0;
        l->retry_ms = PR_RETRY_MIN_MS;
        l->wait_ms = PR_POLL_MS;
        return PR_LACT_SHOW_PAIRING | PR_LACT_PAIR;

    case PR_LEV_PAIR_PAIRED:
        if (l->state != PR_LINK_PAIRING) return 0;
        l->retry_ms = PR_RETRY_MIN_MS;
        l->state = PR_LINK_LISTING;
        l->list.etag[0] = '\0';
        return fetch(l, 0);

    case PR_LEV_LIST:
        if (!list) return 0;
        if (closed || (listed && l->rejoin)) return rejoin(l, list);
        if (!listed) return 0;
        return take_list(l, list);

    case PR_LEV_LIST_SAME:
        if (closed || (listed && l->rejoin)) return rejoin(l, &l->list);
        if (!listed) return 0;
        return l->state == PR_LINK_ON ? 0 : take_list(l, &l->list);

    case PR_LEV_NOT_PAIRED:
        return to_pairing(l);

    case PR_LEV_REMOVED:
        return PR_LACT_NEW_KEY | to_pairing(l);

    case PR_LEV_CHANNELS:
    case PR_LEV_REF_GONE: /* the Channel stays joined until the service closes it or the new list leaves it out */
    case PR_LEV_CLOSED_GONE:
    case PR_LEV_HOURLY:
        return listed ? fetch(l, 0) : 0;

    case PR_LEV_JOIN_GONE:
        /* The list is out of date. Fetch all of it, not a 304, and not at once: if the service
         * still lists the Channel it just refused, the Radio would otherwise ask again at once. */
        if (l->state != PR_LINK_ON) return 0;
        l->state = PR_LINK_LISTING;
        l->on = -1;
        l->list.etag[0] = '\0';
        return fetch(l, backoff(l));

    case PR_LEV_JOIN_REFUSED:
        /* Perhaps the clock. Fetch the list, whose Date sets it, then join the same Channel again
         * with a new ts and nonce: RFC 0003's one retry, by way of the list. Not at once, so a 401
         * that keeps coming (the token, the signature) backs off. */
        if (l->state != PR_LINK_ON) return 0;
        l->rejoin = true;
        return fetch(l, backoff(l));

    case PR_LEV_JOINED:
        l->retry_ms = PR_RETRY_MIN_MS;
        return 0;

    case PR_LEV_CHECK_CLOSED:
        return closed ? fetch(l, 0) : 0;

    case PR_LEV_FAILED:
        if (l->state == PR_LINK_PAIRING) {
            unsigned wait = backoff(l);
            l->wait_ms = wait > PR_POLL_MS ? wait : PR_POLL_MS;
            return PR_LACT_PAIR;
        }
        if (l->state == PR_LINK_STARTING) l->state = PR_LINK_LISTING;
        return fetch(l, backoff(l));
    }
    return 0;
}

unsigned pr_link_too_many(pr_link *l, unsigned retry_after_ms) {
    unsigned wait = retry_after_ms < PR_TOO_MANY_MIN_MS ? PR_TOO_MANY_MIN_MS : retry_after_ms;
    if (l->state == PR_LINK_PAIRING) {
        l->wait_ms = wait > PR_POLL_MS ? wait : PR_POLL_MS;
        return PR_LACT_PAIR;
    }
    if (l->state == PR_LINK_STARTING) l->state = PR_LINK_LISTING;
    return fetch(l, wait);
}

unsigned pr_link_closed(pr_link *l, unsigned wait_ms) {
    if (l->state == PR_LINK_PAIRING) {
        l->wait_ms = wait_ms > PR_POLL_MS ? wait_ms : PR_POLL_MS;
        return PR_LACT_PAIR;
    }
    l->state = PR_LINK_CLOSED;
    return fetch(l, wait_ms);
}
