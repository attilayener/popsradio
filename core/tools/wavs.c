/* Writes the five Radio sounds as WAV files, so a person can listen to them: make -C core wavs */
#include <stdio.h>

#include "sounds.h"

static int16_t pcm[PR_SOUND_MAX_SAMPLES];

static void le(FILE *f, uint32_t v, int bytes) {
    for (int i = 0; i < bytes; i++) fputc((int)(v >> (8 * i) & 0xff), f);
}

int main(int argc, char **argv) {
    static const char *const names[PR_SOUND_COUNT] = {"chirp", "kerchunk", "busy", "no-link", "roger"};
    const char *dir = argc > 1 ? argv[1] : ".";

    for (int s = 0; s < PR_SOUND_COUNT; s++) {
        char path[512];
        uint32_t bytes = (uint32_t)pr_sound_make((pr_sound)s, pcm, PR_SOUND_MAX_SAMPLES) * 2;
        snprintf(path, sizeof path, "%s/%s.wav", dir, names[s]);
        FILE *f = fopen(path, "wb");
        if (!f) {
            perror(path);
            return 1;
        }
        fputs("RIFF", f), le(f, 36 + bytes, 4), fputs("WAVEfmt ", f);
        le(f, 16, 4), le(f, 1, 2), le(f, 1, 2); /* 16-byte format block, PCM, mono */
        le(f, PR_SOUND_RATE, 4), le(f, PR_SOUND_RATE * 2, 4), le(f, 2, 2), le(f, 16, 2);
        fputs("data", f), le(f, bytes, 4);
        for (uint32_t i = 0; i < bytes / 2; i++) le(f, (uint16_t)pcm[i], 2);
        if (fclose(f) != 0) {
            perror(path);
            return 1;
        }
        printf("%s  %u bytes\n", path, 44 + bytes);
    }
    return 0;
}
