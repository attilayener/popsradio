/* Host tests for core/closed: make -C core test */
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "closed.h"

static pr_closed g;

static void test_open_at_start(void) {
    pr_closed_init(&g);
    assert(!g.closed);
    assert(pr_closed_wait_left(&g, 5000) == 0);
    assert(!pr_closed_press_checks(&g, 5000));
}

static void test_no_check_before_retry_after(void) {
    pr_closed_init(&g);
    assert(pr_closed_closed(&g, 1000, 120000) == 120000);
    assert(g.closed);
    assert(pr_closed_wait_left(&g, 1000) == 120000);
    assert(pr_closed_wait_left(&g, 61000) == 60000);
    assert(pr_closed_wait_left(&g, 120999) == 1);
    assert(pr_closed_wait_left(&g, 121000) == 0);
    assert(pr_closed_wait_left(&g, 500000) == 0);
}

static void test_a_later_answer_never_shortens_it(void) {
    pr_closed_init(&g);
    pr_closed_closed(&g, 0, 300000);
    assert(pr_closed_closed(&g, 10000, PR_CLOSED_WAIT_MS) == 290000); /* a close carries no Retry-After */
    assert(pr_closed_wait_left(&g, 10000) == 290000);
    assert(pr_closed_closed(&g, 290000, 60000) == 60000); /* longer this time: it grows */
}

static void test_back_on_the_channel_after_a_200(void) {
    pr_closed_init(&g);
    pr_closed_closed(&g, 0, 60000);
    assert(pr_closed_wait_left(&g, 60000) == 0); /* it may check now */
    pr_closed_opened(&g);                        /* and the answer was a 200 */
    assert(!g.closed);
    assert(pr_closed_wait_left(&g, 60000) == 0);
    /* Closed again later starts afresh: the old wait is not carried over. */
    assert(pr_closed_closed(&g, 100000, 60000) == 60000);
}

static void test_retry_after(void) {
    assert(pr_closed_retry_ms(NULL) == PR_CLOSED_WAIT_MS); /* a close, or no header */
    assert(pr_closed_retry_ms("") == PR_CLOSED_WAIT_MS);
    assert(pr_closed_retry_ms("60") == 60000);
    assert(pr_closed_retry_ms(" 120 ") == 120000);
    assert(pr_closed_retry_ms("5") == PR_CLOSED_WAIT_MS);       /* never sooner than a minute */
    assert(pr_closed_retry_ms("soon") == PR_CLOSED_WAIT_MS);    /* nonsense */
    assert(pr_closed_retry_ms("12x") == PR_CLOSED_WAIT_MS);
    assert(pr_closed_retry_ms("Wed, 21 Oct 2026 07:28:00 GMT") == PR_CLOSED_WAIT_MS); /* a date: not read */
    assert(pr_closed_retry_ms("99999999999999999999") == PR_CLOSED_MAX_WAIT_MS);       /* no overflow */
}

static void test_close_reason(void) {
    assert(pr_closed_reason("closed", 6));
    assert(!pr_closed_reason("closed", 5));
    assert(!pr_closed_reason("archived", 8));
    assert(!pr_closed_reason("closedx", 7));
    assert(!pr_closed_reason("", 0));
    assert(!pr_closed_reason(NULL, 0));
}

static void test_a_press_checks_at_most_once_a_minute(void) {
    pr_closed_init(&g);
    pr_closed_closed(&g, 0, 60000);
    assert(!pr_closed_press_checks(&g, 30000)); /* never before Retry-After */
    assert(pr_closed_press_checks(&g, 60000));
    assert(!pr_closed_press_checks(&g, 61000)); /* at most once a minute */
    assert(!pr_closed_press_checks(&g, 119999));
    assert(pr_closed_press_checks(&g, 120000));
    pr_closed_opened(&g);
    assert(!pr_closed_press_checks(&g, 500000)); /* open: a press is just a press */
}

static void test_the_clock_wraps(void) {
    /* Milliseconds since boot in 32 bits wrap after 49 days. */
    pr_closed_init(&g);
    uint32_t now = 0xFFFFFFFFu - 1000;
    pr_closed_closed(&g, now, 60000);
    assert(pr_closed_wait_left(&g, now + 30000) == 30000);
    assert(pr_closed_wait_left(&g, now + 60000) == 0);
    assert(pr_closed_press_checks(&g, now + 60000));
}

static void test_the_line(void) {
    assert(strcmp(PR_CLOSED_LINE, "This Account isn't open just now. Ask its Owner.") == 0);
}

int main(void) {
    test_open_at_start();
    test_no_check_before_retry_after();
    test_a_later_answer_never_shortens_it();
    test_back_on_the_channel_after_a_200();
    test_retry_after();
    test_close_reason();
    test_a_press_checks_at_most_once_a_minute();
    test_the_clock_wraps();
    test_the_line();
    puts("closed: all tests passed");
    return 0;
}
