/* Host tests for core/: make -C core test */
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "frame.h"
#include "ptt.h"

static uint8_t payload[640];
static uint8_t out[PR_MAX_FRAME_BYTES + 1];

static void test_frame_vectors(void) {
    /* The test vectors from docs/protocol.md, also checked by service/test/protocol.test.ts. */
    const pr_header a = {0, PR_CODEC_PCM16, 1, 0, 0};
    const uint8_t want_a[] = {0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00};
    assert(pr_encode(&a, NULL, 0, out, sizeof out) == 8);
    assert(memcmp(out, want_a, 8) == 0);

    memset(payload, 7, sizeof payload);
    const pr_header b = {0, PR_CODEC_PCM16, 3, 65535, 49};
    const uint8_t want_b[] = {0x01, 0x00, 0x00, 0x03, 0xff, 0xff, 0x00, 0x31};
    assert(pr_encode(&b, payload, sizeof payload, out, sizeof out) == 648);
    assert(memcmp(out, want_b, 8) == 0);
    assert(memcmp(out + 8, payload, sizeof payload) == 0);
}

static void test_frame_roundtrip(void) {
    const pr_header h = {0, PR_CODEC_PCM16, 3, 65535, 49};
    size_t n = pr_encode(&h, payload, sizeof payload, out, sizeof out);
    pr_header got;
    const uint8_t *p;
    size_t plen;
    assert(pr_decode(out, n, &got, &p, &plen) == 0);
    assert(got.version == 1 && got.codec == 0 && got.sender == 3 && got.spurt == 65535 && got.seq == 49);
    assert(plen == 640);
    assert(p == out + 8);
}

static void test_frame_rejects(void) {
    pr_header got;
    const uint8_t *p;
    size_t plen;
    memset(out, 0, sizeof out);
    out[0] = 1;
    assert(pr_decode(out, 7, &got, &p, &plen) == -1);
    assert(pr_decode(out, PR_MAX_FRAME_BYTES + 1, &got, &p, &plen) == -1);
    assert(pr_decode(out, 8, &got, &p, &plen) == 0); /* header only is valid */
    out[0] = 2;
    assert(pr_decode(out, 8, &got, &p, &plen) == -1);

    const pr_header h = {0, 0, 1, 0, 0};
    assert(pr_encode(&h, payload, sizeof payload, out, 647) == 0);             /* cap too small */
    static uint8_t big[PR_MAX_FRAME_BYTES];
    assert(pr_encode(&h, big, PR_MAX_FRAME_BYTES - 7, out, sizeof out) == 0);  /* over the max */
    assert(pr_encode(&h, big, PR_MAX_FRAME_BYTES - 8, out, sizeof out) == PR_MAX_FRAME_BYTES);
}

/* ---- ptt: each expected list is in the order the actions must happen; acts() also
 * checks that order is ascending by bit, because the firmware carries them out in bit order. */

static unsigned acts_(const unsigned *a, size_t n) {
    unsigned mask = 0, last = 0;
    for (size_t i = 0; i < n; i++) {
        assert(a[i] > last);
        last = a[i];
        mask |= a[i];
    }
    return mask;
}
#define ACTS(...) acts_((const unsigned[]){__VA_ARGS__}, sizeof((const unsigned[]){__VA_ARGS__}) / sizeof(unsigned))
#define NONE 0u
#define EV(p, e, want) assert(pr_ptt_event(&(p), PR_EV_##e) == (want))

static pr_ptt linked(void) {
    pr_ptt p;
    pr_ptt_init(&p);
    EV(p, LINK_UP, NONE);
    assert(p.state == PR_READY);
    return p;
}

static void test_ptt_normal_turn(void) {
    pr_ptt p = linked();
    EV(p, DOWN, ACTS(PR_ACT_SEND_FLOOR, PR_ACT_START_CAPTURE));
    assert(p.state == PR_REQUESTING);
    EV(p, GRANTED, ACTS(PR_ACT_FLUSH_PREROLL, PR_ACT_CHIRP));
    assert(p.state == PR_TALKING);
    EV(p, UP, ACTS(PR_ACT_STOP_CAPTURE, PR_ACT_SEND_END));
    assert(p.state == PR_READY);
}

static void test_ptt_quick_tap(void) {
    pr_ptt p = linked();
    pr_ptt_event(&p, PR_EV_DOWN);
    EV(p, UP, ACTS(PR_ACT_STOP_CAPTURE));
    assert(p.state == PR_REQUESTING);
    EV(p, GRANTED, ACTS(PR_ACT_FLUSH_PREROLL, PR_ACT_SEND_END));
    assert(p.state == PR_READY);
}

