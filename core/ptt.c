#include "ptt.h"

void pr_ptt_init(pr_ptt *p) {
    p->state = PR_NO_LINK;
    p->held = false;
    p->other_talking = false;
}

static pr_state idle(const pr_ptt *p) {
    return p->other_talking ? PR_LISTENING : PR_READY;
}

unsigned pr_ptt_event(pr_ptt *p, pr_event ev) {
    pr_state s = p->state;
    unsigned acts = 0;
    switch (ev) {
    case PR_EV_LINK_UP:
        if (s != PR_NO_LINK) return 0;
        p->other_talking = false;
        p->state = PR_READY;
        return 0;

    case PR_EV_LINK_DOWN:
        if (s == PR_NO_LINK) return 0;
        if ((s == PR_REQUESTING || s == PR_TALKING) && p->held) acts |= PR_ACT_STOP_CAPTURE;
        if (s == PR_REQUESTING) acts |= PR_ACT_DISCARD_PREROLL;
        p->other_talking = false;
        p->state = PR_NO_LINK;
        return acts;

    case PR_EV_DOWN:
        if (p->held) return 0;
        p->held = true;
        if (s == PR_NO_LINK) return PR_ACT_NO_LINK;
        if (s == PR_READY || s == PR_LISTENING || s == PR_WAIT) {
            p->state = PR_REQUESTING;
            return PR_ACT_SEND_FLOOR | PR_ACT_START_CAPTURE;
        }
        /* Pressed again before the answer to the last press: the same Turn carries on. */
        if (s == PR_REQUESTING) return PR_ACT_START_CAPTURE;
        return 0;

    case PR_EV_UP:
        if (!p->held) return 0;
        p->held = false;
        if (s == PR_TALKING) {
            p->state = PR_READY;
            return PR_ACT_STOP_CAPTURE | PR_ACT_SEND_END;
        }
        if (s == PR_REQUESTING) return PR_ACT_STOP_CAPTURE; /* keep the pre-roll; send it if granted */
        if (s == PR_WAIT) p->state = idle(p);
        return 0;

    case PR_EV_GRANTED:
        if (s != PR_REQUESTING) return 0;
        if (p->held) {
            p->state = PR_TALKING;
            return PR_ACT_FLUSH_PREROLL | PR_ACT_CHIRP;
        }
        p->state = PR_READY;
        return PR_ACT_FLUSH_PREROLL | PR_ACT_SEND_END;

    case PR_EV_DENIED:
        if (s != PR_REQUESTING) return 0;
        if (p->held) {
            p->state = PR_WAIT;
            return PR_ACT_STOP_CAPTURE | PR_ACT_DISCARD_PREROLL | PR_ACT_BUSY;
        }
        p->state = idle(p);
        return PR_ACT_DISCARD_PREROLL | PR_ACT_BUSY;

    case PR_EV_OTHER_TALKING:
        p->other_talking = true;
        if (s == PR_READY) p->state = PR_LISTENING;
        return 0;

    case PR_EV_END_OTHER:
        p->other_talking = false;
        if (s == PR_LISTENING) {
            p->state = PR_READY;
            return PR_ACT_ROGER;
        }
        return s == PR_WAIT ? PR_ACT_ROGER : 0;

    case PR_EV_END_MINE:
        if (s != PR_TALKING) return 0;
        p->state = PR_READY;
        return PR_ACT_STOP_CAPTURE; /* the service cut the turn; no roger for your own turn */
    }
    return 0;
}
