#include "ui.h"

#include <stdio.h>
#include <string.h>

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#include "lcd.h"
#include "pr_version.h"
#include "screen.h"

static const char *TAG = "ui";

/* The words and rules of docs/client-behaviour.md, as the puck has them, in black and white. Where
 * another Radio has a colour, this one has the word. The four that ask to be noticed, where the
 * others go red, green or amber, turn the band round the word white with black letters. The rest
 * are white on black. The built-in Montserrat has no ellipsis, so three full stops stand in. */
#define SCREEN_CONNECTING (PR_LISTENING + 1)
#define SCREEN_CLOSED (PR_LISTENING + 2)
static const struct {
    const char *word;
    const lv_font_t *font; /* the biggest that fits each line of the word across 320 pixels */
    pr_detail detail;
    bool white_band; /* black on white */
} SCREENS[] = {
    [PR_NO_LINK] = {"NOT\nCONNECTED", &lv_font_montserrat_40, PR_DETAIL_PRESS_AGAIN, true},
    [PR_READY] = {"READY", &lv_font_montserrat_48, PR_DETAIL_NONE},
    [PR_REQUESTING] = {"...", &lv_font_montserrat_48, PR_DETAIL_NONE},
    [PR_TALKING] = {"TALKING", &lv_font_montserrat_48, PR_DETAIL_NONE, true},
    [PR_WAIT] = {"WAIT", &lv_font_montserrat_48, PR_DETAIL_TALKER_IS_TALKING, true},
    [PR_LISTENING] = {"LISTENING", &lv_font_montserrat_48, PR_DETAIL_TALKER, true},
    [SCREEN_CONNECTING] = {"CONNECTING", &lv_font_montserrat_40, PR_DETAIL_LINK},
    [SCREEN_CLOSED] = {"CLOSED", &lv_font_montserrat_48, PR_DETAIL_CLOSED},
};

/* The backlight. It dims, and never goes dark: the radio has no glass to touch awake, and it has
 * to be readable at the bedside. Lit again by a held button or a Turn. Tune both on the bench. */
#define DIM_AFTER_MS 30000
#define LIT_PERCENT 100
#define DIM_PERCENT 15

/* Sizes, in pixels of the 320 x 240 panel. */
#define MODE_ROW_HEIGHT 34
#define LIST_ROW_HEIGHT 40
#define LIST_ROWS 3 /* the current Channel, with the one before and the one after */
#define INSET 8
#define QR_SIZE 176 /* with its quiet zone, as on the puck: easy for a phone across a table */

/* What to show next. Other tasks only write here, under s_lock, and the LVGL task picks it up on
 * a timer, as on the puck: a full-screen redraw takes tens of milliseconds, and the session task
 * must not wait that long in the middle of a Turn. */
static SemaphoreHandle_t s_lock;
static session_view s_view = {.state = PR_NO_LINK};
static bool s_wifi_up, s_changed = true;
static char s_modes[UI_MAX_MODES][UI_NAME_LEN], s_channels[UI_MAX_CHANNELS][UI_NAME_LEN];
static int s_mode_count, s_mode, s_channel_count, s_channel;
static bool s_pairing;                     /* the pairing screen is up */
static char s_pair_code[8], s_pair_qr[256]; /* an empty code: still asking for one */

static lv_obj_t *s_mode_row, *s_mode_label[UI_MAX_MODES];
static lv_obj_t *s_band, *s_word, *s_detail, *s_private, *s_version;
static lv_obj_t *s_list_row[LIST_ROWS];
static lv_obj_t *s_pair, *s_pair_code_label, *s_pair_qr_code;

static void light(bool busy) {
    static int shown = -1;
    if (busy) lv_display_trigger_activity(NULL);
    int percent = lv_display_get_inactive_time(NULL) >= DIM_AFTER_MS ? DIM_PERCENT : LIT_PERCENT;
    if (percent == shown) return;
    shown = percent;
    lcd_backlight(percent);
    ESP_LOGI(TAG, "backlight %d%%", percent);
}

