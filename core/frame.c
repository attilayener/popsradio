#include "frame.h"

#include <string.h>

static void put16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v >> 8);
    p[1] = (uint8_t)v;
}

static uint16_t get16(const uint8_t *p) {
    return (uint16_t)((p[0] << 8) | p[1]);
}

size_t pr_encode(const pr_header *h, const uint8_t *payload, size_t len, uint8_t *out, size_t cap) {
    size_t total = PR_HEADER_BYTES + len;
    if (len > PR_MAX_FRAME_BYTES - PR_HEADER_BYTES || total > cap) return 0;
    out[0] = PR_VERSION;
    out[1] = h->codec;
    put16(out + 2, h->sender);
    put16(out + 4, h->spurt);
    put16(out + 6, h->seq);
    if (len) memcpy(out + PR_HEADER_BYTES, payload, len);
    return total;
}

int pr_decode(const uint8_t *in, size_t len, pr_header *h, const uint8_t **payload, size_t *payload_len) {
    if (len < PR_HEADER_BYTES || len > PR_MAX_FRAME_BYTES || in[0] != PR_VERSION) return -1;
    h->version = in[0];
    h->codec = in[1];
    h->sender = get16(in + 2);
    h->spurt = get16(in + 4);
    h->seq = get16(in + 6);
    *payload = in + PR_HEADER_BYTES;
    *payload_len = len - PR_HEADER_BYTES;
    return 0;
}
