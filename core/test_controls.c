/* Host tests for core/controls: make -C core test */
#include <assert.h>
#include <stdio.h>

#include "controls.h"
#include "ptt.h"

#define NONE 0u

static pr_controls c;
static uint32_t now;

/* Ticks every 20 ms, as the firmware does, from now for `ms`; gives every action seen. */
static unsigned wait(uint32_t ms) {
    unsigned acts = 0;
    for (uint32_t end = now + ms; now != end;) {
        now += 20;
        acts |= pr_controls_tick(&c, now);
    }
    return acts;
}

static void start(unsigned channels) {
    pr_controls_init(&c, channels);
    now = 1000;
}

/* ---- the orange button: tap or hold */

static void test_tap_sends_nothing(void) {
    start(3);
    assert(pr_controls_button(&c, true, now) == NONE);
    assert(wait(PR_CTL_HOLD_MS - 20) == NONE);
    assert(pr_controls_button(&c, false, now) == NONE);
    assert(wait(1000) == NONE);
    assert(!c.talking);
}

static void test_hold_talks(void) {
    start(3);
    assert(pr_controls_button(&c, true, now) == NONE);
    assert(wait(PR_CTL_HOLD_MS - 20) == NONE);
    assert(wait(20) == PR_CTL_ACT_TALK); /* exactly at the threshold */
    assert(c.talking);
    assert(wait(5000) == NONE);         /* asked once, not on every tick */
    assert(pr_controls_button(&c, false, now) == PR_CTL_ACT_TALK_END);
    assert(!c.talking);
    assert(wait(1000) == NONE);
}

static void test_hold_drives_ptt(void) {
    /* The actions are the button for ptt.c: a hold asks for the Floor, a tap never does. */
    pr_ptt p;
    pr_ptt_init(&p);
    pr_ptt_event(&p, PR_EV_LINK_UP);
    start(3);
    pr_controls_button(&c, true, now);
    unsigned acts = wait(PR_CTL_HOLD_MS);
    assert(acts & PR_CTL_ACT_TALK);
    assert(pr_ptt_event(&p, PR_EV_DOWN) & PR_ACT_SEND_FLOOR);
    assert(pr_controls_button(&c, false, now) & PR_CTL_ACT_TALK_END);
    assert(pr_ptt_event(&p, PR_EV_UP) == PR_ACT_STOP_CAPTURE); /* still waiting for granted */
}

static void test_repeated_edges_are_ignored(void) {
    start(3);
    pr_controls_button(&c, true, now);
    wait(100);
    assert(pr_controls_button(&c, true, now) == NONE); /* a bounce does not restart the hold */
    assert(wait(PR_CTL_HOLD_MS - 100) == PR_CTL_ACT_TALK);
    assert(pr_controls_button(&c, false, now) == PR_CTL_ACT_TALK_END);
    assert(pr_controls_button(&c, false, now) == NONE);
}

static void test_second_tap_starts_its_own_count(void) {
    start(3);
    pr_controls_button(&c, true, now);
    wait(200);
    pr_controls_button(&c, false, now);
    wait(20);
    pr_controls_button(&c, true, now);
    assert(wait(200) == NONE); /* 400 ms of pressing in all, but neither press was a hold */
    pr_controls_button(&c, false, now);
}

static void test_hold_across_the_clock_wrapping(void) {
    start(3);
    now = UINT32_MAX - 100;
    pr_controls_button(&c, true, now);
    assert(wait(PR_CTL_HOLD_MS - 20) == NONE);
    assert(wait(20) == PR_CTL_ACT_TALK);
}

/* ---- the Select knob */