/* Black on white for the one that's picked, white on black for the rest. */
static void pick(lv_obj_t *label, bool picked) {
    lv_obj_set_style_bg_opa(label, picked ? LV_OPA_COVER : LV_OPA_TRANSP, 0);
    lv_obj_set_style_text_color(label, picked ? lv_color_black() : lv_color_white(), 0);
}

static void draw_modes(void) {
    lv_obj_set_hidden(s_mode_row, s_mode_count <= 1);
    for (int i = 0; i < UI_MAX_MODES; i++) {
        lv_obj_set_hidden(s_mode_label[i], i >= s_mode_count);
        if (i >= s_mode_count) continue;
        lv_label_set_text(s_mode_label[i], s_modes[i]);
        pick(s_mode_label[i], i == s_mode);
    }
}

/* The current Channel always sits on the middle row, so the highlight stays still and the names
 * move past it. With three or more the list goes round, as the Select knob does. */
static void draw_channels(void) {
    for (int row = 0; row < LIST_ROWS; row++) {
        int at = s_channel + row - LIST_ROWS / 2;
        if (s_channel_count >= LIST_ROWS) at = (at + s_channel_count) % s_channel_count;
        bool shown = s_channel_count > 0 && at >= 0 && at < s_channel_count;
        lv_label_set_text(s_list_row[row], shown ? s_channels[at] : "");
        pick(s_list_row[row], shown && at == s_channel);
    }
}

static void render(lv_timer_t *timer) {
    static pr_screen s_off; /* zero is pr_screen_init's start */
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool changed = s_changed, wifi_up = s_wifi_up;
    const session_view view = s_view;
    s_changed = false;
    if (changed) {
        draw_modes();
        draw_channels();
    }
    const bool pairing = s_pairing;
    char code[sizeof s_pair_code], qr[sizeof s_pair_qr];
    strlcpy(code, s_pair_code, sizeof code);
    strlcpy(qr, s_pair_qr, sizeof qr);
    xSemaphoreGive(s_lock);
    /* The pairing screen stays lit: someone is reading the code off it. */
    light(view.held || view.state > PR_READY || pairing);

    if (changed) {
        lv_obj_set_hidden(s_pair, !pairing);
        if (pairing) {
            lv_label_set_text(s_pair_code_label, code[0] ? code : "...");
            lv_obj_set_hidden(s_pair_qr_code, !code[0]);
            if (code[0]) lv_qrcode_update(s_pair_qr_code, qr, (uint32_t)strlen(qr));
            ESP_LOGI(TAG, "screen: pairing %s", code[0] ? code : "(waiting for a code)");
        }
    }

    /* Off the Channel, as core/screen.h has it for every Radio: CONNECTING; NOT CONNECTED only
     * while a press made off the Channel is held; a drop from being on keeps the screen for a
     * moment first; and CLOSED while the Account is closed, so nobody waits for a connection
     * that won't come. */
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
    const pr_detail_facts facts = {wifi_up, view.detail, view.talker, "", ""};
    pr_detail_line(SCREENS[screen].detail, &facts, detail, sizeof detail);

    bool white_band = SCREENS[screen].white_band;
    lv_obj_set_style_bg_opa(s_band, white_band ? LV_OPA_COVER : LV_OPA_TRANSP, 0);
    lv_obj_set_style_text_color(s_band, white_band ? lv_color_black() : lv_color_white(), 0);
    lv_obj_set_style_text_font(s_word, SCREENS[screen].font, 0);
    lv_label_set_text(s_word, SCREENS[screen].word);
    lv_label_set_text(s_detail, detail);
    lv_obj_set_hidden(s_detail, !detail[0]);
    lv_obj_set_hidden(s_private, !on || !view.private_on);
    lv_obj_set_hidden(s_version, screen != SCREEN_CONNECTING);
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

void ui_set_wifi(bool up) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_changed = s_changed || s_wifi_up != up;
    s_wifi_up = up;
    xSemaphoreGive(s_lock);
}

