/* The puck: a Waveshare ESP32-S3-Touch-AMOLED-1.75C. Its round AMOLED and touch are ui.c; here are
 * the BOOT button and the audio codec, both through Waveshare's board support package. */
#include "board.h"

#include "bsp/esp-bsp.h"
#include "driver/gpio.h"
#include "esp_codec_dev.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "sounds.h"
#include "ui.h"

#define BUTTON_GPIO GPIO_NUM_0 /* BOOT, active low */
#define BUTTON_POLL_MS 10
#define BUTTON_STABLE_POLLS 2

enum { INPUT_BOOT, INPUT_TOUCH }; /* the puck's two talk inputs */

const char BOARD_NAME[] = "puck";

static const char *TAG = "puck";
static board_talk_cb s_on_talk;

static void on_touch(bool down) {
    s_on_talk(INPUT_TOUCH, down);
}

/* A plain polled input: another firmware on this board logged that GPIO 0 "is conflict with
 * others and be overwritten", so no interrupt service is installed for it. */
static void button_config(void) {
    const gpio_config_t io = {
        .pin_bit_mask = 1ULL << BUTTON_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&io));
}

/* BOOT is also the chip's download pin: held as power arrives, the chip waits to be flashed. So
 * this is for a press after the screen lights, not one held while plugging in. */
bool board_talk_held(void) {
    button_config();
    return gpio_get_level(BUTTON_GPIO) == 0;
}

static void button_task(void *arg) {
    button_config();

    bool down = false;
    int differing = 0;
    for (;;) {
        bool now = gpio_get_level(BUTTON_GPIO) == 0;
        differing = now != down ? differing + 1 : 0;
        if (differing >= BUTTON_STABLE_POLLS) {
            down = now;
            differing = 0;
            ESP_LOGI(TAG, "BOOT %s", down ? "down" : "up");
            s_on_talk(INPUT_BOOT, down);
        }
        vTaskDelay(pdMS_TO_TICKS(BUTTON_POLL_MS));
    }
}

void board_start(board_talk_cb on_talk, void (*on_wifi_setup)(void)) {
    s_on_talk = on_talk;
    ui_start(on_touch, on_wifi_setup);
}

void board_buttons_start(void) {
    xTaskCreate(button_task, "button", 3072, NULL, 5, NULL);
}

void board_show(const session_view *view) {
    ui_show(view);
}

void board_set_wifi(bool up) {
    ui_set_wifi(up);
}

void board_set_setup(const char *ap_name, const char *why) {
    ui_set_setup(ap_name, why);
}

void board_show_pairing(const char *code, const char *qr) {
    ui_show_pairing(code, qr);
}

void board_set_channel(const pr_channel_list *list, int on) {
    ui_set_channel(list->list[on].name, list->radio);
}

/* ---- the speaker's codec and the microphone's ES7210, as the BSP sets them up. Both halves share
 * one I2S port, so they must open with the same format. Mono here is the left slot of a two-slot
 * I2S frame: the codec layer picks channel 0 on its own. */

static esp_codec_dev_handle_t s_speaker, s_mic;
static esp_codec_dev_sample_info_t s_format = {
    .sample_rate = PR_SOUND_RATE, .channel = 1, .bits_per_sample = 16};

bool board_speaker_open(int volume) {
    s_speaker = bsp_audio_codec_speaker_init();
    if (s_speaker && esp_codec_dev_open(s_speaker, &s_format) != ESP_CODEC_DEV_OK) s_speaker = NULL;
    if (s_speaker) esp_codec_dev_set_out_vol(s_speaker, volume);
    return s_speaker != NULL;
}

bool board_mic_open(int gain_db) {
    s_mic = bsp_audio_codec_microphone_init();
    if (s_mic && esp_codec_dev_open(s_mic, &s_format) != ESP_CODEC_DEV_OK) s_mic = NULL;
    if (s_mic) esp_codec_dev_set_in_gain(s_mic, gain_db);
    return s_mic != NULL;
}

bool board_speaker_write(const int16_t *pcm, size_t bytes) {
    return esp_codec_dev_write(s_speaker, (void *)pcm, (int)bytes) == ESP_CODEC_DEV_OK;
}

bool board_mic_read(int16_t *pcm, size_t bytes) {
    return esp_codec_dev_read(s_mic, pcm, (int)bytes) == ESP_CODEC_DEV_OK;
}

void board_speaker_set_volume(int volume) {
    esp_codec_dev_set_out_vol(s_speaker, volume);
}

void board_mic_set_gain(int db) {
    esp_codec_dev_set_in_gain(s_mic, db);
}
