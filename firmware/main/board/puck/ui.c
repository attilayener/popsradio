#include "ui.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "bsp/esp-bsp.h"
#include "driver/i2c_master.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#include "audio.h"
#include "pr_version.h"
#include "screen.h"

static const char *TAG = "ui";

/* The words, colours and rules of docs/client-behaviour.md ("The same on every Radio"), as the R1
 * app's State enum has them (android MainActivity.kt). White on the amber is only about 3:1, so
 * NOT CONNECTED and WAIT take dark text. The built-in Montserrat has no ellipsis and no middle
 * dot, so three full stops and a bullet stand in. */
#define SCREEN_CONNECTING (PR_LISTENING + 1)
#define SCREEN_CLOSED (PR_LISTENING + 2)
#define AMBER 0xC77C02
#define DARK_TEXT 0x1C1C1C
static const struct {
    const char *word;
    uint32_t colour;
    pr_detail detail;
    bool dark;
    bool spinner; /* an arc circles the rim: the puck is still trying */
    bool meter;   /* the voice meter: the microphone is picking the Talker up */
} SCREENS[] = {
    [PR_NO_LINK] = {"NOT\nCONNECTED", AMBER, PR_DETAIL_PRESS_AGAIN, true},
    [PR_READY] = {"READY", 0x4A4A4A, PR_DETAIL_CHANNEL},
    [PR_REQUESTING] = {"...", 0x6A6A6A, PR_DETAIL_NONE},
    [PR_TALKING] = {"TALKING", 0xC62828, PR_DETAIL_NONE, .meter = true},
    [PR_WAIT] = {"WAIT", AMBER, PR_DETAIL_TALKER_IS_TALKING, true},
    [PR_LISTENING] = {"LISTENING", 0x2E7D32, PR_DETAIL_TALKER},
    [SCREEN_CONNECTING] = {"CONNECTING", 0x555555, PR_DETAIL_LINK, .spinner = true},
    /* CONNECTING's grey with no spinner, so nobody waits for a connection that won't come. */
    [SCREEN_CLOSED] = {"CLOSED", 0x555555, PR_DETAIL_CLOSED},
};

/* The screen is one colour, one big word and one line under it, and it stays still. Two things
 * move, each on one screen only: the spinner on CONNECTING and the voice meter on TALKING. They
 * step this often, and each step redraws just the part that changed. PERFORMANCE: if a Turn's
 * audio ever breaks up, raise this first. */
#define ANIMATE_MS 50
#define SPIN_MS 1400  /* once round, while CONNECTING */
#define SPIN_DEGREES 80
#define SPIN_WIDTH 6

/* The voice meter: the last second or so of the microphone's loudness, newest on the right. */
#define VU_BARS 17
#define VU_BAR_WIDTH 8
#define VU_BAR_GAP 6
#define VU_HEIGHT 44
#define VU_FLOOR_DB (-42.0f) /* this quiet or quieter is a dot */

/* What to show next. Other tasks only write here, under s_lock, and the LVGL task picks it up on
 * a timer: a full-screen redraw holds the LVGL lock for tens of milliseconds, and the session task
 * must not wait that long in the middle of a Turn. */
static SemaphoreHandle_t s_lock;
static session_view s_view = {.state = PR_NO_LINK};
static bool s_wifi_up, s_changed = true;
static char s_setup_name[33]; /* the access point's name while SET UP WI-FI is up, else empty */
static char s_setup_why[64];  /* why the last network failed, or empty */

/* The Channel and this Radio's name, for READY. They come from the Channel list; a build that
 * joins by name (the development fallback) starts with the ones it was given. */
#ifndef CONFIG_PR_CHANNEL
#define CONFIG_PR_CHANNEL ""
#define CONFIG_PR_NAME ""
#endif
static char s_channel[72] = CONFIG_PR_CHANNEL, s_radio[136] = CONFIG_PR_NAME;

/* The pairing screen, while s_pairing. An empty code: the puck is still asking for one. */
#define PAIR_COLOUR 0x1F3550
#define QR_SIZE 176
static bool s_pairing;
static char s_pair_code[8], s_pair_qr[256];
static lv_obj_t *s_pair, *s_pair_code_label, *s_pair_qr_code;

static lv_obj_t *s_word, *s_detail, *s_private, *s_spinner, *s_vu, *s_bar[VU_BARS];
static void (*s_on_touch)(bool down), (*s_on_wifi_setup)(void);

/* ---- sleep and dim. The glass goes dark after SLEEP_AFTER_MS with no touch, no held button and no
 * Turn, and the Radio stays on the Channel: a Turn coming in lights it again. The touch that wakes
 * it does nothing else, since nobody can see what they are pressing on dark glass; BOOT wakes it
 * and talks. Away from USB power the lit screen is dimmer. Tune the three numbers on a real puck. */
#define SLEEP_AFTER_MS 30000
#define PLUGGED_PERCENT 100
#define BATTERY_PERCENT 40
#define POWER_POLL_MS 1000