static void test_cursor_wraps(void) {
    start(3);
    assert(c.channel == 0);
    assert(pr_controls_turn(&c, PR_KNOB_SELECT, 1) == PR_CTL_ACT_CHANNEL);
    assert(c.channel == 1);
    pr_controls_turn(&c, PR_KNOB_SELECT, 1);
    assert(c.channel == 2);
    assert(pr_controls_turn(&c, PR_KNOB_SELECT, 1) == PR_CTL_ACT_CHANNEL);
    assert(c.channel == 0);
    assert(pr_controls_turn(&c, PR_KNOB_SELECT, -1) == PR_CTL_ACT_CHANNEL);
    assert(c.channel == 2);
    pr_controls_turn(&c, PR_KNOB_SELECT, -7); /* a fast spin, several times round */
    assert(c.channel == 1);
    pr_controls_turn(&c, PR_KNOB_SELECT, 8);
    assert(c.channel == 0);
}

static void test_cursor_with_one_or_no_channels(void) {
    start(1);
    assert(pr_controls_turn(&c, PR_KNOB_SELECT, 1) == NONE);
    assert(c.channel == 0);
    start(0);
    assert(pr_controls_turn(&c, PR_KNOB_SELECT, -1) == NONE);
    assert(c.channel == 0);
    pr_controls_set_channels(&c, 2);
    assert(pr_controls_turn(&c, PR_KNOB_SELECT, -1) == PR_CTL_ACT_CHANNEL);
    assert(c.channel == 1);
}

static void test_list_shrinking_keeps_the_cursor_on_it(void) {
    start(4);
    pr_controls_turn(&c, PR_KNOB_SELECT, 3);
    pr_controls_set_channels(&c, 5);
    assert(c.channel == 3);
    pr_controls_set_channels(&c, 2);
    assert(c.channel == 1);
}

static void test_select_press_does_nothing(void) {
    start(3);
    assert(pr_controls_press(&c, PR_KNOB_SELECT, now) == NONE);
    assert(wait(3000) == NONE);
    assert(pr_controls_release(&c, PR_KNOB_SELECT, now) == NONE);
    assert(c.channel == 0);
}

/* ---- the Volume knob */

static void test_volume_steps_within_limits(void) {
    start(3);
    assert(c.volume == PR_CTL_VOLUME_START);
    assert(pr_controls_turn(&c, PR_KNOB_VOLUME, 1) == PR_CTL_ACT_VOLUME);
    assert(c.volume == PR_CTL_VOLUME_START + 1);
    assert(pr_controls_turn(&c, PR_KNOB_VOLUME, 100) == PR_CTL_ACT_VOLUME);
    assert(c.volume == PR_CTL_VOLUME_MAX);
    assert(pr_controls_turn(&c, PR_KNOB_VOLUME, 1) == NONE);
    assert(c.volume == PR_CTL_VOLUME_MAX);
}

static void test_volume_floor_holds(void) {
    start(3);
    assert(PR_CTL_VOLUME_MIN > 0); /* the lowest step is never silence */
    assert(pr_controls_turn(&c, PR_KNOB_VOLUME, -100) == PR_CTL_ACT_VOLUME);
    assert(c.volume == PR_CTL_VOLUME_MIN);
    for (int i = 0; i < 50; i++) assert(pr_controls_turn(&c, PR_KNOB_VOLUME, -1) == NONE);
    assert(c.volume == PR_CTL_VOLUME_MIN);
    assert(pr_controls_turn(&c, PR_KNOB_VOLUME, 1) == PR_CTL_ACT_VOLUME);
    assert(c.volume == PR_CTL_VOLUME_MIN + 1);
}

static void test_volume_press_pauses_and_resumes(void) {
    start(3);
    assert(!c.paused);
    assert(pr_controls_press(&c, PR_KNOB_VOLUME, now) == PR_CTL_ACT_PAUSE);
    assert(c.paused);
    assert(pr_controls_release(&c, PR_KNOB_VOLUME, now) == NONE);
    pr_controls_turn(&c, PR_KNOB_VOLUME, 1); /* turning while paused stays paused */
    assert(c.paused);
    assert(pr_controls_press(&c, PR_KNOB_VOLUME, now) == PR_CTL_ACT_RESUME);
    assert(!c.paused);
    pr_controls_release(&c, PR_KNOB_VOLUME, now);
}

