/* What a Radio's screen shows off the Channel, and the line under its word (docs/client-behaviour.md,
 * "The same on every Radio" and "Account closed"; the R1's OnChannel.kt has the same rules). Every
 * board's ui.c draws from these, so the rules live in one place:
 *
 * - Off the Channel: CONNECTING.
 * - A press while off: NOT CONNECTED, for as long as the button is down.
 * - Dropping off the Channel keeps the screen up for PR_DROP_GRACE_MS while the Radio rejoins, then
 *   CONNECTING. Only a drop from being on starts that: a rejoin that fails buys no more time.
 * - The Account closed: CLOSED, a press and all, with no grace, since it won't be back by itself.
 *
 * Pure: the caller gives the time, in milliseconds that may wrap. */
#ifndef PR_SCREEN_H
#define PR_SCREEN_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "ptt.h"

#define PR_DROP_GRACE_MS 2000u

typedef enum {
    PR_SHOW_STATE,         /* the ptt state's own screen: on the Channel, READY, LISTENING and the rest */
    PR_SHOW_KEEP,          /* a short drop: leave the screen as it is */
    PR_SHOW_CONNECTING,
    PR_SHOW_NOT_CONNECTED, /* the ptt state's PR_NO_LINK screen */
    PR_SHOW_CLOSED,
} pr_show;

typedef struct {
    bool was_on, was_held, pressed_off, in_grace;
    uint32_t dropped_at;
} pr_screen;

void pr_screen_init(pr_screen *s);

/* Call on every redraw with the session's view. *grace_over is set when a drop's grace has just run
 * out, so the screen changes though the view did not. */
pr_show pr_screen_show(pr_screen *s, pr_state state, bool held, bool closed, uint32_t now, bool *grace_over);

/* The line under the word. Each screen has one kind. */
typedef enum {
    PR_DETAIL_NONE,
    PR_DETAIL_LINK,        /* why there's no link: the session's, or Wi-Fi */
    PR_DETAIL_PRESS_AGAIN,
    PR_DETAIL_CLOSED,      /* PR_CLOSED_LINE */
    PR_DETAIL_CHANNEL,     /* the Channel and this Radio's name */
    PR_DETAIL_TALKER,
    PR_DETAIL_TALKER_IS_TALKING,
} pr_detail;

typedef struct {
    bool wifi_up;
    const char *link;    /* the session's note on the link, such as "connection lost" */
    const char *talker;  /* the Talker's name, or empty */
    const char *channel; /* the Channel name */
    const char *name;    /* this Radio's name */
} pr_detail_facts;

/* Writes the line, empty for none. Give it room for the longest (80 bytes does): a line too long is
 * cut at `cap` bytes, perhaps mid-character. The built-in Montserrat has no ellipsis, so three full
 * stops stand in for one in "Wi-Fi...". */
void pr_detail_line(pr_detail kind, const pr_detail_facts *f, char *out, size_t cap);

#endif
