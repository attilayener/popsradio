#include "paused.h"

void pr_paused_init(pr_paused *p) {
    p->on = false;
    p->resumes_ms = 0;
}

void pr_paused_set(pr_paused *p, bool on, int64_t resumes_ms) {
    p->on = on && resumes_ms > 0;
    p->resumes_ms = p->on ? resumes_ms : 0;
}

bool pr_paused_active(pr_paused *p, int64_t now_ms) {
    if (p->on && now_ms >= p->resumes_ms) pr_paused_set(p, false, 0);
    return p->on;
}

bool pr_paused_on_429(pr_paused *p, int status, int64_t resumes_ms) {
    if (status != 429 || resumes_ms <= 0) return false;
    pr_paused_set(p, true, resumes_ms);
    return true;
}