static i2c_master_dev_handle_t s_pmic;
static lv_obj_t *s_setup, *s_setup_qr, *s_setup_name_label, *s_setup_hint;
static lv_obj_t *s_curtain; /* over everything while asleep, so the waking touch reaches nothing under it */
static bool s_plugged = true, s_asleep;

/* The AXP2101 says whether USB power is there. With no answer the puck keeps its last answer, and
 * it starts out bright. */
static void power_poll(lv_timer_t *timer) {
    enum { STATUS1 = 0x00, VBUS_GOOD = 1 << 5 };
    const uint8_t reg = STATUS1;
    uint8_t status;
    if (!s_pmic || i2c_master_transmit_receive(s_pmic, &reg, 1, &status, 1, 100) != ESP_OK) return;
    bool plugged = status & VBUS_GOOD;
    if (plugged != s_plugged) ESP_LOGI(TAG, "power: %s (AXP2101 status 0x%02X)", plugged ? "USB" : "battery", status);
    s_plugged = plugged;
}

/* Sets how bright the glass is. `busy` is a held button or a Turn: it counts as a touch does. */
static void light(bool busy) {
    static int lit = -1;
    if (busy) lv_display_trigger_activity(NULL);
    s_asleep = lv_display_get_inactive_time(NULL) >= SLEEP_AFTER_MS;
    int percent = s_asleep ? 0 : s_plugged ? PLUGGED_PERCENT : BATTERY_PERCENT;
    if (percent == lit) return;
    lit = percent;
    bsp_display_brightness_set(percent);
    lv_obj_set_hidden(s_curtain, !s_asleep);
    ESP_LOGI(TAG, "brightness %d%%", percent);
}

static void on_wake_touch(lv_event_t *e) {
    lv_indev_wait_release(lv_indev_active());
}

/* The screen that is up, and when it came up. */
static int s_shown = -1;
static uint32_t s_shown_at;
static uint8_t s_vu_height[VU_BARS];

static void vu_draw(void) {
    for (int i = 0; i < VU_BARS; i++) {
        lv_obj_set_height(s_bar[i], s_vu_height[i]);
        lv_obj_set_y(s_bar[i], (VU_HEIGHT - s_vu_height[i]) / 2);
    }
}

/* Steps the spinner or the voice meter, whichever the screen has. */
static void animate(lv_timer_t *timer) {
    if (s_shown < 0 || s_asleep) return;
    if (SCREENS[s_shown].spinner) {
        int at = (int)(lv_tick_elaps(s_shown_at) % SPIN_MS * 360 / SPIN_MS);
        lv_arc_set_angles(s_spinner, at, at + SPIN_DEGREES);
    }
    if (!SCREENS[s_shown].meter) return;

    int peak = audio_level();
    float loud = peak > 0 ? 1.0f - 20.0f * log10f((float)peak / 32767.0f) / VU_FLOOR_DB : 0.0f;
    if (loud < 0.0f) loud = 0.0f;
    memmove(s_vu_height, s_vu_height + 1, VU_BARS - 1);
    s_vu_height[VU_BARS - 1] = (uint8_t)(VU_BAR_WIDTH + (VU_HEIGHT - VU_BAR_WIDTH) * loud);
    vu_draw();
}

/* ---- SET UP WI-FI (#406): over everything but the curtain, and it takes every touch, so nothing
 * under it talks. The QR code is a Wi-Fi code: a phone's camera joins the open access point with
 * one tap, and the phone then opens the setup page by itself. */
#define SETUP_COLOUR 0x1F4E8C
#define SETUP_QR 176

