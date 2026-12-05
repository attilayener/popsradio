/* The radio's controls in Talk mode (docs/Pop's Radio as a Platform.md, "The controls" and
 * "Tap or hold"). Named inputs in, Talk-mode actions out: no pins, no screen, no sound. Plain C11,
 * no allocation. It keeps no clock: the caller passes the time in milliseconds, from any
 * counter that counts up and may wrap. */
#ifndef PR_CONTROLS_H
#define PR_CONTROLS_H

#include <stdbool.h>
#include <stdint.h>

/* The orange button: a press held this long is a hold, and asks for the Floor. Shorter is a tap,
 * which sends nothing. The ready chirp plays here. A starting value, to be tried with Pop. */
#define PR_CTL_HOLD_MS 300
/* The Mode knob: held down this long goes home to Talk. */
#define PR_CTL_HOME_MS 2000
/* Volume steps. The lowest is still audible, so the knob can never leave the radio silent. */
#define PR_CTL_VOLUME_MIN 1
#define PR_CTL_VOLUME_MAX 10
#define PR_CTL_VOLUME_START 5

typedef enum { PR_KNOB_MODE, PR_KNOB_SELECT, PR_KNOB_VOLUME } pr_knob;

/* The modes in the order the mode row shows them. Talk is always first, and is home. */
typedef enum { PR_MODE_TALK } pr_mode;

/* Carry out the actions in ascending bit order. TALK and TALK_END are the button going down and
 * up for core/ptt.c: feed them to pr_ptt_event as PR_EV_DOWN and PR_EV_UP. */
enum {
    PR_CTL_ACT_TALK       = 1 << 0, /* the hold passed PR_CTL_HOLD_MS: ask for the Floor */
    PR_CTL_ACT_TALK_END   = 1 << 1, /* the held button came up: end the Turn */
    PR_CTL_ACT_CHANNEL    = 1 << 2, /* the Channel cursor moved: see c->channel */
    PR_CTL_ACT_VOLUME     = 1 << 3, /* the volume changed: see c->volume */
    PR_CTL_ACT_PAUSE      = 1 << 4, /* pause playback */
    PR_CTL_ACT_RESUME     = 1 << 5, /* resume playback */
    PR_CTL_ACT_SHOW_MODES = 1 << 6, /* show the mode row, with c->mode highlighted */
    PR_CTL_ACT_HOME       = 1 << 7, /* gone home to Talk */
    PR_CTL_ACT_SWITCH     = 1 << 8, /* the PUSH / OPEN switch moved: see c->open */
};

typedef struct {
    pr_mode mode;
    unsigned modes;    /* how many modes are switched on, Talk first; 1 is Talk only */
    unsigned channel;  /* the Channel cursor, 0 to channels - 1 */
    unsigned channels; /* how many Channels the list holds */
    int volume;        /* PR_CTL_VOLUME_MIN to PR_CTL_VOLUME_MAX */
    bool paused;
    bool open;         /* the switch is at OPEN. OPEN changes nothing about talking yet */
    bool button_held, talking;
    uint32_t button_at;
    bool mode_held, home_done;
    uint32_t mode_at;
} pr_controls;

/* Starts on Talk, the first Channel, PR_CTL_VOLUME_START, playing, and the switch at PUSH. */
void pr_controls_init(pr_controls *c, unsigned channels);

/* The Channel list changed size. The cursor stays where it was, or goes to the last Channel. */
void pr_controls_set_channels(pr_controls *c, unsigned channels);

/* A knob turned by `steps` detents: positive clockwise, negative anticlockwise. Every knob turns
 * freely: the Channel cursor wraps round, and the volume stops at its limits. */
unsigned pr_controls_turn(pr_controls *c, pr_knob k, int steps);

/* A knob was pressed down or let go. */
unsigned pr_controls_press(pr_controls *c, pr_knob k, uint32_t now_ms);
unsigned pr_controls_release(pr_controls *c, pr_knob k, uint32_t now_ms);

/* The orange button went down or came up. */
unsigned pr_controls_button(pr_controls *c, bool down, uint32_t now_ms);

/* The PUSH / OPEN switch's position, read at start and whenever it moves. */
unsigned pr_controls_switch(pr_controls *c, bool open);

/* Time passing. Call it at least every 20 ms: holds are noticed here, not when the button or
 * knob comes up, so a hold the ticks never saw counts as a tap. */
unsigned pr_controls_tick(pr_controls *c, uint32_t now_ms);

#endif