/* ---- the Mode knob */

static void test_mode_turn_shows_the_row_and_stays_on_talk(void) {
    start(3);
    assert(c.mode == PR_MODE_TALK && c.modes == 1);
    assert(pr_controls_turn(&c, PR_KNOB_MODE, 1) == PR_CTL_ACT_SHOW_MODES);
    assert(c.mode == PR_MODE_TALK);
    assert(pr_controls_turn(&c, PR_KNOB_MODE, -3) == PR_CTL_ACT_SHOW_MODES);
    assert(c.mode == PR_MODE_TALK);
}

static void test_mode_two_second_hold_goes_home(void) {
    start(3);
    assert(pr_controls_press(&c, PR_KNOB_MODE, now) == NONE);
    assert(wait(PR_CTL_HOME_MS - 20) == NONE);
    assert(wait(20) == PR_CTL_ACT_HOME); /* at two seconds, while still held */
    assert(c.mode == PR_MODE_TALK);
    assert(wait(5000) == NONE);          /* once per hold */
    assert(pr_controls_release(&c, PR_KNOB_MODE, now) == NONE);
}

static void test_mode_short_press_does_not_go_home(void) {
    start(3);
    pr_controls_press(&c, PR_KNOB_MODE, now);
    assert(wait(PR_CTL_HOME_MS - 20) == NONE);
    assert(pr_controls_release(&c, PR_KNOB_MODE, now) == NONE);
    assert(wait(5000) == NONE);
    pr_controls_press(&c, PR_KNOB_MODE, now); /* a fresh press counts from its own start */
    assert(wait(PR_CTL_HOME_MS) == PR_CTL_ACT_HOME);
}

static void test_mode_hold_and_talking_together(void) {
    /* Holding the orange button always talks, whatever the Mode knob is doing. */
    start(3);
    pr_controls_press(&c, PR_KNOB_MODE, now);
    wait(1000);
    pr_controls_button(&c, true, now);
    assert(wait(PR_CTL_HOLD_MS) == PR_CTL_ACT_TALK);
    assert(wait(1000) == PR_CTL_ACT_HOME);
    assert(c.talking);
}

/* ---- PUSH / OPEN */

static void test_switch_is_reported_and_does_not_change_talking(void) {
    start(3);
    assert(!c.open);
    assert(pr_controls_switch(&c, false) == NONE);
    assert(pr_controls_switch(&c, true) == PR_CTL_ACT_SWITCH);
    assert(c.open);
    assert(pr_controls_switch(&c, true) == NONE);
    assert(wait(5000) == NONE); /* OPEN does not open the microphone */
    pr_controls_button(&c, true, now);
    assert(wait(PR_CTL_HOLD_MS - 20) == NONE); /* and a tap at OPEN is still only a tap */
    assert(wait(20) == PR_CTL_ACT_TALK);
    assert(pr_controls_button(&c, false, now) == PR_CTL_ACT_TALK_END);
    assert(pr_controls_switch(&c, false) == PR_CTL_ACT_SWITCH);
    assert(!c.open);
}

int main(void) {
    test_tap_sends_nothing();
    test_hold_talks();
    test_hold_drives_ptt();
    test_repeated_edges_are_ignored();
    test_second_tap_starts_its_own_count();
    test_hold_across_the_clock_wrapping();
    test_cursor_wraps();
    test_cursor_with_one_or_no_channels();
    test_list_shrinking_keeps_the_cursor_on_it();
    test_select_press_does_nothing();
    test_volume_steps_within_limits();
    test_volume_floor_holds();
    test_volume_press_pauses_and_resumes();
    test_mode_turn_shows_the_row_and_stays_on_talk();
    test_mode_two_second_hold_goes_home();
    test_mode_short_press_does_not_go_home();
    test_mode_hold_and_talking_together();
    test_switch_is_reported_and_does_not_change_talking();
    printf("controls: all tests passed\n");
    return 0;
}
