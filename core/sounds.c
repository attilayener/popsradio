#include "sounds.h"

#include <math.h>
#include <string.h>

#define MS(ms) ((size_t)(ms) * PR_SOUND_RATE / 1000)
#define TWO_PI 6.28318530717958647692f

#define CHIRP_SAMPLES MS(PR_CHIRP_MS)
#define KERCHUNK_SAMPLES MS(PR_KERCHUNK_MS)
#define BUSY_SAMPLES MS((PR_BUSY_TONES - 1) * PR_BUSY_EVERY_MS + PR_BUSY_MS)
#define NO_LINK_SAMPLES MS((PR_NO_LINK_BUZZES - 1) * PR_NO_LINK_EVERY_MS + PR_NO_LINK_MS)
#define ROGER_SAMPLES MS(PR_ROGER_MS + PR_ROGER_TAIL_MS)

/* Retuning a length must not outgrow the buffer size the callers were told. */
_Static_assert(CHIRP_SAMPLES <= PR_SOUND_MAX_SAMPLES, "chirp is longer than PR_SOUND_MAX_SAMPLES");
_Static_assert(KERCHUNK_SAMPLES <= PR_SOUND_MAX_SAMPLES, "kerchunk is longer than PR_SOUND_MAX_SAMPLES");
_Static_assert(BUSY_SAMPLES <= PR_SOUND_MAX_SAMPLES, "busy is longer than PR_SOUND_MAX_SAMPLES");
_Static_assert(NO_LINK_SAMPLES <= PR_SOUND_MAX_SAMPLES, "no-link is longer than PR_SOUND_MAX_SAMPLES");
_Static_assert(ROGER_SAMPLES <= PR_SOUND_MAX_SAMPLES, "roger is longer than PR_SOUND_MAX_SAMPLES");

/* Loudness of sample i of n, 0 to 1: a straight fade in, then flat with a straight fade out. The
 * first and last samples are silent. With fade_away the sound instead fades to silence over
 * everything after the fade in. */
static float envelope(size_t i, size_t n, int fade_away) {
    const float ramp = (float)MS(PR_SOUND_FADE_MS);
    float in = (float)i / ramp;
    float out = (float)(n - 1 - i) / (fade_away ? (float)(n - 1) - ramp : ramp);
    float e = in < out ? in : out;
    return e < 1 ? e : 1;
}

/* x is -1 to 1. Rounds towards zero, so a sample never passes PR_SOUND_GAIN of full scale. */
static int16_t sample(float x, size_t i, size_t n, int fade_away) {
    return (int16_t)(x * envelope(i, n, fade_away) * PR_SOUND_GAIN * 32767.0f);
}

static void tone(int16_t *out, size_t n, int hz, int square) {
    for (size_t i = 0; i < n; i++) {
        size_t phase = i * (size_t)hz % PR_SOUND_RATE; /* where in the cycle, in 1/PR_SOUND_RATE of a turn */
        float x = square ? (phase < PR_SOUND_RATE / 2 ? 1.0f : -1.0f)
                         : sinf(TWO_PI * (float)phase / PR_SOUND_RATE);
        out[i] = sample(x, i, n, 0);
    }
}

/* White noise through a band-pass at hz. The generator starts from the same seed every time, so
 * the samples are the same on every run. */
static void noise(int16_t *out, size_t n, int hz, int fade_away) {
    /* The band-pass biquad that Web Audio uses (peak gain 1 at hz), so it matches sounds.js. */
    const float w = TWO_PI * (float)hz / PR_SOUND_RATE;
    const float alpha = sinf(w) / (2 * PR_SOUND_NOISE_Q);
    const float b0 = alpha / (1 + alpha), a1 = -2 * cosf(w) / (1 + alpha), a2 = (1 - alpha) / (1 + alpha);
    float x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    uint32_t seed = 0x504f5053; /* any value but 0 */

    for (size_t i = 0; i < n; i++) {
        seed ^= seed << 13; /* xorshift32 */
        seed ^= seed >> 17;
        seed ^= seed << 5;
        float x = (float)seed / 2147483648.0f - 1.0f; /* -1 to 1 */
        float y = b0 * (x - x2) - a1 * y1 - a2 * y2;
        x2 = x1, x1 = x, y2 = y1, y1 = y;
        /* The filter can ring past 1 for a sample or two. */
        out[i] = sample(y > 1 ? 1 : y < -1 ? -1 : y, i, n, fade_away);
    }
}

size_t pr_sound_samples(pr_sound s) {
    switch (s) {
    case PR_SOUND_CHIRP: return CHIRP_SAMPLES;
    case PR_SOUND_KERCHUNK: return KERCHUNK_SAMPLES;
    case PR_SOUND_BUSY: return BUSY_SAMPLES;
    case PR_SOUND_NO_LINK: return NO_LINK_SAMPLES;
    case PR_SOUND_ROGER: return ROGER_SAMPLES;
    default: return 0;
    }
}

size_t pr_sound_make(pr_sound s, int16_t *out, size_t cap) {
    size_t n = pr_sound_samples(s);
    if (n == 0 || n > cap) return 0;
    memset(out, 0, n * sizeof out[0]); /* the gaps between tones */
    switch (s) {
    case PR_SOUND_CHIRP:
        tone(out, n, PR_CHIRP_HZ, 0);
        break;
    case PR_SOUND_KERCHUNK:
        noise(out, n, PR_KERCHUNK_HZ, 0);
        break;
    case PR_SOUND_BUSY:
        for (int i = 0; i < PR_BUSY_TONES; i++)
            tone(out + MS(i * PR_BUSY_EVERY_MS), MS(PR_BUSY_MS), PR_BUSY_HZ, 0);
        break;
    case PR_SOUND_NO_LINK:
        for (int i = 0; i < PR_NO_LINK_BUZZES; i++)
            tone(out + MS(i * PR_NO_LINK_EVERY_MS), MS(PR_NO_LINK_MS), PR_NO_LINK_HZ, 1);
        break;
    case PR_SOUND_ROGER:
        tone(out, MS(PR_ROGER_MS), PR_ROGER_HZ, 0);
        noise(out + MS(PR_ROGER_MS), MS(PR_ROGER_TAIL_MS), PR_ROGER_TAIL_HZ, 1);
        break;
    default:
        break;
    }
    return n;
}