static void setup_create(lv_obj_t *screen) {
    s_setup = lv_obj_create(screen);
    lv_obj_remove_style_all(s_setup);
    lv_obj_set_floating(s_setup, true);
    lv_obj_set_size(s_setup, LV_PCT(100), LV_PCT(100));
    lv_obj_set_style_bg_color(s_setup, lv_color_hex(SETUP_COLOUR), 0);
    lv_obj_set_style_bg_opa(s_setup, LV_OPA_COVER, 0);
    lv_obj_set_style_text_color(s_setup, lv_color_white(), 0);
    lv_obj_set_flex_flow(s_setup, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(s_setup, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(s_setup, 12, 0);
    lv_obj_set_scrollable(s_setup, false);

    lv_obj_t *title = lv_label_create(s_setup);
    lv_obj_set_style_text_font(title, &lv_font_montserrat_28, 0);
    lv_obj_set_style_text_letter_space(title, 2, 0);
    lv_label_set_text_static(title, "SET UP WI-FI");
    /* White round the code: a camera needs the quiet zone, and the blue is too dark to be one. */
    s_setup_qr = lv_qrcode_create(s_setup);
    lv_qrcode_set_size(s_setup_qr, SETUP_QR);
    lv_qrcode_set_dark_color(s_setup_qr, lv_color_black());
    lv_qrcode_set_light_color(s_setup_qr, lv_color_white());
    lv_obj_set_style_border_color(s_setup_qr, lv_color_white(), 0);
    lv_obj_set_style_border_width(s_setup_qr, 10, 0);
    s_setup_name_label = lv_label_create(s_setup);
    lv_obj_set_style_text_font(s_setup_name_label, &lv_font_montserrat_28, 0);
    s_setup_hint = lv_label_create(s_setup);
    lv_obj_set_width(s_setup_hint, 260);
    lv_obj_set_style_text_font(s_setup_hint, &lv_font_montserrat_20, 0);
    lv_obj_set_style_text_align(s_setup_hint, LV_TEXT_ALIGN_CENTER, 0);
    lv_obj_set_hidden(s_setup, true);
}

/* The hint says what to do, or, after a network from a phone failed, why it failed, in amber. */
static void setup_draw(const char *name, const char *why) {
    static char shown[sizeof s_setup_name], shown_why[sizeof s_setup_why];
    if (!strcmp(name, shown) && !strcmp(why, shown_why)) return;
    strlcpy(shown, name, sizeof shown);
    strlcpy(shown_why, why, sizeof shown_why);
    lv_obj_set_hidden(s_setup, !name[0]);
    if (!name[0]) return;
    char code[64];
    snprintf(code, sizeof code, "WIFI:T:nopass;S:%s;;", name); /* the name has no backslash, ; , : or quote to escape */
    lv_qrcode_update(s_setup_qr, code, strlen(code));
    lv_label_set_text(s_setup_name_label, name);
    lv_label_set_text(s_setup_hint, why[0] ? why : "Join this network\non your phone");
    lv_obj_set_style_text_color(s_setup_hint, why[0] ? lv_color_hex(0xFFC857) : lv_color_white(), 0);
    lv_obj_set_style_text_opa(s_setup_hint, why[0] ? LV_OPA_COVER : LV_OPA_80, 0);
    ESP_LOGI(TAG, "screen: SET UP WI-FI %s%s%s", name, why[0] ? ", " : "", why);
}

static bool s_settings_open;
static void settings_show(bool open, const char *channel, const char *radio);
#define SETTINGS_IDLE_MS 8000

static void render(lv_timer_t *timer) {
    static pr_screen s_off; /* zero is pr_screen_init's start */
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool changed = s_changed, wifi_up = s_wifi_up;
    const session_view view = s_view;
    char setup_name[sizeof s_setup_name], setup_why[sizeof s_setup_why];
    strlcpy(setup_name, s_setup_name, sizeof setup_name);
    strlcpy(setup_why, s_setup_why, sizeof setup_why);
    s_changed = false;
    const bool pairing = s_pairing;
    char channel[sizeof s_channel], radio[sizeof s_radio], code[sizeof s_pair_code], qr[sizeof s_pair_qr];
    strlcpy(channel, s_channel, sizeof channel);
    strlcpy(radio, s_radio, sizeof radio);
    strlcpy(code, s_pair_code, sizeof code);
    strlcpy(qr, s_pair_qr, sizeof qr);
    xSemaphoreGive(s_lock);
    /* SET UP WI-FI and the pairing screen stay lit: someone is reading a code off them. SET UP WI-FI
     * goes over pairing, which can't go on without Wi-Fi. */
    light(view.held || view.state > PR_READY || setup_name[0] || pairing);
    /* The Channel always wins: a Turn, either button's or someone else's, closes settings. */
    if (s_settings_open && (view.held || view.state > PR_READY || setup_name[0] ||
                            lv_display_get_inactive_time(NULL) >= SETTINGS_IDLE_MS))
        settings_show(false, channel, radio);
    if (changed) setup_draw(setup_name, setup_why);
    if (setup_name[0]) return; /* the screen under it is drawn when it goes, as ui_set_setup marks a change */

    if (pairing) {
        if (!changed) return;
        s_shown = -1; /* so the screen under it is drawn afresh when pairing ends */
        lv_obj_set_hidden(s_pair, false);
        lv_obj_set_hidden(s_spinner, true);
        lv_label_set_text(s_pair_code_label, code[0] ? code : "...");
        lv_obj_set_hidden(s_pair_qr_code, !code[0]);
        if (code[0]) lv_qrcode_update(s_pair_qr_code, qr, (uint32_t)strlen(qr));
        ESP_LOGI(TAG, "screen: pairing %s", code[0] ? code : "(waiting for a code)");
        return;
    }
    lv_obj_set_hidden(s_pair, true);

    /* Off the Channel, as core/screen.h has it for every Radio: grey CONNECTING; amber NOT
     * CONNECTED only while a press made off the Channel is held; a drop from being on keeps the
     * screen for a moment first; and grey CLOSED while the Account is closed. */
    bool on = view.state != PR_NO_LINK, grace_over;
    int screen = (int)view.state;
    switch (pr_screen_show(&s_off, view.state, view.held, view.closed, lv_tick_get(), &grace_over)) {
    case PR_SHOW_KEEP:
        return;
    case PR_SHOW_CONNECTING:
        screen = SCREEN_CONNECTING;
        break;
    case PR_SHOW_CLOSED:
        screen = SCREEN_CLOSED;
        break;
    case PR_SHOW_STATE:
    case PR_SHOW_NOT_CONNECTED:
        break;
    }
    if (!changed && !grace_over) return;

    char detail[80];
    const pr_detail_facts facts = {wifi_up, view.detail, view.talker, channel, radio};
    pr_detail_line(SCREENS[screen].detail, &facts, detail, sizeof detail);

    /* Every label takes the screen's text colour; the rest carry their own. */
    lv_obj_t *glass = lv_screen_active();
    lv_color_t ink = SCREENS[screen].dark ? lv_color_hex(DARK_TEXT) : lv_color_white();
    lv_obj_set_style_bg_color(glass, lv_color_hex(SCREENS[screen].colour), 0);
    lv_obj_set_style_text_color(glass, ink, 0);
    for (int i = 0; i < VU_BARS; i++) lv_obj_set_style_bg_color(s_bar[i], ink, 0);
    lv_obj_set_style_arc_color(s_spinner, ink, LV_PART_INDICATOR);

    if (screen != s_shown) {
        s_shown = screen;
        s_shown_at = lv_tick_get();
        memset(s_vu_height, VU_BAR_WIDTH, sizeof s_vu_height);
        vu_draw();
    }
    lv_label_set_text(s_word, SCREENS[screen].word);
    lv_label_set_text(s_detail, detail);
    lv_obj_set_hidden(s_detail, !detail[0]);
    lv_obj_set_hidden(s_vu, !SCREENS[screen].meter);
    lv_obj_set_hidden(s_spinner, !SCREENS[screen].spinner);
    lv_obj_set_hidden(s_private, !on || !view.private_on);
    animate(NULL);

    char word[16];
    strlcpy(word, SCREENS[screen].word, sizeof word);
    for (char *c = word; *c; c++) {
        if (*c == '\n') *c = ' ';
    }
    ESP_LOGI(TAG, "screen: %s %s%s", word, detail, on && view.private_on ? " (Private)" : "");
}

void ui_show(const session_view *view) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_view = *view;
    s_changed = true;
    xSemaphoreGive(s_lock);
}

void ui_set_setup(const char *ap_name, const char *why) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    strlcpy(s_setup_name, ap_name ? ap_name : "", sizeof s_setup_name);
    strlcpy(s_setup_why, why ? why : "", sizeof s_setup_why);
    s_changed = true;
    xSemaphoreGive(s_lock);
}