/* Copies up to `max` names into `into`, each cut to fit. */
static int copy_names(char into[][UI_NAME_LEN], int max, const char *const *names, int count) {
    if (count > max) count = max;
    for (int i = 0; i < count; i++) strlcpy(into[i], names[i], UI_NAME_LEN);
    return count;
}

void ui_set_modes(const char *const *labels, int count, int current) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_mode_count = copy_names(s_modes, UI_MAX_MODES, labels, count);
    s_mode = current;
    s_changed = true;
    xSemaphoreGive(s_lock);
}

void ui_set_channels(const char *const *names, int count, int current) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_channel_count = copy_names(s_channels, UI_MAX_CHANNELS, names, count);
    s_channel = current;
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

/* The pairing screen: the whole panel, over the rest. The QR code on the left, the words and the
 * code on the right, white on black like every other screen. */
static void pairing_start(lv_obj_t *screen) {
    s_pair = lv_obj_create(screen);
    lv_obj_remove_style_all(s_pair);
    lv_obj_set_floating(s_pair, true);
    lv_obj_set_size(s_pair, LV_PCT(100), LV_PCT(100));
    lv_obj_set_style_bg_color(s_pair, lv_color_black(), 0);
    lv_obj_set_style_bg_opa(s_pair, LV_OPA_COVER, 0);
    lv_obj_set_flex_flow(s_pair, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(s_pair, LV_FLEX_ALIGN_SPACE_EVENLY, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_scrollable(s_pair, false);
    lv_obj_set_hidden(s_pair, true);

    s_pair_qr_code = lv_qrcode_create(s_pair);
    lv_qrcode_set_size(s_pair_qr_code, QR_SIZE);
    lv_qrcode_set_dark_color(s_pair_qr_code, lv_color_black());
    lv_qrcode_set_light_color(s_pair_qr_code, lv_color_white());
    lv_qrcode_set_quiet_zone(s_pair_qr_code, true);

    lv_obj_t *words = lv_obj_create(s_pair);
    lv_obj_remove_style_all(words);
    lv_obj_set_size(words, LCD_H_RES - QR_SIZE - 3 * INSET, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(words, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(words, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_START);
    lv_obj_set_style_pad_row(words, 12, 0);
    lv_obj_t *ask = lv_label_create(words);
    lv_obj_set_width(ask, LV_PCT(100));
    lv_obj_set_style_text_font(ask, &lv_font_montserrat_20, 0);
    lv_label_set_long_mode(ask, LV_LABEL_LONG_MODE_WRAP);
    lv_label_set_text_static(ask, "Ask an Admin to add this Radio");
    /* "K7P 2XM" breaks at its space, a group of three to a line. */
    s_pair_code_label = lv_label_create(words);
    lv_obj_set_width(s_pair_code_label, LV_PCT(100));
    lv_obj_set_style_text_font(s_pair_code_label, &lv_font_montserrat_40, 0);
    lv_obj_set_style_text_letter_space(s_pair_code_label, 2, 0);
    lv_label_set_long_mode(s_pair_code_label, LV_LABEL_LONG_MODE_WRAP);
}

/* A label in a box, the size of a row, that pick() can turn black on white. */
static lv_obj_t *box_label(lv_obj_t *parent, const lv_font_t *font) {
    lv_obj_t *label = lv_label_create(parent);
    lv_obj_set_style_text_font(label, font, 0);
    lv_obj_set_style_bg_color(label, lv_color_white(), 0);
    lv_obj_set_style_radius(label, 4, 0);
    lv_label_set_long_mode(label, LV_LABEL_LONG_MODE_DOTS);
    pick(label, false);
    return label;
}

void ui_start(void) {
    s_lock = xSemaphoreCreateMutex();
    lv_display_t *display = lcd_start();
    if (!display) {
        ESP_LOGE(TAG, "the screen did not start; the radio works without it");
        return;
    }

    lcd_lock();
    /* Top to bottom: the mode row, the band with the state word and the line under it, and the
     * Channel list. render() hides what a screen doesn't use. */
    lv_obj_t *screen = lv_screen_active();
    lv_obj_remove_style_all(screen);
    lv_obj_set_style_bg_color(screen, lv_color_black(), 0);
    lv_obj_set_style_bg_opa(screen, LV_OPA_COVER, 0);
    lv_obj_set_style_text_color(screen, lv_color_white(), 0);
    lv_obj_set_flex_flow(screen, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_scrollable(screen, false);

    s_mode_row = lv_obj_create(screen);
    lv_obj_remove_style_all(s_mode_row);
    lv_obj_set_size(s_mode_row, LV_PCT(100), MODE_ROW_HEIGHT);
    lv_obj_set_flex_flow(s_mode_row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(s_mode_row, LV_FLEX_ALIGN_SPACE_EVENLY, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_border_side(s_mode_row, LV_BORDER_SIDE_BOTTOM, 0);
    lv_obj_set_style_border_width(s_mode_row, 2, 0);
    lv_obj_set_style_border_color(s_mode_row, lv_color_white(), 0);
    for (int i = 0; i < UI_MAX_MODES; i++) {
        s_mode_label[i] = box_label(s_mode_row, &lv_font_montserrat_20);
        lv_obj_set_style_pad_hor(s_mode_label[i], 8, 0);
        lv_obj_set_style_pad_ver(s_mode_label[i], 2, 0);
    }

    s_band = lv_obj_create(screen);
    lv_obj_remove_style_all(s_band);
    lv_obj_set_size(s_band, LV_PCT(100), LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(s_band, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(s_band, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_ver(s_band, 10, 0);
    lv_obj_set_style_pad_row(s_band, 2, 0);
    lv_obj_set_style_bg_color(s_band, lv_color_white(), 0);
    lv_obj_set_style_border_side(s_band, LV_BORDER_SIDE_BOTTOM, 0);
    lv_obj_set_style_border_width(s_band, 2, 0);
    lv_obj_set_style_border_color(s_band, lv_color_white(), 0);
    s_word = lv_label_create(s_band);
    lv_obj_set_style_text_align(s_word, LV_TEXT_ALIGN_CENTER, 0);
    s_detail = lv_label_create(s_band);
    lv_obj_set_width(s_detail, LCD_H_RES - 2 * INSET);
    lv_obj_set_style_text_font(s_detail, &lv_font_montserrat_20, 0);
    lv_obj_set_style_text_align(s_detail, LV_TEXT_ALIGN_CENTER, 0);
    lv_label_set_long_mode(s_detail, LV_LABEL_LONG_MODE_WRAP);
    s_version = lv_label_create(s_band);
    lv_obj_set_style_text_font(s_version, &lv_font_montserrat_14, 0);
    lv_label_set_text_static(s_version, PR_VERSION);
    s_private = lv_label_create(s_band);
    lv_obj_set_style_text_font(s_private, &lv_font_montserrat_20, 0);
    lv_label_set_text_static(s_private, "Private"); /* plain words: nothing here is a button */

    /* The list takes what's left, and clips the rows above and below the current one if it's
     * short of room. */
    lv_obj_t *list = lv_obj_create(screen);
    lv_obj_remove_style_all(list);
    lv_obj_set_width(list, LV_PCT(100));
    lv_obj_set_flex_grow(list, 1);
    lv_obj_set_flex_flow(list, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(list, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_scrollable(list, false);
    for (int row = 0; row < LIST_ROWS; row++) {
        s_list_row[row] = box_label(list, &lv_font_montserrat_28);
        lv_obj_set_size(s_list_row[row], LCD_H_RES - 2 * INSET, LIST_ROW_HEIGHT);
        lv_obj_set_style_pad_left(s_list_row[row], 12, 0);
        lv_obj_set_style_pad_top(s_list_row[row], (LIST_ROW_HEIGHT - lv_font_get_line_height(&lv_font_montserrat_28)) / 2, 0);
    }

    pairing_start(screen);

    render(NULL);
    lv_timer_create(render, 20, NULL);
    lcd_unlock();
}
