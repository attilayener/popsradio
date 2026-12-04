/* Two tasks, both paced by the codec's own clock: capture blocks on the microphone for 20 ms at a
 * time, and the player blocks on the speaker. One lock covers the playout buffer and the sound
 * being played, which the session task writes and the player reads. */
#include "audio.h"

#include <math.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

#include "bsp/esp-bsp.h"
#include "esp_codec_dev.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"

#include "playout.h"
#include "session.h"

#define PLAYOUT_FRAMES 50 /* 1 second: a burst bigger than this drops its oldest Frames */

static const char *TAG = "audio";

static esp_codec_dev_handle_t s_speaker, s_mic;
static atomic_bool s_capturing;

static SemaphoreHandle_t s_lock;
static pr_playout s_playout;

/* ---- volume and gain, tuned on the puck and kept in NVS */

static atomic_int s_volume = CONFIG_PR_SPEAKER_VOLUME, s_mic_gain = CONFIG_PR_MIC_GAIN_DB;

static int clamp(int v, int lo, int hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

/* The lowest the buttons go. Under these the puck is as good as silent or deaf, and nobody can
 * tell why: volume 40 was already too quiet to hear on the puck's speaker. */
#define VOLUME_MIN 50
#define MIC_GAIN_MIN 18

static void levels_load(void) {
    static bool loaded;
    if (loaded) return;
    loaded = true;
    nvs_handle_t nvs;
    if (nvs_open("radio", NVS_READONLY, &nvs) != ESP_OK) return; /* nothing kept yet */
    int32_t v;
    /* Clamped, so a value kept before there was a floor can't leave the puck silent. */
    if (nvs_get_i32(nvs, "volume", &v) == ESP_OK) atomic_store(&s_volume, clamp((int)v, VOLUME_MIN, 100));
    if (nvs_get_i32(nvs, "mic_gain", &v) == ESP_OK) atomic_store(&s_mic_gain, clamp((int)v, MIC_GAIN_MIN, 37));
    nvs_close(nvs);
}

static void level_keep(const char *key, int value) {
    nvs_handle_t nvs;
    if (nvs_open("radio", NVS_READWRITE, &nvs) != ESP_OK) return;
    nvs_set_i32(nvs, key, value);
    nvs_commit(nvs);
    nvs_close(nvs);
}

int audio_volume(void) {
    levels_load();
    return atomic_load(&s_volume);
}

int audio_mic_gain(void) {
    levels_load();
    return atomic_load(&s_mic_gain);
}

void audio_set_volume(int volume) {
    volume = clamp(volume, VOLUME_MIN, 100);
    atomic_store(&s_volume, volume);
    if (s_speaker) esp_codec_dev_set_out_vol(s_speaker, volume);
    level_keep("volume", volume);
    ESP_LOGI(TAG, "speaker volume %d", volume);
}

void audio_set_mic_gain(int db) {
    db = clamp(db, MIC_GAIN_MIN, 37);
    atomic_store(&s_mic_gain, db);
    if (s_mic) esp_codec_dev_set_in_gain(s_mic, db);
    level_keep("mic_gain", db);
    ESP_LOGI(TAG, "microphone gain %d dB", db);
}
static struct {
    const int16_t *pcm;
    size_t samples;
} s_sounds[PR_SOUND_COUNT];
static const int16_t *s_sound; /* what is left of the sound being played */
static size_t s_sound_left;
static bool s_roger_due;

/* One heard Turn, counted in 20 ms steps of the player. */
static struct {
    uint16_t sender, spurt;
    unsigned in, played, lost, dry;
    uint32_t dropped_before;
} s_turn;

static void sound_begin(pr_sound sound) {
    s_sound = s_sounds[sound].pcm;
    s_sound_left = s_sound ? s_sounds[sound].samples : 0;
}

void audio_capture(bool on) {
    atomic_store(&s_capturing, on);
}

void audio_heard(const pr_header *h, const uint8_t *pcm) {
    if (!s_lock) return;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (!s_playout.active || s_playout.sender != h->sender || s_playout.spurt != h->spurt) {
        memset(&s_turn, 0, sizeof s_turn);
        s_turn.sender = h->sender;
        s_turn.spurt = h->spurt;
        s_turn.dropped_before = s_playout.dropped;
        s_roger_due = false;
    }
    s_turn.in++;
    pr_playout_push(&s_playout, h, pcm);
    xSemaphoreGive(s_lock);
}

void audio_heard_end(void) {
    if (!s_lock) return;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    pr_playout_end(&s_playout);
    xSemaphoreGive(s_lock);
}

void audio_sound(pr_sound sound) {
    if (!s_lock) return;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (sound == PR_SOUND_ROGER && s_playout.active) s_roger_due = true;
    else sound_begin(sound);
    xSemaphoreGive(s_lock);
}

/* The next 20 ms for the speaker. Returns true when a heard Turn has just finished playing, with
 * its counts in *done. */
static bool next_frame(int16_t *out, typeof(s_turn) *done) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    /* pr_playout_ask does not say whether it gave a Frame or silence, so read it off the buffer. */
    bool waiting = s_playout.wait > 1;
    size_t held = s_playout.count;
    pr_playout_state state = pr_playout_ask(&s_playout, (uint8_t *)out);
    if (state == PR_PLAYOUT_PLAYING && !waiting) {
        if (held == 0) s_turn.dry++;
        else if (s_playout.count == held) s_turn.lost++;
        else s_turn.played++;
    }
    bool finished = state == PR_PLAYOUT_FINISHED;
    if (finished) {
        *done = s_turn;
        done->dropped_before = s_playout.dropped - s_turn.dropped_before;
        if (s_roger_due) sound_begin(PR_SOUND_ROGER);
        s_roger_due = false;
    }
    if (atomic_load(&s_capturing)) memset(out, 0, PR_PCM16_BYTES);
    size_t n = s_sound_left < PR_PCM16_SAMPLES ? s_sound_left : PR_PCM16_SAMPLES;
    for (size_t i = 0; i < n; i++) {
        int v = out[i] + s_sound[i];
        out[i] = (int16_t)(v > INT16_MAX ? INT16_MAX : v < INT16_MIN ? INT16_MIN : v);
    }
    s_sound += n;
    s_sound_left -= n;
    xSemaphoreGive(s_lock);
    return finished;
}

