/* The radio (spec #452): an ESP32-S3 N16R8 dev board wired by hand to an I2S microphone, a
 * MAX98357A amp, three EC11 knobs, the orange button, the PUSH / OPEN switch and a 2.4 inch TFT.
 * A stub for now: it builds and runs the shared firmware with no screen, no audio and no inputs,
 * so it joins the Channel and hears nothing. Each part's driver is its own ticket. */
#include "board.h"

#include "esp_log.h"

const char BOARD_NAME[] = "radio";

static const char *TAG = "board";

void board_start(board_talk_cb on_talk) {
    ESP_LOGI(TAG, "radio board: no screen, audio or inputs yet");
}

void board_show(const session_view *view) {
}

void board_buttons_start(void) {
}

void board_set_wifi(bool up) {
}

/* No screen yet: the log is the only way to see the setup network's name. */
void board_set_setup(const char *ap_name) {
    if (ap_name) ESP_LOGI(TAG, "set up Wi-Fi: join \"%s\" on a phone", ap_name);
}

bool board_speaker_open(int volume) {
    return false;
}

bool board_mic_open(int gain_db) {
    return false;
}

bool board_speaker_write(const int16_t *pcm, size_t bytes) {
    return false;
}

bool board_mic_read(int16_t *pcm, size_t bytes) {
    return false;
}

void board_speaker_set_volume(int volume) {
}

void board_mic_set_gain(int db) {
}
