#include "controls.h"

void pr_controls_init(pr_controls *c, unsigned channels) {
    *c = (pr_controls){0};
    c->mode = PR_MODE_TALK;
    c->channels = channels;
    c->volume = PR_CTL_VOLUME_START;
}

void pr_controls_set_channels(pr_controls *c, unsigned channels) {
    c->channels = channels;
    if (channels == 0) c->channel = 0;
    else if (c->channel >= channels) c->channel = channels - 1;
}

/* Steps round a ring of n, whichever way and however far. */
static unsigned wrap(unsigned at, int steps, unsigned n) {
    long r = ((long)at + steps % (long)n) % (long)n;
    return (unsigned)(r < 0 ? r + (long)n : r);
}

unsigned pr_controls_turn(pr_controls *c, pr_knob k, int steps) {
    if (steps == 0) return 0;
    switch (k) {
    case PR_KNOB_MODE:
        return PR_CTL_ACT_SHOW_MODES;

    case PR_KNOB_SELECT: {
        if (c->channels == 0) return 0;
        unsigned was = c->channel;
        c->channel = wrap(was, steps, c->channels);
        return c->channel == was ? 0 : PR_CTL_ACT_CHANNEL;
    }

    case PR_KNOB_VOLUME: {
        int was = c->volume;
        long v = (long)was + steps;
        c->volume = v < PR_CTL_VOLUME_MIN ? PR_CTL_VOLUME_MIN
                  : v > PR_CTL_VOLUME_MAX ? PR_CTL_VOLUME_MAX : (int)v;
        return c->volume == was ? 0 : PR_CTL_ACT_VOLUME;
    }
    }
    return 0;
}

unsigned pr_controls_press(pr_controls *c, pr_knob k, uint32_t now_ms) {
    switch (k) {
    case PR_KNOB_MODE:
        if (c->mode_held) return 0;
        c->mode_held = true;
        c->home_done = false;
        c->mode_at = now_ms;
        return 0; /* a short press will say where the radio is, out loud: not in this module yet */

    case PR_KNOB_SELECT:
        return 0; /* in Talk, replaying the last Turn comes later */

    case PR_KNOB_VOLUME:
        c->paused = !c->paused;
        return c->paused ? PR_CTL_ACT_PAUSE : PR_CTL_ACT_RESUME;
    }
    return 0;
}

unsigned pr_controls_release(pr_controls *c, pr_knob k) {
    if (k == PR_KNOB_MODE) c->mode_held = false;
    return 0;
}

unsigned pr_controls_button(pr_controls *c, bool down, uint32_t now_ms) {
    if (down == c->button_held) return 0;
    c->button_held = down;
    if (down) {
        c->button_at = now_ms;
        return 0; /* nothing yet: it is a tap until PR_CTL_HOLD_MS */
    }
    if (!c->talking) return 0;
    c->talking = false;
    return PR_CTL_ACT_TALK_END;
}

unsigned pr_controls_switch(pr_controls *c, bool open) {
    if (open == c->open) return 0;
    c->open = open;
    return PR_CTL_ACT_SWITCH;
}

/* A press still down, not yet acted on, that has lasted `limit` ms. Unsigned subtraction, so a
 * hold across the clock wrapping is still timed right. */
static bool held_past(bool held, bool done, uint32_t at, uint32_t now_ms, uint32_t limit) {
    return held && !done && (uint32_t)(now_ms - at) >= limit;
}

unsigned pr_controls_tick(pr_controls *c, uint32_t now_ms) {
    unsigned acts = 0;
    if (held_past(c->button_held, c->talking, c->button_at, now_ms, PR_CTL_HOLD_MS)) {
        c->talking = true;
        acts |= PR_CTL_ACT_TALK;
    }
    if (held_past(c->mode_held, c->home_done, c->mode_at, now_ms, PR_CTL_HOME_MS)) {
        c->home_done = true;
        c->mode = PR_MODE_TALK;
        acts |= PR_CTL_ACT_HOME;
    }
    return acts;
}
