/* The radio (spec #452): an ESP32-S3 N16R8 dev board wired by hand to an I2S microphone, a
 * MAX98357A amp, three EC11 knobs, the orange button, the PUSH / OPEN switch and a 2.4 inch TFT.
 * The screen is ui.c and lcd.c. The rest is still a stub: no audio and no inputs, so it joins the
 * Channel and hears nothing. Each part's driver is its own ticket. */
#include "board.h"

#include "esp_log.h"

#include "ui.h"

const char BOARD_NAME[] = "radio";

static const char *TAG = "board";

/* Only Talk is switched on, so there's no mode row. A paired radio shows its Channel list as
 * radio.c gives it (board_set_channel); a build that joins by name shows that one Channel. */
static const char *const MODES[] = {"TALK"};

void board_start(board_talk_cb on_talk, void (*on_wifi_setup)(void)) {
    ESP_LOGI(TAG, "radio board: a screen, but no audio or inputs yet");
    ui_start();
    ui_set_modes(MODES, sizeof MODES / sizeof *MODES, 0);
#if CONFIG_PR_JOIN_BY_NAME
    static const char *const CHANNELS[] = {CONFIG_PR_CHANNEL};
    ui_set_channels(CHANNELS, sizeof CHANNELS / sizeof *CHANNELS, 0);
#endif
}

void board_show(const session_view *view) {
    ui_show(view);
}

void board_buttons_start(void) {
}

bool board_talk_held(void) {
    return false; /* no buttons yet */
}

void board_set_wifi(bool up) {
    ui_set_wifi(up);
}

/* The radio's screen has no SET UP WI-FI yet, so the log names the setup network. */
void board_set_setup(const char *ap_name, const char *why) {
    if (ap_name) ESP_LOGI(TAG, "set up Wi-Fi: join \"%s\" on a phone", ap_name);
    (void)why; /* wifi.c logs it */
}

void board_show_pairing(const char *code, const char *qr) {
    ui_show_pairing(code, qr);
}

void board_set_channel(const pr_channel_list *list, int on) {
    const char *names[PR_MAX_CHANNELS];
    for (size_t i = 0; i < list->count; i++) names[i] = list->list[i].name;
    ui_set_channels(names, (int)list->count, on);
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
