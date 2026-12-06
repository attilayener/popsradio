/* Host tests for core/screen: make -C core test */
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "closed.h"
#include "screen.h"

static pr_screen sc;
static bool grace_over;

static pr_show show(pr_state state, bool held, bool closed, uint32_t now) {
    grace_over = false;
    return pr_screen_show(&sc, state, held, closed, now, &grace_over);
}

static void test_off_at_start_is_connecting(void) {
    pr_screen_init(&sc);
    assert(show(PR_NO_LINK, false, false, 0) == PR_SHOW_CONNECTING);
    assert(!grace_over);
}

static void test_on_the_channel_shows_its_state(void) {
    pr_screen_init(&sc);
    assert(show(PR_READY, false, false, 0) == PR_SHOW_STATE);
    assert(show(PR_TALKING, true, false, 10) == PR_SHOW_STATE);
}

static void test_a_drop_keeps_the_screen_for_the_grace(void) {
    pr_screen_init(&sc);
    show(PR_READY, false, false, 1000);
    assert(show(PR_NO_LINK, false, false, 2000) == PR_SHOW_KEEP);
    assert(show(PR_NO_LINK, false, false, 2000 + PR_DROP_GRACE_MS - 1) == PR_SHOW_KEEP);
    assert(show(PR_NO_LINK, false, false, 2000 + PR_DROP_GRACE_MS) == PR_SHOW_CONNECTING);
    assert(grace_over); /* the screen must be drawn now, though the view didn't change */
    assert(show(PR_NO_LINK, false, false, 9000) == PR_SHOW_CONNECTING);
    assert(!grace_over);
}

static void test_back_within_the_grace(void) {
    pr_screen_init(&sc);
    show(PR_READY, false, false, 0);
    assert(show(PR_NO_LINK, false, false, 100) == PR_SHOW_KEEP);
    assert(show(PR_READY, false, false, 500) == PR_SHOW_STATE);
    assert(show(PR_NO_LINK, false, false, 10000) == PR_SHOW_KEEP); /* each drop from on gets its own */
}

static void test_a_failed_rejoin_buys_no_more_grace(void) {
    pr_screen_init(&sc);
    show(PR_READY, false, false, 0);
    show(PR_NO_LINK, false, false, 100);
    assert(show(PR_NO_LINK, false, false, 3000) == PR_SHOW_CONNECTING);
    assert(show(PR_NO_LINK, false, false, 3100) == PR_SHOW_CONNECTING);
}

static void test_a_press_off_the_channel_is_not_connected(void) {
    pr_screen_init(&sc);
    show(PR_NO_LINK, false, false, 0);
    assert(show(PR_NO_LINK, true, false, 100) == PR_SHOW_NOT_CONNECTED);
    assert(show(PR_NO_LINK, true, false, 5000) == PR_SHOW_NOT_CONNECTED);
    assert(show(PR_NO_LINK, false, false, 5100) == PR_SHOW_CONNECTING); /* let go */
}

static void test_a_press_held_through_a_drop_is_not_a_press_off(void) {
    pr_screen_init(&sc);
    show(PR_TALKING, true, false, 0);
    assert(show(PR_NO_LINK, true, false, 100) == PR_SHOW_KEEP);
    assert(show(PR_NO_LINK, true, false, 100 + PR_DROP_GRACE_MS) == PR_SHOW_CONNECTING);
}

static void test_a_press_during_the_grace_shows_at_once(void) {
    pr_screen_init(&sc);
    show(PR_READY, false, false, 0);
    show(PR_NO_LINK, false, false, 100);
    assert(show(PR_NO_LINK, true, false, 200) == PR_SHOW_NOT_CONNECTED);
}

static void test_closed_shows_closed_with_no_grace(void) {
    pr_screen_init(&sc);
    show(PR_READY, false, false, 0);
    assert(show(PR_NO_LINK, false, true, 100) == PR_SHOW_CLOSED); /* it won't be back by itself */
    assert(show(PR_NO_LINK, false, true, 100000) == PR_SHOW_CLOSED);
}