void ui_show_pairing(const char *code, const char *qr) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_pairing = code != NULL;
    strlcpy(s_pair_code, code ? code : "", sizeof s_pair_code);
    strlcpy(s_pair_qr, qr ? qr : "", sizeof s_pair_qr);
    s_changed = true;
    xSemaphoreGive(s_lock);
}

void ui_set_channel(const char *channel, const char *radio) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    strlcpy(s_channel, channel, sizeof s_channel);
    strlcpy(s_radio, radio, sizeof s_radio);
    s_changed = true;
    xSemaphoreGive(s_lock);
}

void ui_set_wifi(bool up) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_changed = s_changed || s_wifi_up != up;
    s_wifi_up = up;
    xSemaphoreGive(s_lock);
}

/* The whole glass is the talk button. A press LVGL calls lost, a finger that slid off what it
 * pressed, is a release too: without that a long hold could miss the finger lifting (#389). */
static void on_press(lv_event_t *e) {
    lv_event_code_t code = lv_event_get_code(e);
    bool down = code == LV_EVENT_PRESSED;
    ESP_LOGI(TAG, "touch %s", down ? "down" : code == LV_EVENT_PRESS_LOST ? "lost" : "up");
    s_on_touch(down);
}

/* ---- settings (#393): over the main screen, opened and closed by a short press of the upper
 * button, and closed after SETTINGS_IDLE_MS without a touch or by any Turn. Volume and microphone
 * gain, each a row of minus, value, plus; the Channel; Set up Wi-Fi; and which build this is. It
 * takes every touch, so nothing on it talks; the lower button still does. */
#define SETTINGS_COLOUR 0x263238
#define CTL_BUTTON 64
#define UPPER_POLL_MS 100

typedef enum { CTL_VOLUME, CTL_MIC } control;
static const struct {
    control which;
    int step;
} CTL_STEPS[] = {{CTL_VOLUME, -5}, {CTL_VOLUME, 5}, {CTL_MIC, -3}, {CTL_MIC, 3}};
static lv_obj_t *s_settings, *s_ctl_value[2], *s_settings_channel;

