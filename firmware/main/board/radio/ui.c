#include "ui.h"

#include <stdio.h>
#include <string.h>

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#include "lcd.h"
#include "pr_version.h"

static const char *TAG = "ui";

typedef enum { DETAIL_NONE, DETAIL_LINK, DETAIL_PRESS_AGAIN, DETAIL_CLOSED, DETAIL_TALKER, DETAIL_TALKER_IS_TALKING } detail_kind;

/* The words and rules of docs/client-behaviour.md, as the puck has them, in black and white. Where
 * another Radio has a colour, this one has the word. The four that ask to be noticed, where the
 * others go red, green or amber, turn the band round the word white with black letters. The rest
 * are white on black. The built-in Montserrat has no ellipsis, so three full stops stand in. */
#define SCREEN_CONNECTING (PR_LISTENING + 1)
#define SCREEN_CLOSED (PR_LISTENING + 2)
#define DROP_GRACE_MS 2000 /* a drop keeps the screen this long while the Radio rejoins */
static const struct {
    const char *word;
    const lv_font_t *font; /* the biggest that fits each line of the word across 320 pixels */
    detail_kind detail;
    bool lit; /* black on white */
} SCREENS[] = {
    [PR_NO_LINK] = {"NOT\nCONNECTED", &lv_font_montserrat_40, DETAIL_PRESS_AGAIN, true},
    [PR_READY] = {"READY", &lv_font_montserrat_48, DETAIL_NONE},
    [PR_REQUESTING] = {"...", &lv_font_montserrat_48, DETAIL_NONE},
    [PR_TALKING] = {"TALKING", &lv_font_montserrat_48, DETAIL_NONE, true},
    [PR_WAIT] = {"WAIT", &lv_font_montserrat_48, DETAIL_TALKER_IS_TALKING, true},
    [PR_LISTENING] = {"LISTENING", &lv_font_montserrat_48, DETAIL_TALKER, true},
    [SCREEN_CONNECTING] = {"CONNECTING", &lv_font_montserrat_40, DETAIL_LINK},
    [SCREEN_CLOSED] = {"CLOSED", &lv_font_montserrat_48, DETAIL_CLOSED},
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

/* What to show next. Other tasks only write here, under s_lock, and the LVGL task picks it up on
 * a timer, as on the puck: a full-screen redraw takes tens of milliseconds, and the session task
 * must not wait that long in the middle of a Turn. */
static SemaphoreHandle_t s_lock;
static session_view s_view = {.state = PR_NO_LINK};
static bool s_wifi_up, s_closed, s_changed = true;
static char s_modes[UI_MAX_MODES][UI_NAME_LEN], s_channels[UI_MAX_CHANNELS][UI_NAME_LEN];
static int s_mode_count, s_mode, s_channel_count, s_channel;

static lv_obj_t *s_mode_row, *s_mode_label[UI_MAX_MODES];
static lv_obj_t *s_band, *s_word, *s_detail, *s_private, *s_version;
static lv_obj_t *s_list_row[LIST_ROWS];

static void light(bool busy) {
    static int lit = -1;
    if (busy) lv_display_trigger_activity(NULL);
    int percent = lv_display_get_inactive_time(NULL) >= DIM_AFTER_MS ? DIM_PERCENT : LIT_PERCENT;
    if (percent == lit) return;
    lit = percent;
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
    static bool was_on, was_held, pressed_off, in_grace;
    static uint32_t dropped_at;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool changed = s_changed, wifi_up = s_wifi_up, closed = s_closed;
    const session_view view = s_view;
    s_changed = false;
    if (changed) {
        draw_modes();
        draw_channels();
    }
    xSemaphoreGive(s_lock);
    light(view.held || view.state > PR_READY);

    /* Off the Channel, as on the puck: CONNECTING; NOT CONNECTED only while a press made off the
     * Channel is held; and a drop from being on keeps the screen for DROP_GRACE_MS first. A closed
     * Account reads CLOSED in place of CONNECTING, so nobody waits for a connection that won't
     * come. */
    bool on = view.state != PR_NO_LINK;
    if (on) {
        in_grace = false;
    } else if (was_on) {
        in_grace = true;
        dropped_at = lv_tick_get();
    }
    if (on || !view.held) pressed_off = false;
    else if (!was_held) pressed_off = true;
    was_on = on;
    was_held = view.held;

    int screen = (int)view.state;
    if (!on && !pressed_off) {
        if (in_grace && lv_tick_elaps(dropped_at) < DROP_GRACE_MS) return;
        changed = changed || in_grace; /* the grace just ran out: draw CONNECTING now */
        in_grace = false;
        screen = closed ? SCREEN_CLOSED : SCREEN_CONNECTING;
    }
    if (!changed) return;

    char detail[80] = "";
    switch (SCREENS[screen].detail) {
    case DETAIL_NONE:
        break;
    case DETAIL_LINK:
        strlcpy(detail, wifi_up ? view.detail : "Wi-Fi...", sizeof detail);
        break;
    case DETAIL_PRESS_AGAIN:
        strlcpy(detail, "Press again once connected", sizeof detail);
        break;
    case DETAIL_CLOSED:
        strlcpy(detail, "This Account isn't open just now. Ask its Owner.", sizeof detail);
        break;
    case DETAIL_TALKER:
        strlcpy(detail, view.talker, sizeof detail);
        break;
    case DETAIL_TALKER_IS_TALKING:
        if (view.talker[0]) snprintf(detail, sizeof detail, "%s is talking", view.talker);
        break;
    }

    bool lit = SCREENS[screen].lit;
    lv_obj_set_style_bg_opa(s_band, lit ? LV_OPA_COVER : LV_OPA_TRANSP, 0);
    lv_obj_set_style_text_color(s_band, lit ? lv_color_black() : lv_color_white(), 0);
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

void ui_set_closed(bool closed) {
    xSemaphoreTake(s_lock, portMAX_DELAY);
    s_changed = s_changed || s_closed != closed;
    s_closed = closed;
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
    lv_obj_set_floating(s_private, true);
    lv_obj_set_style_text_font(s_private, &lv_font_montserrat_14, 0);
    lv_label_set_text_static(s_private, "Private"); /* plain words: nothing here is a button */
    lv_obj_align(s_private, LV_ALIGN_TOP_RIGHT, -INSET, -6);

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


    render(NULL);
    lv_timer_create(render, 20, NULL);
    lcd_unlock();
}