static void test_closed_a_press_and_all(void) {
    pr_screen_init(&sc);
    show(PR_NO_LINK, false, true, 0);
    assert(show(PR_NO_LINK, true, true, 100) == PR_SHOW_CLOSED);
    assert(show(PR_NO_LINK, false, true, 200) == PR_SHOW_CLOSED);
}

static void test_opened_again_goes_back_to_the_channel(void) {
    pr_screen_init(&sc);
    show(PR_NO_LINK, false, true, 0);
    assert(show(PR_READY, false, false, 60000) == PR_SHOW_STATE);
}

static void test_the_clock_wraps(void) {
    pr_screen_init(&sc);
    uint32_t now = 0xFFFFFFFFu - 500;
    show(PR_READY, false, false, now);
    assert(show(PR_NO_LINK, false, false, now) == PR_SHOW_KEEP);
    assert(show(PR_NO_LINK, false, false, now + 1000) == PR_SHOW_KEEP);
    assert(show(PR_NO_LINK, false, false, now + PR_DROP_GRACE_MS) == PR_SHOW_CONNECTING);
}

/* ---- the line under the word */

static const char *line(pr_detail kind, const pr_detail_facts *f) {
    static char out[80];
    memset(out, 'x', sizeof out);
    pr_detail_line(kind, f, out, sizeof out);
    return out;
}

static void test_detail_lines(void) {
    pr_detail_facts f = {.wifi_up = true, .link = "connection lost", .talker = "Chris", .channel = "family", .name = "Puck"};
    assert(strcmp(line(PR_DETAIL_NONE, &f), "") == 0);
    assert(strcmp(line(PR_DETAIL_LINK, &f), "connection lost") == 0);
    assert(strcmp(line(PR_DETAIL_PRESS_AGAIN, &f), "Press again once connected") == 0);
    assert(strcmp(line(PR_DETAIL_CLOSED, &f), PR_CLOSED_LINE) == 0);
    assert(strcmp(line(PR_DETAIL_CHANNEL, &f), "#family \xE2\x80\xA2 Puck") == 0);
    assert(strcmp(line(PR_DETAIL_TALKER, &f), "Chris") == 0);
    assert(strcmp(line(PR_DETAIL_TALKER_IS_TALKING, &f), "Chris is talking") == 0);
    f.wifi_up = false;
    assert(strcmp(line(PR_DETAIL_LINK, &f), "Wi-Fi...") == 0);
    f.talker = "";
    assert(strcmp(line(PR_DETAIL_TALKER_IS_TALKING, &f), "") == 0); /* nobody named: no line */
    f.channel = "";
    assert(strcmp(line(PR_DETAIL_CHANNEL, &f), "") == 0); /* not on a Channel yet, as while pairing: no line */
}

static void test_detail_line_is_cut_to_fit(void) {
    pr_detail_facts f = {.talker = "Christopher"};
    char out[8];
    pr_detail_line(PR_DETAIL_TALKER_IS_TALKING, &f, out, sizeof out);
    assert(strcmp(out, "Christo") == 0);
}

int main(void) {
    test_off_at_start_is_connecting();
    test_on_the_channel_shows_its_state();
    test_a_drop_keeps_the_screen_for_the_grace();
    test_back_within_the_grace();
    test_a_failed_rejoin_buys_no_more_grace();
    test_a_press_off_the_channel_is_not_connected();
    test_a_press_held_through_a_drop_is_not_a_press_off();
    test_a_press_during_the_grace_shows_at_once();
    test_closed_shows_closed_with_no_grace();
    test_closed_a_press_and_all();
    test_opened_again_goes_back_to_the_channel();
    test_the_clock_wraps();
    test_detail_lines();
    test_detail_line_is_cut_to_fit();
    puts("screen: all tests passed");
    return 0;
}