static atomic_int s_level;

int audio_level(void) {
    return atomic_load(&s_level);
}

static int peak_of(const int16_t *samples) {
    int peak = 0;
    for (int i = 0; i < PR_PCM16_SAMPLES; i++) {
        int v = samples[i] < 0 ? -samples[i] : samples[i];
        if (v > peak) peak = v;
    }
    return peak;
}

static void player_task(void *arg) {
    static int16_t out[PR_PCM16_SAMPLES];
    typeof(s_turn) done;
    for (;;) {
        if (next_frame(out, &done)) {
            ESP_LOGI(TAG, "played Turn from %u, spurt %u: %u Frames in, %u played, %u lost (silence), %u steps dry, %u dropped in bursts",
                     done.sender, done.spurt, done.in, done.played, done.lost, done.dry, (unsigned)done.dropped_before);
        }
        if (!atomic_load(&s_capturing)) atomic_store(&s_level, peak_of(out));
        if (esp_codec_dev_write(s_speaker, out, sizeof out) != ESP_CODEC_DEV_OK) {
            ESP_LOGE(TAG, "the speaker refused a Frame");
            vTaskDelay(pdMS_TO_TICKS(20));
        }
    }
}

/* Reads all the time, so a press never starts with stale audio from the codec's buffers. */
static void capture_task(void *arg) {
    static int16_t in[PR_PCM16_SAMPLES];
    for (;;) {
        if (esp_codec_dev_read(s_mic, in, sizeof in) != ESP_CODEC_DEV_OK) {
            ESP_LOGE(TAG, "the microphone gave no Frame");
            vTaskDelay(pdMS_TO_TICKS(20));
        } else if (atomic_load(&s_capturing)) {
            atomic_store(&s_level, peak_of(in));
            session_send_pcm(in, PR_PCM16_SAMPLES);
        }
    }
}

#if CONFIG_PR_AUDIO_SELFTEST
/* Reads `frames` Frames from the microphone and gives their level. Levels only: nothing captured
 * here is kept or sent. */
