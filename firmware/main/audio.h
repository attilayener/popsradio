/* The board's microphone and speaker. Captured Frames go to session_send_pcm; heard Frames go
 * through the playout buffer (core/playout.c) and out of the speaker with the Radio sounds
 * (core/sounds.c). Every function is safe from any task and none waits on the hardware. */
#ifndef AUDIO_H
#define AUDIO_H

#include <stdbool.h>
#include <stdint.h>

#include "frame.h"
#include "sounds.h"

/* Call once, before session_start. A half that fails to start is logged and left out: the Radio
 * still runs without it. */
void audio_start(void);

/* While on, every 20 ms of microphone audio goes to session_send_pcm, and heard Frames are not
 * played, so the puck does not hear itself. */
void audio_capture(bool on);

/* One heard Frame: its header and PR_PCM16_BYTES of codec 0 audio, in the order it arrived. */
void audio_heard(const pr_header *h, const uint8_t *pcm);

/* The heard Turn is over: play out what is held. */
void audio_heard_end(void);

/* The speaker's volume, 0 to 100, and the microphone's gain, 0 to 37 dB. They start from the
 * Kconfig values. Setting one clamps it, applies it at once and keeps it across restarts. */
int audio_volume(void);
void audio_set_volume(int volume);
int audio_mic_gain(void);
void audio_set_mic_gain(int db);

/* The peak, 0 to 32767, of the last 20 ms: the microphone's while capturing, else the speaker's.
 * For a meter on the screen. */
int audio_level(void);

/* Plays over whatever is heard. PR_SOUND_ROGER waits until the heard Turn has played out. */
void audio_sound(pr_sound sound);

#endif