static void ctl_show(control which) {
    if (which == CTL_VOLUME) lv_label_set_text_fmt(s_ctl_value[which], "VOL %d", audio_volume());
    else lv_label_set_text_fmt(s_ctl_value[which], "MIC %d", audio_mic_gain());
}

static void on_ctl(lv_event_t *e) {
    const typeof(CTL_STEPS[0]) *c = lv_event_get_user_data(e);
    if (c->which == CTL_VOLUME) {
        audio_set_volume(audio_volume() + c->step);
        audio_sound(PR_SOUND_CHIRP); /* so the new volume is heard */
    } else {
        audio_set_mic_gain(audio_mic_gain() + c->step);
    }
    ctl_show(c->which);
}

static lv_obj_t *round_button(lv_obj_t *parent, int width, const char *text) {
    lv_obj_t *button = lv_button_create(parent);
    lv_obj_set_size(button, width, CTL_BUTTON);
    lv_obj_set_style_bg_color(button, lv_color_white(), 0);
    lv_obj_set_style_bg_opa(button, LV_OPA_20, 0);
    lv_obj_set_style_bg_opa(button, LV_OPA_50, LV_STATE_PRESSED);
    lv_obj_set_style_shadow_width(button, 0, 0);
    lv_obj_set_style_radius(button, LV_RADIUS_CIRCLE, 0);
    lv_obj_t *label = lv_label_create(button);
    lv_obj_set_style_text_font(label, &lv_font_montserrat_20, 0);
    lv_label_set_text_static(label, text);
    lv_obj_center(label);
    return button;
}

