/* Host tests for core/: make -C core test */
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "frame.h"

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

int main(void) {
    test_frame_vectors();
    test_frame_roundtrip();
    test_frame_rejects();
    puts("ok");
    return 0;
}
