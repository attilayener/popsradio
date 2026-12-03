/* The five Radio sounds, protocol v0.1 (docs/protocol.md, "What clients show and play"), made in
 * code as 16 kHz mono signed 16-bit samples: the same form as codec 0 audio. The values follow
 * service/public/sounds.js, so the ESP32 Radio sounds like the browser.
 * Plain C11, no allocation: the caller supplies the buffer. */
#ifndef PR_SOUNDS_H
#define PR_SOUNDS_H

#include <stddef.h>
#include <stdint.h>

/* First guesses, to be tuned by ear on the real speaker. Keep service/public/sounds.js in step. */
#define PR_SOUND_GAIN 0.3f     /* peak of every sound, as a part of full scale */
#define PR_SOUND_FADE_MS 5     /* fade in and out on every tone, so nothing clicks */
#define PR_SOUND_NOISE_Q 1.5f  /* band-pass Q for the noise: higher is narrower and more pitched */

#define PR_CHIRP_HZ 1000 /* chirp: one sine */
#define PR_CHIRP_MS 60

#define PR_KERCHUNK_HZ 1500 /* kerchunk: one burst of noise, band-passed here */
#define PR_KERCHUNK_MS 40

#define PR_BUSY_HZ 425 /* busy: sines, each starting PR_BUSY_EVERY_MS after the one before */
#define PR_BUSY_MS 150
#define PR_BUSY_EVERY_MS 300
#define PR_BUSY_TONES 3

#define PR_NO_LINK_HZ 200 /* no-link: square waves, each starting PR_NO_LINK_EVERY_MS after the one before */
#define PR_NO_LINK_MS 120
#define PR_NO_LINK_EVERY_MS 200
#define PR_NO_LINK_BUZZES 2

#define PR_ROGER_HZ 1200 /* roger: a sine beep, then a squelch tail of noise fading to silence */
#define PR_ROGER_MS 80
#define PR_ROGER_TAIL_HZ 2000
#define PR_ROGER_TAIL_MS 150

#define PR_SOUND_RATE 16000
#define PR_SOUND_MAX_SAMPLES 12000 /* the longest sound (busy): a buffer this big holds any of them */

typedef enum {
    PR_SOUND_CHIRP,    /* `granted` */
    PR_SOUND_KERCHUNK, /* first Frame of someone else's Turn */
    PR_SOUND_BUSY,     /* `denied` */
    PR_SOUND_NO_LINK,  /* button down with no connection */
    PR_SOUND_ROGER,    /* `end` of someone else's Turn */
    PR_SOUND_COUNT
} pr_sound;

/* The sound's length in samples, or 0 for a value that is not a sound. */
size_t pr_sound_samples(pr_sound s);

/* Writes the whole sound into out and returns its length in samples. Returns 0 and writes nothing
 * when cap (in samples) is too small. The samples are the same on every call. */
size_t pr_sound_make(pr_sound s, int16_t *out, size_t cap);

#endif
