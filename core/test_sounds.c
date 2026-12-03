/* Host tests for core/sounds: make -C core test */
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "sounds.h"

#define PEAK ((int)(PR_SOUND_GAIN * 32767)) /* 0.3 of full scale */
#define MS(ms) ((size_t)(ms) * PR_SOUND_RATE / 1000)

static int16_t buf[PR_SOUND_MAX_SAMPLES + 1], again[PR_SOUND_MAX_SAMPLES];

static size_t make(pr_sound s) {
    size_t n = pr_sound_make(s, buf, PR_SOUND_MAX_SAMPLES);
    assert(n == pr_sound_samples(s));
    return n;
}

static void test_lengths(void) {
    assert(make(PR_SOUND_CHIRP) == 960);
    assert(make(PR_SOUND_KERCHUNK) == 640);
    assert(make(PR_SOUND_BUSY) == 12000);
    assert(make(PR_SOUND_NO_LINK) == 5120);
    assert(make(PR_SOUND_ROGER) == 3680);
    assert(PR_SOUND_MAX_SAMPLES == 12000);
}

static void test_buffer_too_small(void) {
    /* Nothing is written, not even a partial sound, and nothing lands past the end of a buffer that fits. */
    buf[0] = 77;
    assert(pr_sound_make(PR_SOUND_CHIRP, buf, 959) == 0);
    assert(buf[0] == 77);
    buf[960] = 77;
    assert(pr_sound_make(PR_SOUND_CHIRP, buf, 960) == 960);
    assert(buf[960] == 77);
    assert(pr_sound_samples(PR_SOUND_COUNT) == 0);
    assert(pr_sound_make(PR_SOUND_COUNT, buf, PR_SOUND_MAX_SAMPLES) == 0);
}

static void test_silent_ends_and_peak(void) {
    for (int s = 0; s < PR_SOUND_COUNT; s++) {
        size_t n = make((pr_sound)s);
        int loudest = 0;
        assert(buf[0] == 0 && buf[n - 1] == 0);
        for (size_t i = 0; i < n; i++) {
            assert(abs(buf[i]) <= PEAK);
            if (abs(buf[i]) > loudest) loudest = abs(buf[i]);
        }
        /* It is a sound, not silence. Band-passed noise is quieter than a tone at the same gain. */
        assert(loudest > PEAK / 10);
    }
}

/* Sign changes in buf[from, from + n), stepping over samples that are exactly zero. */
static int crossings(size_t from, size_t n) {
    int count = 0, last = 0;
    for (size_t i = from; i < from + n; i++) {
        int sign = (buf[i] > 0) - (buf[i] < 0);
        if (sign && last && sign != last) count++;
        if (sign) last = sign;
    }
    return count;
}

/* A tone of hz lasting ms crosses zero twice a cycle. Allow two either way for the ends. */
static void assert_pitch(size_t from, int hz, int ms) {
    int want = 2 * hz * ms / 1000;
    int got = crossings(from, MS(ms));
    if (abs(got - want) > 2) {
        fprintf(stderr, "pitch: wanted about %d crossings for %d Hz, got %d\n", want, hz, got);
        abort();
    }
}

static void test_pitch(void) {
    make(PR_SOUND_CHIRP);
    assert_pitch(0, 1000, 60);
    make(PR_SOUND_BUSY);
    for (int i = 0; i < 3; i++) assert_pitch(MS(300) * (size_t)i, 425, 150);
    make(PR_SOUND_NO_LINK);
    for (int i = 0; i < 2; i++) assert_pitch(MS(200) * (size_t)i, 200, 120);
    make(PR_SOUND_ROGER);
    assert_pitch(0, 1200, 80);
}

static void assert_silent(size_t from, size_t to) {
    for (size_t i = from; i < to; i++) assert(buf[i] == 0);
}

static void test_gaps_are_silent(void) {
    /* The buffer starts dirty, so the gaps are silent because the sound wrote them. */
    memset(buf, 0x55, sizeof buf);
    make(PR_SOUND_BUSY);
    assert_silent(MS(150), MS(300));
    assert_silent(MS(450), MS(600));
    assert(buf[MS(75)] != 0 && buf[MS(375)] != 0 && buf[MS(675)] != 0);

    memset(buf, 0x55, sizeof buf);
    make(PR_SOUND_NO_LINK);
    assert_silent(MS(120), MS(200));
    assert(buf[MS(60)] != 0 && buf[MS(260)] != 0);
}

static void test_roger_tail_fades(void) {
    /* The squelch tail gets quieter: its last third is quieter than its first third. */
    make(PR_SOUND_ROGER);
    long head = 0, tail = 0;
    for (size_t i = 0; i < MS(50); i++) {
        head += abs(buf[MS(80) + i]);
        tail += abs(buf[MS(180) + i]);
    }
    assert(tail * 2 < head);
}

static void test_same_every_time(void) {
    for (int s = 0; s < PR_SOUND_COUNT; s++) {
        size_t n = make((pr_sound)s);
        memset(again, 0x55, sizeof again);
        assert(pr_sound_make((pr_sound)s, again, PR_SOUND_MAX_SAMPLES) == n);
        assert(memcmp(buf, again, n * sizeof buf[0]) == 0);
    }
}

int main(void) {
    test_lengths();
    test_buffer_too_small();
    test_silent_ends_and_peak();
    test_pitch();
    test_gaps_are_silent();
    test_roger_tail_fades();
    test_same_every_time();
    puts("ok");
    return 0;
}
