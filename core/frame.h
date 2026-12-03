/* Audio frame header, protocol v0.1 (docs/protocol.md). Plain C11, no allocation, no OS calls. */
#ifndef PR_FRAME_H
#define PR_FRAME_H

#include <stddef.h>
#include <stdint.h>

#define PR_VERSION 1
#define PR_CODEC_PCM16 0 /* TEMPORARY(hack-day): raw PCM until Opus (codec 1) in v0.2 */
#define PR_CODEC_OPUS 1
#define PR_HEADER_BYTES 8
#define PR_PCM16_SAMPLES 320 /* codec 0: 20 ms of 16 kHz mono */
#define PR_PCM16_BYTES 640
#define PR_MAX_FRAME_BYTES 1500

typedef struct {
    uint8_t version, codec;
    uint16_t sender, spurt, seq;
} pr_header;

/* Writes header + payload into out. Returns bytes written, or 0 if the frame
   would exceed cap or PR_MAX_FRAME_BYTES. h->version is ignored; PR_VERSION is written. */
size_t pr_encode(const pr_header *h, const uint8_t *payload, size_t len, uint8_t *out, size_t cap);

/* Returns 0 and fills h, *payload (points into in) and *payload_len; -1 for a
   short, oversize or wrong-version frame. */
int pr_decode(const uint8_t *in, size_t len, pr_header *h, const uint8_t **payload, size_t *payload_len);

#endif
