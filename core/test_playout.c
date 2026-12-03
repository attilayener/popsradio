/* Host tests for core/playout: make -C core test */
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "playout.h"

#define LIMIT 10

static pr_playout_slot storage[LIMIT];
static pr_playout p;
static uint8_t out[PR_PCM16_BYTES];

/* A Frame is filled with the byte seq + 1, so no Frame in these tests looks like silence. */
static void push_from(uint16_t sender, uint16_t spurt, uint16_t seq) {
    const pr_header h = {PR_VERSION, PR_CODEC_PCM16, sender, spurt, seq};
    uint8_t pcm[PR_PCM16_BYTES];
    memset(pcm, seq + 1, sizeof pcm);
    pr_playout_push(&p, &h, pcm);
}

static void push(uint16_t seq) { push_from(1, 0, seq); }

static int all(uint8_t v) {
    for (size_t i = 0; i < sizeof out; i++)
        if (out[i] != v) return 0;
    return 1;
}

/* One ask that must give `state`. `fill` is the byte the audio is made of: 0 is silence. */
static void ask(pr_playout_state state, uint8_t fill) {
    memset(out, 0xee, sizeof out);
    assert(pr_playout_ask(&p, out) == state);
    assert(all(fill));
}

static void silence(void) { ask(PR_PLAYOUT_PLAYING, 0); }
static void plays(uint16_t seq) { ask(PR_PLAYOUT_PLAYING, (uint8_t)(seq + 1)); }

static void start(void) { pr_playout_init(&p, storage, LIMIT); }

static void test_idle_is_silence(void) {
    start();
    ask(PR_PLAYOUT_IDLE, 0);
    pr_playout_end(&p); /* no Turn to end */
    ask(PR_PLAYOUT_IDLE, 0);
}

static void test_on_time_frames_play_in_order_after_the_wait(void) {
    start();
    push(0);
    silence(); /* asks 1 to 3 after the first Frame arrived */
    push(1);
    silence();
    push(2);
    silence();
    push(3);
    plays(0); /* the fourth ask: 80 ms */
    for (uint16_t seq = 4; seq < 20; seq++) {
        push(seq);
        plays(seq - 3);
    }
    assert(p.dropped == 0);
}

static void test_missing_seq_is_one_frame_of_silence(void) {
    start();
    push(0);
    push(1);
    push(3); /* 2 was lost */
    push(4);
    silence();
    silence();
    silence();
    plays(0);
    plays(1);
    silence(); /* where 2 would have been */
    plays(3);
    plays(4);
    /* Five asks for seq 0 to 4: the Turn kept its length. */
    pr_playout_end(&p);
    ask(PR_PLAYOUT_FINISHED, 0);
}

static void test_running_dry_gives_silence_then_carries_on(void) {
    start();
    push(0);
    push(1);
    silence();
    silence();
    silence();
    plays(0);
    plays(1);
    silence(); /* dry: the network stalled */
    silence();
    push(2);
    plays(2); /* no new wait in the middle of a Turn */
    push(3);
    plays(3);
}

static void test_burst_over_the_limit_drops_the_oldest(void) {
    start();
    push(0);
    silence();
    silence();
    silence();
    plays(0);
    silence(); /* a stall */
    for (uint16_t seq = 1; seq <= LIMIT; seq++) push(seq); /* fills the buffer: nothing dropped */
    assert(p.dropped == 0);
    push(LIMIT + 1); /* one over the limit */
    assert(p.dropped == LIMIT + 1 - PR_PLAYOUT_WAIT_FRAMES);
    /* It holds the newest 80 ms, and plays them with no silence for the dropped ones. */
    for (uint16_t seq = LIMIT + 2 - PR_PLAYOUT_WAIT_FRAMES; seq <= LIMIT + 1; seq++) plays(seq);
    silence(); /* dry again */
    assert(p.dropped == LIMIT + 1 - PR_PLAYOUT_WAIT_FRAMES);
}

static void test_change_of_sender_or_spurt_starts_a_new_turn(void) {
    start();
    push_from(1, 0, 0);
    push_from(1, 0, 1);
    silence();
    silence();
    silence();
    plays(0);

    push_from(1, 1, 0); /* the same sender's next spurt */
    silence();          /* a fresh 80 ms wait; the old Turn's seq 1 is cut off */
    silence();
    silence();
    plays(0);

    push_from(2, 1, 0); /* another sender, same spurt number */
    push_from(2, 1, 1);
    silence();
    silence();
    silence();
    plays(0);
    plays(1);
}

static void test_turn_starting_partway_plays_from_first_seq_heard(void) {
    start();
    push(7);
    push(8);
    silence();
    silence();
    silence();
    plays(7); /* no silence for seq 0 to 6 */
    plays(8);
}

static void test_ended_turn_plays_out_then_reports_finished(void) {
    start();
    push(0);
    push(1);
    push(2);
    silence();
    silence();
    silence();
    plays(0);
    pr_playout_end(&p);
    plays(1); /* what it holds still plays */
    plays(2);
    ask(PR_PLAYOUT_FINISHED, 0);
    ask(PR_PLAYOUT_IDLE, 0); /* finished is given once */

    /* A Turn ended inside its wait still waits, plays and finishes. */
    push_from(1, 1, 0);
    pr_playout_end(&p);
    silence();
    silence();
    silence();
    plays(0);
    ask(PR_PLAYOUT_FINISHED, 0);

    /* After a finished Turn, the same sender and spurt count as a new Turn. */
    push_from(1, 1, 5);
    silence();
    silence();
    silence();
    plays(5);
}

static void test_seq_already_gone_by_is_ignored(void) {
    start();
    push(0);
    push(1);
    push(1); /* a repeat */
    push(0); /* behind */
    silence();
    silence();
    silence();
    plays(0);
    plays(1);
    silence(); /* dry: the repeats were not kept */
    assert(p.dropped == 0);
}

int main(void) {
    test_idle_is_silence();
    test_on_time_frames_play_in_order_after_the_wait();
    test_missing_seq_is_one_frame_of_silence();
    test_running_dry_gives_silence_then_carries_on();
    test_burst_over_the_limit_drops_the_oldest();
    test_change_of_sender_or_spurt_starts_a_new_turn();
    test_turn_starting_partway_plays_from_first_seq_heard();
    test_ended_turn_plays_out_then_reports_finished();
    test_seq_already_gone_by_is_ignored();
    puts("playout: all tests passed");
    return 0;
}
