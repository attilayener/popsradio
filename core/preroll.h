/* Pre-roll ring, protocol v0.1 (docs/protocol.md, "Pre-roll"): the Frames a Radio captures between
 * the button going down and `granted`. Plain C11, no allocation: the caller supplies the storage. */
#ifndef PR_PREROLL_H
#define PR_PREROLL_H

#include <stddef.h>
#include <stdint.h>

#include "frame.h"

#define PR_PREROLL_FRAMES 50 /* 1 second */

typedef struct {
    uint8_t *pcm; /* cap * PR_PCM16_BYTES bytes */
    size_t cap, first, count;
} pr_preroll;

void pr_preroll_init(pr_preroll *r, uint8_t *storage, size_t cap_frames);

/* Stores one Frame's audio (PR_PCM16_BYTES). When the ring is full the oldest Frame is dropped:
 * a press held longer than the ring before the grant keeps its most recent audio. */
void pr_preroll_push(pr_preroll *r, const uint8_t *pcm);

/* Removes and returns the oldest Frame's audio, or NULL when empty. The pointer is into the
 * storage and is good until the next push. */
const uint8_t *pr_preroll_pop(pr_preroll *r);

void pr_preroll_clear(pr_preroll *r);

#endif
