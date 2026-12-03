/* Playout buffer, protocol v0.1 (docs/protocol.md, "Audio frames" and "What clients show and
 * play"): the piece between heard Frames arriving and audio going to the speaker. Plain C11, no
 * allocation: the caller supplies the storage. It keeps no clock: one ask is one 20 ms step. */
#ifndef PR_PLAYOUT_H
#define PR_PLAYOUT_H

#include <stddef.h>
#include <stdint.h>

#include "frame.h"

/* Playback of a Turn starts this many asks after its first Frame arrived: 80 ms. A starting
 * value for Wi-Fi, to be changed from measurements. */
#define PR_PLAYOUT_WAIT_FRAMES 4

typedef struct {
    uint16_t seq;
    uint8_t pcm[PR_PCM16_BYTES];
} pr_playout_slot;

typedef enum {
    PR_PLAYOUT_IDLE,     /* no Turn: out is silence */
    PR_PLAYOUT_PLAYING,  /* in a Turn: out is a Frame's audio, or silence while waiting, for a
                            missing seq, or when the buffer has run dry */
    PR_PLAYOUT_FINISHED, /* given once: the ended Turn has played out, and out is silence. The
                            roger beep goes here */
} pr_playout_state;

typedef struct {
    pr_playout_slot *slots;
    size_t limit, first, count;
    uint16_t sender, spurt;
    uint16_t next_in;  /* the lowest seq push will still take */
    uint16_t next_out; /* the seq the next ask plays */
    uint8_t wait;      /* asks left before playback starts */
    uint8_t active, ended;
    uint32_t dropped;  /* Frames dropped by bursts over the limit, since init */
} pr_playout;

/* limit_frames is both the size of the storage and the most Frames the buffer holds. */
void pr_playout_init(pr_playout *p, pr_playout_slot *storage, size_t limit_frames);

/* Takes one heard Frame: its header and PR_PCM16_BYTES of codec 0 audio. The caller passes
 * Frames in the order they arrived, which the service guarantees is seq order.
 *
 * A Turn starts with the first Frame when no Turn is on, or when sender or spurt changes. A
 * change cuts off whatever the old Turn still held, with no PR_PLAYOUT_FINISHED for it.
 * A Frame that would go over the limit drops the oldest Frames first, so that the buffer is
 * back to holding PR_PLAYOUT_WAIT_FRAMES, and adds them to p->dropped.
 * A Frame whose seq has already gone by is ignored. */
void pr_playout_push(pr_playout *p, const pr_header *h, const uint8_t *pcm);

/* The caller heard `end` for the Turn. The buffer plays out what it holds, then one ask gives
 * PR_PLAYOUT_FINISHED. Does nothing when no Turn is on, so a Turn that ended before any Frame
 * was heard gives no PR_PLAYOUT_FINISHED. */
void pr_playout_end(pr_playout *p);

/* Call once every 20 ms. Always fills out with PR_PCM16_BYTES: the next Frame's audio or silence. */
pr_playout_state pr_playout_ask(pr_playout *p, uint8_t *out);

#endif
