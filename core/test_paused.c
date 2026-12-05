#include <assert.h>
#include <stdio.h>

#include "paused.h"

int main(void) {
    pr_paused p;
    pr_paused_init(&p);
    assert(!pr_paused_active(&p, 1000));

    /* A paused message sets the pause, and the Radio clears it at resumes by itself. */
    pr_paused_set(&p, true, 2000);
    assert(pr_paused_active(&p, 1999));
    assert(p.resumes_ms == 2000);
    assert(!pr_paused_active(&p, 2000));
    assert(!p.on && p.resumes_ms == 0);

    /* on:false clears it early. */
    pr_paused_set(&p, true, 5000);
    pr_paused_set(&p, false, 0);
    assert(!pr_paused_active(&p, 1000));

    /* The /transcribe 429 sets the same state; other statuses do not. */
    assert(pr_paused_on_429(&p, 429, 9000));
    assert(pr_paused_active(&p, 8999));
    assert(!pr_paused_active(&p, 9000));

    pr_paused_init(&p);
    assert(!pr_paused_on_429(&p, 409, 9000));
    assert(!pr_paused_on_429(&p, 429, 0));
    assert(!pr_paused_active(&p, 1000));

    puts("paused ok");
    return 0;
}
