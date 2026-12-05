#include "screen.h"

#include <stdio.h>
#include <string.h>

#include "closed.h"

void pr_screen_init(pr_screen *s) {
    memset(s, 0, sizeof *s);
}

pr_show pr_screen_show(pr_screen *s, pr_state state, bool held, bool closed, uint32_t now, bool *grace_over) {
    *grace_over = false;
    bool on = state != PR_NO_LINK;
    if (on) {
        s->in_grace = false;
    } else if (s->was_on) {
        s->in_grace = true;
        s->dropped_at = now;
    }
    if (on || !held) s->pressed_off = false;
    else if (!s->was_held) s->pressed_off = true;
    s->was_on = on;
    s->was_held = held;

    if (on) return PR_SHOW_STATE;
    if (closed) {
        s->in_grace = false;
        return PR_SHOW_CLOSED;
    }
    if (s->pressed_off) return PR_SHOW_NOT_CONNECTED;
    if (s->in_grace) {
        if (now - s->dropped_at < PR_DROP_GRACE_MS) return PR_SHOW_KEEP;
        s->in_grace = false;
        *grace_over = true;
    }
    return PR_SHOW_CONNECTING;
}

void pr_detail_line(pr_detail kind, const pr_detail_facts *f, char *out, size_t cap) {
    if (cap == 0) return;
    out[0] = '\0';
    switch (kind) {
    case PR_DETAIL_NONE:
        break;
    case PR_DETAIL_LINK:
        snprintf(out, cap, "%s", f->wifi_up ? f->link : "Wi-Fi...");
        break;
    case PR_DETAIL_PRESS_AGAIN:
        snprintf(out, cap, "Press again once connected");
        break;
    case PR_DETAIL_CLOSED:
        snprintf(out, cap, "%s", PR_CLOSED_LINE);
        break;
    case PR_DETAIL_CHANNEL:
        if (f->channel[0]) snprintf(out, cap, "#%s \xE2\x80\xA2 %s", f->channel, f->name);
        break;
    case PR_DETAIL_TALKER:
        snprintf(out, cap, "%s", f->talker);
        break;
    case PR_DETAIL_TALKER_IS_TALKING:
        if (f->talker[0]) snprintf(out, cap, "%s is talking", f->talker);
        break;
    }
}