static void ctl_row(lv_obj_t *parent, control which) {
    lv_obj_t *row = lv_obj_create(parent);
    lv_obj_remove_style_all(row);
    lv_obj_set_size(row, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    for (int i = 0; i < 3; i++) {
        if (i == 1) {
            s_ctl_value[which] = lv_label_create(row);
            lv_obj_set_width(s_ctl_value[which], 130);
            lv_obj_set_style_text_font(s_ctl_value[which], &lv_font_montserrat_28, 0);
            lv_obj_set_style_text_align(s_ctl_value[which], LV_TEXT_ALIGN_CENTER, 0);
            ctl_show(which);
            continue;
        }
        lv_obj_t *button = round_button(row, CTL_BUTTON, i == 2 ? LV_SYMBOL_PLUS : LV_SYMBOL_MINUS);
        /* Taps only. Holding a button used to repeat, and a thumb resting on minus took the
         * speaker to silent in two seconds. */
        lv_obj_add_event_cb(button, on_ctl, LV_EVENT_SHORT_CLICKED, (void *)&CTL_STEPS[which * 2 + (i == 2)]);
    }
}

static void settings_show(bool open, const char *channel, const char *radio) {
    s_settings_open = open;
    lv_obj_set_hidden(s_settings, !open);
    if (open) {
        char line[80];
        const pr_detail_facts facts = {true, "", "", channel, radio};
        pr_detail_line(PR_DETAIL_CHANNEL, &facts, line, sizeof line);
        lv_label_set_text(s_settings_channel, line);
        ctl_show(CTL_VOLUME);
        ctl_show(CTL_MIC);
        lv_display_trigger_activity(NULL); /* the idle close counts from here */
    }
    ESP_LOGI(TAG, "screen: settings %s", open ? "open" : "closed");
}

static void on_wifi_button(lv_event_t *e) {
    settings_show(false, "", "");
    ESP_LOGI(TAG, "settings: Set up Wi-Fi");
    if (s_on_wifi_setup) s_on_wifi_setup();
}

static void settings_create(lv_obj_t *screen) {
    s_settings = lv_obj_create(screen);
    lv_obj_remove_style_all(s_settings);
    lv_obj_set_floating(s_settings, true);
    lv_obj_set_size(s_settings, LV_PCT(100), LV_PCT(100));
    lv_obj_set_style_bg_color(s_settings, lv_color_hex(SETTINGS_COLOUR), 0);
    lv_obj_set_style_bg_opa(s_settings, LV_OPA_COVER, 0);
    lv_obj_set_style_text_color(s_settings, lv_color_white(), 0);
    lv_obj_set_flex_flow(s_settings, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(s_settings, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(s_settings, 16, 0);
    lv_obj_set_scrollable(s_settings, false);

    ctl_row(s_settings, CTL_VOLUME);
    ctl_row(s_settings, CTL_MIC);
    s_settings_channel = lv_label_create(s_settings);
    lv_obj_set_width(s_settings_channel, 320);
    lv_obj_set_style_text_font(s_settings_channel, &lv_font_montserrat_20, 0);
    lv_obj_set_style_text_align(s_settings_channel, LV_TEXT_ALIGN_CENTER, 0);
    lv_label_set_long_mode(s_settings_channel, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_t *wifi = round_button(s_settings, 220, "Set up Wi-Fi");
    lv_obj_add_event_cb(wifi, on_wifi_button, LV_EVENT_SHORT_CLICKED, NULL);
    lv_obj_t *version = lv_label_create(s_settings);
    lv_obj_set_width(version, 300);
    lv_obj_set_style_text_font(version, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_opa(version, LV_OPA_60, 0);
    lv_obj_set_style_text_align(version, LV_TEXT_ALIGN_CENTER, 0);
    lv_label_set_long_mode(version, LV_LABEL_LONG_MODE_WRAP);
    lv_label_set_text_static(version, PR_VERSION);
    lv_obj_set_hidden(s_settings, true);
}

/* The upper button is the AXP2101's power key, so the power chip sees it, not a GPIO. Its short
 * press sets bit 3 of IRQ status 2 (0x49), enabled by bit 3 of IRQ enable 2 (0x41), and writing
 * the bit back clears it (XPowersLib's PKEY_SHORT_IRQ). A long press stays the chip's own, and
 * switches the board off. */
enum { PMIC_INTEN2 = 0x41, PMIC_INTSTS2 = 0x49, PMIC_PKEY_SHORT = 1 << 3 };

static void upper_start(void) {
    const uint8_t reg = PMIC_INTEN2;
    uint8_t en;
    if (!s_pmic || i2c_master_transmit_receive(s_pmic, &reg, 1, &en, 1, 100) != ESP_OK) return;
    const uint8_t enable[] = {PMIC_INTEN2, en | PMIC_PKEY_SHORT}, clear[] = {PMIC_INTSTS2, PMIC_PKEY_SHORT};
    i2c_master_transmit(s_pmic, enable, sizeof enable, 100);
    i2c_master_transmit(s_pmic, clear, sizeof clear, 100); /* a press from before the puck started */
}

static void upper_poll(lv_timer_t *timer) {
    const uint8_t reg = PMIC_INTSTS2;
    uint8_t status;
    if (!s_pmic || i2c_master_transmit_receive(s_pmic, &reg, 1, &status, 1, 100) != ESP_OK) return;
    if (!(status & PMIC_PKEY_SHORT)) return;
    const uint8_t clear[] = {PMIC_INTSTS2, PMIC_PKEY_SHORT};
    i2c_master_transmit(s_pmic, clear, sizeof clear, 100);
    ESP_LOGI(TAG, "upper button");
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool setup = s_setup_name[0];
    char channel[sizeof s_channel], radio[sizeof s_radio];
    strlcpy(channel, s_channel, sizeof channel);
    strlcpy(radio, s_radio, sizeof radio);
    xSemaphoreGive(s_lock);
    lv_display_trigger_activity(NULL); /* it wakes the glass too */
    if (!setup) settings_show(!s_settings_open, channel, radio);
}

/* ---- the spinner: an arc at the rim that animate() moves round. It sits on top of everything and
 * takes no touches, so the talk button under it works as if it were not there. */
static void spinner_create(lv_obj_t *screen) {
    s_spinner = lv_arc_create(screen);
    lv_obj_remove_style_all(s_spinner);
    lv_obj_set_floating(s_spinner, true);
    lv_obj_set_clickable(s_spinner, false);
    lv_obj_set_size(s_spinner, BSP_LCD_H_RES, BSP_LCD_V_RES);
    lv_obj_center(s_spinner);
    lv_arc_set_rotation(s_spinner, 270);
    lv_arc_set_bg_angles(s_spinner, 0, 360);
    lv_obj_set_style_arc_width(s_spinner, SPIN_WIDTH, LV_PART_INDICATOR);
    lv_obj_set_style_arc_rounded(s_spinner, true, LV_PART_INDICATOR);
}

/* ---- the pairing screen: the whole glass, over the talk button, since a
 * Radio that isn't on a Channel has nothing to talk to. It takes the touches that land on it. Top
 * to bottom: what to do, the QR code, and the code to type. */
static void pair_create(lv_obj_t *screen) {
    s_pair = lv_obj_create(screen);
    lv_obj_remove_style_all(s_pair);
    lv_obj_set_floating(s_pair, true);
    lv_obj_set_size(s_pair, LV_PCT(100), LV_PCT(100));
    lv_obj_set_style_bg_color(s_pair, lv_color_hex(PAIR_COLOUR), 0);
    lv_obj_set_style_bg_opa(s_pair, LV_OPA_COVER, 0);
    lv_obj_set_style_text_color(s_pair, lv_color_white(), 0);
    lv_obj_set_flex_flow(s_pair, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(s_pair, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(s_pair, 14, 0);
    lv_obj_set_scrollable(s_pair, false);
    lv_obj_set_hidden(s_pair, true);

    lv_obj_t *ask = lv_label_create(s_pair);
    lv_obj_set_width(ask, 280);
    lv_obj_set_style_text_font(ask, &lv_font_montserrat_20, 0);
    lv_obj_set_style_text_align(ask, LV_TEXT_ALIGN_CENTER, 0);
    lv_label_set_long_mode(ask, LV_LABEL_LONG_MODE_WRAP);
    lv_label_set_text_static(ask, "Ask an Admin\nto add this Radio");

    /* Dark on white with its quiet zone, as a phone's camera expects, whatever the glass colour. */
    s_pair_qr_code = lv_qrcode_create(s_pair);
    lv_qrcode_set_size(s_pair_qr_code, QR_SIZE);
    lv_qrcode_set_dark_color(s_pair_qr_code, lv_color_black());
    lv_qrcode_set_light_color(s_pair_qr_code, lv_color_white());
    lv_qrcode_set_quiet_zone(s_pair_qr_code, true);
    lv_obj_set_clickable(s_pair_qr_code, false);

    s_pair_code_label = lv_label_create(s_pair);
    lv_obj_set_style_text_font(s_pair_code_label, &lv_font_montserrat_48, 0);
    lv_obj_set_style_text_letter_space(s_pair_code_label, 4, 0);
}

static void vu_create(lv_obj_t *screen) {
    s_vu = lv_obj_create(screen);
    lv_obj_remove_style_all(s_vu);
    lv_obj_set_clickable(s_vu, false);
    lv_obj_set_size(s_vu, VU_BARS * (VU_BAR_WIDTH + VU_BAR_GAP) - VU_BAR_GAP, VU_HEIGHT);
    for (int i = 0; i < VU_BARS; i++) {
        s_bar[i] = lv_obj_create(s_vu);
        lv_obj_remove_style_all(s_bar[i]);
        lv_obj_set_clickable(s_bar[i], false);
        lv_obj_set_width(s_bar[i], VU_BAR_WIDTH);
        lv_obj_set_x(s_bar[i], i * (VU_BAR_WIDTH + VU_BAR_GAP));
        lv_obj_set_style_radius(s_bar[i], LV_RADIUS_CIRCLE, 0);
        lv_obj_set_style_bg_opa(s_bar[i], LV_OPA_COVER, 0);
    }
}

/* The BSP leaves the AXP2101 power chip alone, so the panel only lights if its rails are already
 * on. This also opens the chip for power_poll. xiaozhi's board file for this board runs everything from DC1 at 3.3 V plus ALDO1 at 3.3 V
 * with every other rail off; this turns those two on if they are not, switches nothing off, and
 * logs what it found for the next person chasing a dark screen. */
static void power_rails_on(void) {
    enum { DCDC_ON = 0x80, DC1_VOLTS = 0x82, LDO_ON = 0x90, ALDO1_VOLTS = 0x92 };
    const i2c_device_config_t dev_cfg = {.device_address = 0x34, .scl_speed_hz = 100000};
    if (i2c_master_bus_add_device(bsp_i2c_get_handle(), &dev_cfg, &s_pmic) != ESP_OK) {
        ESP_LOGE(TAG, "AXP2101: no I2C device");
        return;
    }
    uint8_t found[4] = {0};
    const uint8_t regs[4] = {DCDC_ON, DC1_VOLTS, LDO_ON, ALDO1_VOLTS};
    for (int i = 0; i < 4; i++) {
        if (i2c_master_transmit_receive(s_pmic, &regs[i], 1, &found[i], 1, 100) != ESP_OK) {
            ESP_LOGE(TAG, "AXP2101: no answer reading 0x%02X, rails left alone", regs[i]);
            return;
        }
    }
    ESP_LOGI(TAG, "AXP2101 found: DCDC on 0x%02X, DC1 volts 0x%02X, LDO on 0x%02X, ALDO1 volts 0x%02X", found[0], found[1],
             found[2], found[3]);
    if (!(found[2] & 0x01)) {
        const uint8_t volts[] = {ALDO1_VOLTS, (3300 - 500) / 100}, on[] = {LDO_ON, found[2] | 0x01};
        i2c_master_transmit(s_pmic, volts, sizeof volts, 100);
        i2c_master_transmit(s_pmic, on, sizeof on, 100);
        ESP_LOGW(TAG, "AXP2101: ALDO1 was off, now on at 3.3 V");
    }
    if (!(found[0] & 0x01)) {
        const uint8_t on[] = {DCDC_ON, found[0] | 0x01};
        i2c_master_transmit(s_pmic, on, sizeof on, 100);
        ESP_LOGW(TAG, "AXP2101: DC1 was off, now on");
    }
}

/* The board package draws strips 50 rows tall from PSRAM, and the SPI driver copies each one into a
 * fresh internal DMA block before sending it. Once Wi-Fi and TLS are up there is often no single
 * block that big, the draw fails with ESP_ERR_NO_MEM, and the screen stays on what it last showed.
 * So send each strip in pieces of SEND_ROWS through two small DMA buffers taken at boot. Each draw
 * first sends the panel its window, and esp_lcd waits for the color sent before it, so the buffer
 * two pieces back is free to fill again. */
#define SEND_ROWS 8 /* even: the CO5300 takes windows on even rows */
static uint16_t *s_send[2];

static esp_err_t draw_in_pieces(lv_display_t *disp, esp_lcd_panel_handle_t panel, int x_start, int y_start,
                                int x_end, int y_end, const void *color_map, void *ctx) {
    size_t row = (size_t)(x_end - x_start) * sizeof(uint16_t);
    const uint8_t *from = color_map;
    esp_err_t err = ESP_OK;
    for (int y = y_start, i = 0; y < y_end && err == ESP_OK; y += SEND_ROWS, i ^= 1) {
        int rows = y_end - y < SEND_ROWS ? y_end - y : SEND_ROWS;
        memcpy(s_send[i], from, row * rows);
        from += row * rows;
        err = esp_lcd_panel_draw_bitmap(panel, x_start, y, x_end, y + rows, s_send[i]);
    }
    return err;
}

void ui_start(void (*on_touch)(bool down), void (*on_wifi_setup)(void)) {
    s_on_touch = on_touch;
    s_on_wifi_setup = on_wifi_setup;
    s_lock = xSemaphoreCreateMutex();
    ESP_ERROR_CHECK(bsp_i2c_init());
    power_rails_on();
    lv_display_t *display = bsp_display_start();
    if (!display) {
        ESP_LOGE(TAG, "display did not start; BOOT still works as the talk button");
        return;
    }
    for (int i = 0; i < 2; i++)
        s_send[i] = heap_caps_malloc(BSP_LCD_H_RES * SEND_ROWS * sizeof(uint16_t), MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
    if (s_send[0] && s_send[1]) {
        const esp_lv_adapter_draw_bitmap_callbacks_t draw = {.custom_draw_bitmap = draw_in_pieces};
        ESP_ERROR_CHECK(esp_lv_adapter_set_draw_bitmap_callbacks(display, &draw, NULL));
    } else {
        ESP_LOGW(TAG, "no memory to draw in pieces; drawing whole strips");
    }
    ESP_LOGI(TAG, "display %dx%d and touch started, brightness %d%%", BSP_LCD_H_RES, BSP_LCD_V_RES, bsp_display_brightness_get());

    bsp_display_lock(-1);
    lv_obj_t *screen = lv_screen_active();
    lv_obj_set_flex_flow(screen, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(screen, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(screen, 14, 0);
    lv_obj_set_style_bg_opa(screen, LV_OPA_COVER, 0);
    lv_obj_set_scrollable(screen, false);
    lv_obj_add_event_cb(screen, on_press, LV_EVENT_PRESSED, NULL);
    lv_obj_add_event_cb(screen, on_press, LV_EVENT_RELEASED, NULL);
    lv_obj_add_event_cb(screen, on_press, LV_EVENT_PRESS_LOST, NULL);

    /* The column in the middle of the glass, top to bottom: the word, the voice meter, the line
     * under it and the Private marker. render() hides what a screen does not use. Widths keep each
     * inside the 466-pixel circle. */
    s_word = lv_label_create(screen);
    lv_obj_set_width(s_word, 380);
    lv_obj_set_style_text_font(s_word, &lv_font_montserrat_48, 0);
    vu_create(screen);
    s_detail = lv_label_create(screen);
    lv_obj_set_width(s_detail, 340);
    lv_obj_set_style_text_font(s_detail, &lv_font_montserrat_28, 0);
    lv_obj_set_style_text_opa(s_detail, LV_OPA_90, 0);
    s_private = lv_label_create(screen);
    lv_obj_set_style_text_font(s_private, &lv_font_montserrat_20, 0);
    lv_obj_set_style_text_opa(s_private, LV_OPA_80, 0);
    lv_label_set_text_static(s_private, "Private"); /* plain words: nothing here is a button */
    lv_obj_t *lines[] = {s_word, s_detail};
    for (int i = 0; i < 2; i++) {
        lv_obj_set_style_text_align(lines[i], LV_TEXT_ALIGN_CENTER, 0);
        lv_label_set_long_mode(lines[i], LV_LABEL_LONG_MODE_WRAP);
    }

    pair_create(screen);
    spinner_create(screen);
    settings_create(screen);
    setup_create(screen);
    s_curtain = lv_obj_create(screen);
    lv_obj_remove_style_all(s_curtain);
    lv_obj_set_floating(s_curtain, true);
    lv_obj_set_size(s_curtain, LV_PCT(100), LV_PCT(100));
    lv_obj_add_event_cb(s_curtain, on_wake_touch, LV_EVENT_PRESSED, NULL);

    power_poll(NULL);
    upper_start();
    render(NULL);
    lv_timer_create(render, 20, NULL);
    lv_timer_create(power_poll, POWER_POLL_MS, NULL);
    lv_timer_create(animate, ANIMATE_MS, NULL);
    lv_timer_create(upper_poll, UPPER_POLL_MS, NULL);
    bsp_display_unlock();
}