static int mic_level(int frames, int *peak, int *loudest_frame) {
    static int16_t in[PR_PCM16_SAMPLES];
    double squares = 0;
    *peak = *loudest_frame = 0;
    for (int frame = 0; frame < frames; frame++) {
        double frame_squares = 0;
        if (esp_codec_dev_read(s_mic, in, sizeof in) != ESP_CODEC_DEV_OK) return -1;
        for (int i = 0; i < PR_PCM16_SAMPLES; i++) {
            frame_squares += (double)in[i] * in[i];
            if (abs(in[i]) > *peak) *peak = abs(in[i]);
        }
        squares += frame_squares;
        int rms = (int)sqrt(frame_squares / PR_PCM16_SAMPLES);
        if (rms > *loudest_frame) *loudest_frame = rms;
    }
    return (int)sqrt(squares / (frames * PR_PCM16_SAMPLES));
}

static void selftest(void) {
    int peak, loudest;
    for (int window = 0; s_mic && window < 10; window++) {
        int rms = mic_level(10, &peak, &loudest);
        ESP_LOGI(TAG, "selftest microphone %4d ms: rms %5d, peak %5d", window * 200, rms, peak);
    }
    if (!s_speaker) return;
    int bytes = (int)(s_sounds[PR_SOUND_CHIRP].samples * sizeof(int16_t));
    int err = esp_codec_dev_write(s_speaker, (void *)s_sounds[PR_SOUND_CHIRP].pcm, bytes);
    ESP_LOGI(TAG, "selftest speaker: chirp, %d bytes at volume %d, the codec answered %d (0 is accepted)", bytes,
             audio_volume(), err);
    if (!s_mic) return;
    mic_level(20, &peak, &loudest);
    ESP_LOGI(TAG, "selftest loopback: while the chirp played the microphone's loudest 20 ms was rms %d, peak %d", loudest, peak);
}
#endif

void audio_start(void) {
    static pr_playout_slot *slots;
    slots = heap_caps_malloc(PLAYOUT_FRAMES * sizeof *slots, MALLOC_CAP_SPIRAM);
    assert(slots);
    pr_playout_init(&s_playout, slots, PLAYOUT_FRAMES);
    for (int i = 0; i < PR_SOUND_COUNT; i++) {
        size_t n = pr_sound_samples(i);
        int16_t *pcm = heap_caps_malloc(n * sizeof *pcm, MALLOC_CAP_SPIRAM);
        assert(pcm);
        s_sounds[i].samples = pr_sound_make(i, pcm, n);
        s_sounds[i].pcm = pcm;
    }

    /* Both halves share one I2S port, so they must open with the same format. Mono here is the
     * left slot of a two-slot I2S frame: the codec layer picks channel 0 on its own. */
    esp_codec_dev_sample_info_t format = {.sample_rate = PR_SOUND_RATE, .channel = 1, .bits_per_sample = 16};
    s_speaker = bsp_audio_codec_speaker_init();
    if (s_speaker && esp_codec_dev_open(s_speaker, &format) != ESP_CODEC_DEV_OK) s_speaker = NULL;
    if (s_speaker) esp_codec_dev_set_out_vol(s_speaker, audio_volume());
    else ESP_LOGE(TAG, "no speaker: the codec did not start");

    s_mic = bsp_audio_codec_microphone_init();
    if (s_mic && esp_codec_dev_open(s_mic, &format) != ESP_CODEC_DEV_OK) s_mic = NULL;
    if (s_mic) esp_codec_dev_set_in_gain(s_mic, audio_mic_gain());
    else ESP_LOGE(TAG, "no microphone: the codec did not start");

    ESP_LOGI(TAG, "speaker %s at volume %d, microphone %s at %d dB", s_speaker ? "on" : "off", audio_volume(),
             s_mic ? "on" : "off", audio_mic_gain());
#if CONFIG_PR_AUDIO_SELFTEST
    selftest();
#endif
    if (s_speaker) {
        s_lock = xSemaphoreCreateMutex();
        xTaskCreate(player_task, "player", 4096, NULL, 7, NULL);
    }
    if (s_mic) xTaskCreate(capture_task, "capture", 4096, NULL, 7, NULL);
}
