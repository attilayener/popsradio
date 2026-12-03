/* Push-to-talk state machine for a Radio, protocol v0.1 (docs/protocol.md, "Turn-taking").
 * Pure: events in, actions out. No threads, no allocation. */
#ifndef PR_PTT_H
#define PR_PTT_H

#include <stdbool.h>

typedef enum { PR_NO_LINK, PR_READY, PR_REQUESTING, PR_TALKING, PR_WAIT, PR_LISTENING } pr_state;

typedef enum {
    PR_EV_LINK_UP, PR_EV_LINK_DOWN, PR_EV_DOWN, PR_EV_UP, PR_EV_GRANTED, PR_EV_DENIED,
    PR_EV_OTHER_TALKING, PR_EV_END_MINE, PR_EV_END_OTHER
} pr_event;

/* Carry out the actions in ascending bit order; the bits are numbered so that this is the right order
 * (stop capture before sending end, flush the pre-roll before end or the chirp). */
enum {
    PR_ACT_SEND_FLOOR      = 1 << 0,
    PR_ACT_START_CAPTURE   = 1 << 1,
    PR_ACT_STOP_CAPTURE    = 1 << 2,
    PR_ACT_FLUSH_PREROLL   = 1 << 3,
    PR_ACT_DISCARD_PREROLL = 1 << 4,
    PR_ACT_SEND_END        = 1 << 5,
    PR_ACT_CHIRP           = 1 << 6,
    PR_ACT_BUSY            = 1 << 7,
    PR_ACT_NO_LINK         = 1 << 8,
    PR_ACT_ROGER           = 1 << 9,
};

typedef struct {
    pr_state state;
    bool held;
    bool other_talking;
} pr_ptt;

void pr_ptt_init(pr_ptt *p);
unsigned pr_ptt_event(pr_ptt *p, pr_event ev);

#endif
