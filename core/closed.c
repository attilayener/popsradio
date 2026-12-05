#include "closed.h"

#include <string.h>

/* How far `then` is after `now`, wrap and all: negative once it has passed. */
static int32_t until(uint32_t then, uint32_t now) {
    return (int32_t)(then - now);
}

void pr_closed_init(pr_closed *g) {
    memset(g, 0, sizeof *g);
}

uint32_t pr_closed_closed(pr_closed *g, uint32_t now, uint32_t retry_ms) {
    uint32_t then = now + retry_ms;
    if (!g->closed || until(then, g->not_before) > 0) g->not_before = then;
    g->closed = true;
    return pr_closed_wait_left(g, now);
}

void pr_closed_opened(pr_closed *g) {
    pr_closed_init(g);
}

uint32_t pr_closed_wait_left(const pr_closed *g, uint32_t now) {
    if (!g->closed) return 0;
    int32_t left = until(g->not_before, now);
    return left > 0 ? (uint32_t)left : 0;
}

bool pr_closed_press_checks(pr_closed *g, uint32_t now) {
    if (!g->closed || pr_closed_wait_left(g, now) > 0) return false;
    if (g->pressed && now - g->last_press < PR_CLOSED_PRESS_EVERY_MS) return false;
    g->pressed = true;
    g->last_press = now;
    return true;
}

uint32_t pr_closed_retry_ms(const char *retry_after) {
    if (!retry_after) return PR_CLOSED_WAIT_MS;
    while (*retry_after == ' ' || *retry_after == '\t') retry_after++;
    uint32_t seconds = 0;
    const char *digit = retry_after;
    for (; *digit >= '0' && *digit <= '9'; digit++) {
        if (seconds < PR_CLOSED_MAX_WAIT_MS / 1000) seconds = seconds * 10 + (uint32_t)(*digit - '0');
    }
    const char *end = digit;
    while (*end == ' ' || *end == '\t') end++;
    if (digit == retry_after || *end) return PR_CLOSED_WAIT_MS; /* empty, a date, or nonsense */
    if (seconds > PR_CLOSED_MAX_WAIT_MS / 1000) return PR_CLOSED_MAX_WAIT_MS;
    uint32_t ms = seconds * 1000;
    return ms < PR_CLOSED_WAIT_MS ? PR_CLOSED_WAIT_MS : ms;
}

bool pr_closed_reason(const char *reason, size_t len) {
    return reason && len == 6 && memcmp(reason, "closed", 6) == 0;
}
