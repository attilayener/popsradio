#include "playout.h"

#include <string.h>

void pr_playout_init(pr_playout *p, pr_playout_slot *storage, size_t limit_frames) {
    memset(p, 0, sizeof *p);
    p->slots = storage;
    p->limit = limit_frames;
}

void pr_playout_push(pr_playout *p, const pr_header *h, const uint8_t *pcm) {
    if (p->limit == 0) return;
    if (!p->active || h->sender != p->sender || h->spurt != p->spurt) {
        p->active = 1;
        p->ended = 0;
        p->sender = h->sender;
        p->spurt = h->spurt;
        p->first = p->count = 0;
        p->wait = PR_PLAYOUT_WAIT_FRAMES;
        p->next_in = p->next_out = h->seq;
    }
    /* Frames arrive in seq order, so the ring stays sorted as long as nothing behind next_in gets
     * in. The signed difference keeps this right across a seq wrap. */
    if ((int16_t)(h->seq - p->next_in) < 0) return;

    size_t drop = 0;
    if (p->count == p->limit) {
        size_t keep = PR_PLAYOUT_WAIT_FRAMES - 1 < p->limit - 1 ? PR_PLAYOUT_WAIT_FRAMES - 1 : p->limit - 1;
        drop = p->count - keep;
        p->first = (p->first + drop) % p->limit;
        p->count = keep;
        p->dropped += (uint32_t)drop;
    }
    pr_playout_slot *s = &p->slots[(p->first + p->count) % p->limit];
    s->seq = h->seq;
    memcpy(s->pcm, pcm, PR_PCM16_BYTES);
    p->count++;
    p->next_in = (uint16_t)(h->seq + 1);
    /* After a drop, play from the oldest Frame still held, with no silence for the dropped ones. */
    if (drop) p->next_out = p->slots[p->first].seq;
}

void pr_playout_end(pr_playout *p) {
    if (p->active) p->ended = 1;
}

pr_playout_state pr_playout_ask(pr_playout *p, uint8_t *out) {
    memset(out, 0, PR_PCM16_BYTES);
    if (!p->active) return PR_PLAYOUT_IDLE;
    if (p->wait > 0 && --p->wait > 0) return PR_PLAYOUT_PLAYING;
    if (p->count == 0) {
        if (!p->ended) return PR_PLAYOUT_PLAYING; /* dry: the Turn carries on from next_out */
        p->active = 0;
        return PR_PLAYOUT_FINISHED;
    }
    const pr_playout_slot *s = &p->slots[p->first];
    if (s->seq == p->next_out) {
        memcpy(out, s->pcm, PR_PCM16_BYTES);
        p->first = (p->first + 1) % p->limit;
        p->count--;
    } /* else that seq is missing: silence in its place */
    p->next_out++;
    return PR_PLAYOUT_PLAYING;
}