static void test_ptt_denied_while_held(void) {
    pr_ptt p = linked();
    pr_ptt_event(&p, PR_EV_DOWN);
    EV(p, DENIED, ACTS(PR_ACT_STOP_CAPTURE, PR_ACT_DISCARD_PREROLL, PR_ACT_BUSY));
    assert(p.state == PR_WAIT);
    EV(p, UP, NONE);
    assert(p.state == PR_READY);
}

static void test_ptt_denied_after_release(void) {
    pr_ptt p = linked();
    pr_ptt_event(&p, PR_EV_DOWN);
    pr_ptt_event(&p, PR_EV_UP);
    EV(p, DENIED, ACTS(PR_ACT_DISCARD_PREROLL, PR_ACT_BUSY));
    assert(p.state == PR_READY);
}

static void test_ptt_listen_then_roger(void) {
    pr_ptt p = linked();
    EV(p, OTHER_TALKING, NONE);
    assert(p.state == PR_LISTENING);
    EV(p, END_OTHER, ACTS(PR_ACT_ROGER));
    assert(p.state == PR_READY);
}

static void test_ptt_press_while_listening(void) {
    pr_ptt p = linked();
    pr_ptt_event(&p, PR_EV_OTHER_TALKING);
    EV(p, DOWN, ACTS(PR_ACT_SEND_FLOOR, PR_ACT_START_CAPTURE));
    EV(p, DENIED, ACTS(PR_ACT_STOP_CAPTURE, PR_ACT_DISCARD_PREROLL, PR_ACT_BUSY));
    assert(p.state == PR_WAIT);
    EV(p, UP, NONE);
    assert(p.state == PR_LISTENING);
}

static void test_ptt_no_roger_for_own_turn(void) {
    pr_ptt p = linked();
    pr_ptt_event(&p, PR_EV_DOWN);
    pr_ptt_event(&p, PR_EV_GRANTED);
    EV(p, END_MINE, ACTS(PR_ACT_STOP_CAPTURE));
    assert(p.state == PR_READY);
    EV(p, UP, NONE);
}

static void test_ptt_link_drops_mid_turn(void) {
    pr_ptt p = linked();
    pr_ptt_event(&p, PR_EV_DOWN);
    pr_ptt_event(&p, PR_EV_GRANTED);
    EV(p, LINK_DOWN, ACTS(PR_ACT_STOP_CAPTURE));
    assert(p.state == PR_NO_LINK);
}

static void test_ptt_link_drops_while_requesting(void) {
    pr_ptt p = linked();
    pr_ptt_event(&p, PR_EV_DOWN);
    EV(p, LINK_DOWN, ACTS(PR_ACT_STOP_CAPTURE, PR_ACT_DISCARD_PREROLL));
    assert(p.state == PR_NO_LINK);
}

static void test_ptt_press_without_link(void) {
    pr_ptt p;
    pr_ptt_init(&p);
    EV(p, DOWN, ACTS(PR_ACT_NO_LINK));
    assert(p.state == PR_NO_LINK);
}

static void test_ptt_other_ends_while_waiting(void) {
    pr_ptt p = linked();
    pr_ptt_event(&p, PR_EV_OTHER_TALKING);
    pr_ptt_event(&p, PR_EV_DOWN);
    pr_ptt_event(&p, PR_EV_DENIED);
    EV(p, END_OTHER, ACTS(PR_ACT_ROGER));
    assert(p.state == PR_WAIT);
    EV(p, UP, NONE);
    assert(p.state == PR_READY);
}

static void test_ptt_nonsense_ignored(void) {
    pr_ptt p = linked();
    EV(p, GRANTED, NONE);
    EV(p, UP, NONE);
    EV(p, END_MINE, NONE);
    assert(p.state == PR_READY);
}

int main(void) {
    test_frame_vectors();
    test_frame_roundtrip();
    test_frame_rejects();
    test_ptt_normal_turn();
    test_ptt_quick_tap();
    test_ptt_denied_while_held();
    test_ptt_denied_after_release();
    test_ptt_listen_then_roger();
    test_ptt_press_while_listening();
    test_ptt_no_roger_for_own_turn();
    test_ptt_link_drops_mid_turn();
    test_ptt_link_drops_while_requesting();
    test_ptt_press_without_link();
    test_ptt_other_ends_while_waiting();
    test_ptt_nonsense_ignored();
    puts("ok");
    return 0;
}
