#include "preroll.h"

#include <string.h>

void pr_preroll_init(pr_preroll *r, uint8_t *storage, size_t cap_frames) {
    r->pcm = storage;
    r->cap = cap_frames;
    pr_preroll_clear(r);
}

void pr_preroll_push(pr_preroll *r, const uint8_t *pcm) {
    if (r->cap == 0) return;
    if (r->count == r->cap) {
        r->first = (r->first + 1) % r->cap;
        r->count--;
    }
    memcpy(r->pcm + ((r->first + r->count) % r->cap) * PR_PCM16_BYTES, pcm, PR_PCM16_BYTES);
    r->count++;
}

const uint8_t *pr_preroll_pop(pr_preroll *r) {
    if (r->count == 0) return NULL;
    const uint8_t *pcm = r->pcm + r->first * PR_PCM16_BYTES;
    r->first = (r->first + 1) % r->cap;
    r->count--;
    return pcm;
}

void pr_preroll_clear(pr_preroll *r) {
    r->first = 0;
    r->count = 0;
}
