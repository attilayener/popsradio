#include "ui.h"

#include <stdio.h>
#include <string.h>

#include "bsp/esp-bsp.h"
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#include "audio.h"
#include "pr_version.h"

static const char *TAG = "ui";

typedef enum { DETAIL_NONE, DETAIL_LINK, DETAIL_CHANNEL, DETAIL_TALKER, DETAIL_TALKER_IS_TALKING } detail_kind;

/* The same words and colours as the R1 app's State enum (android MainActivity.kt). The built-in
 * Montserrat has no ellipsis and no middle dot, so three full stops and a bullet stand in. */
#define SCREEN_CONNECTING (PR_LISTENING + 1)
static const struct {
    const char *word;
    uint32_t colour;
    detail_kind detail;
} SCREENS[] = {
    [PR_NO_LINK] = {"NOT\nCONNECTED", 0xC77C02, DETAIL_LINK},
    [PR_READY] = {"READY", 0x4A4A4A, DETAIL_CHANNEL},
    [PR_REQUESTING] = {"...", 0x6A6A6A, DETAIL_NONE},
    [PR_TALKING] = {"TALKING", 0xC62828, DETAIL_NONE},
    [PR_WAIT] = {"WAIT", 0xC77C02, DETAIL_TALKER_IS_TALKING},
    [PR_LISTENING] = {"LISTENING", 0x2E7D32, DETAIL_TALKER},
    [SCREEN_CONNECTING] = {"CONNECTING", 0x555555, DETAIL_LINK},
};

/* What to show next. Other tasks only write here, under s_lock, and the LVGL task picks it up on
 * a timer: a full-screen redraw holds the LVGL lock for tens of milliseconds, and the session task
 * must not wait that long in the middle of a Turn. */
static SemaphoreHandle_t s_lock;
static session_view s_view = {.state = PR_NO_LINK};
static bool s_wifi_up, s_changed = true;

static lv_obj_t *s_word, *s_detail;
static void (*s_on_touch)(bool down);

static void render(lv_timer_t *timer) {
    static bool ever_linked;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    bool changed = s_changed, wifi_up = s_wifi_up;
    const session_view view = s_view;
    s_changed = false;
    xSemaphoreGive(s_lock);
    if (!changed) return;

    if (view.state != PR_NO_LINK) ever_linked = true;
    int screen = view.state == PR_NO_LINK && !ever_linked ? SCREEN_CONNECTING : (int)view.state;

    char detail[80] = "";
    switch (SCREENS[screen].detail) {
    case DETAIL_NONE:
        break;
    case DETAIL_LINK:
        strlcpy(detail, wifi_up ? view.detail : "Wi-Fi...", sizeof detail);
        break;
    case DETAIL_CHANNEL:
        snprintf(detail, sizeof detail, "#%s \xE2\x80\xA2 %s", CONFIG_PR_CHANNEL, CONFIG_PR_NAME);
        break;
    case DETAIL_TALKER:
        strlcpy(detail, view.talker, sizeof detail);
        break;
    case DETAIL_TALKER_IS_TALKING:
        if (view.talker[0]) snprintf(detail, sizeof detail, "%s is talking", view.talker);
        break;
    }

    lv_obj_set_style_bg_color(lv_screen_active(), lv_color_hex(SCREENS[screen].colour), 0);
    lv_label_set_text(s_word, SCREENS[screen].word);
    lv_label_set_text(s_detail, detail);

    char word[16];
    strlcpy(word, SCREENS[screen].word, sizeof word);
    for (char *c = word; *c; c++) {
        if (*c == '\n') *c = ' ';
    }
    ESP_LOGI(TAG, "screen: %s %s", word, detail);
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

static void on_press(lv_event_t *e) {
    bool down = lv_event_get_code(e) == LV_EVENT_PRESSED;
    ESP_LOGI(TAG, "touch %s", down ? "down" : "up");
    s_on_touch(down);
}

/* ---- volume and microphone gain: a row of minus, value, plus near the top and the bottom of the
 * circle. The buttons take their own touches, so they never press the talk button; everywhere
 * else on the screen still does. */

typedef enum { CTL_VOLUME, CTL_MIC } control;
static const struct {
    control which;
    int step;
} CTL_STEPS[] = {{CTL_VOLUME, -5}, {CTL_VOLUME, 5}, {CTL_MIC, -3}, {CTL_MIC, 3}};
static lv_obj_t *s_ctl_value[2];

static void ctl_show(control which) {
    if (which == CTL_VOLUME) lv_label_set_text_fmt(s_ctl_value[which], "Vol %d", audio_volume());
    else lv_label_set_text_fmt(s_ctl_value[which], "Mic %d", audio_mic_gain());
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

static void ctl_row(lv_obj_t *screen, control which, lv_align_t align, int y) {
    lv_obj_t *row = lv_obj_create(screen);
    lv_obj_remove_style_all(row);
    lv_obj_add_flag(row, LV_OBJ_FLAG_FLOATING);
    lv_obj_remove_flag(row, LV_OBJ_FLAG_CLICKABLE); /* between the buttons is still the talk button */
    lv_obj_set_size(row, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    for (int i = 0; i < 3; i++) {
        if (i == 1) {
            s_ctl_value[which] = lv_label_create(row);
            lv_obj_set_width(s_ctl_value[which], 110);
            lv_obj_set_style_text_font(s_ctl_value[which], &lv_font_montserrat_20, 0);
            lv_obj_set_style_text_color(s_ctl_value[which], lv_color_white(), 0);
            lv_obj_set_style_text_align(s_ctl_value[which], LV_TEXT_ALIGN_CENTER, 0);
            ctl_show(which);
            continue;
        }
        lv_obj_t *button = lv_button_create(row);
        lv_obj_set_size(button, 64, 56);
        lv_obj_set_style_bg_color(button, lv_color_white(), 0);
        lv_obj_set_style_bg_opa(button, LV_OPA_30, 0);
        lv_obj_set_style_shadow_width(button, 0, 0);
        lv_obj_set_style_radius(button, 16, 0);
        void *step = (void *)&CTL_STEPS[which * 2 + (i == 2)];
        lv_obj_add_event_cb(button, on_ctl, LV_EVENT_SHORT_CLICKED, step);
        lv_obj_add_event_cb(button, on_ctl, LV_EVENT_LONG_PRESSED_REPEAT, step);
        lv_obj_t *sign = lv_label_create(button);
        lv_obj_set_style_text_font(sign, &lv_font_montserrat_28, 0);
        lv_label_set_text_static(sign, i == 2 ? "+" : "-");
        lv_obj_center(sign);
    }
    lv_obj_align(row, align, 0, y);
}

/* The BSP leaves the AXP2101 power chip alone, so the panel only lights if its rails are already
 * on. xiaozhi's board file for this board runs everything from DC1 at 3.3 V plus ALDO1 at 3.3 V
 * with every other rail off; this turns those two on if they are not, switches nothing off, and
 * logs what it found for the next person chasing a dark screen. */
static void power_rails_on(void) {
    enum { DCDC_ON = 0x80, DC1_VOLTS = 0x82, LDO_ON = 0x90, ALDO1_VOLTS = 0x92 };
    const i2c_device_config_t dev_cfg = {.device_address = 0x34, .scl_speed_hz = 100000};
    i2c_master_dev_handle_t pmic;
    if (i2c_master_bus_add_device(bsp_i2c_get_handle(), &dev_cfg, &pmic) != ESP_OK) {
        ESP_LOGE(TAG, "AXP2101: no I2C device");
        return;
    }
    uint8_t found[4] = {0};
    const uint8_t regs[4] = {DCDC_ON, DC1_VOLTS, LDO_ON, ALDO1_VOLTS};
    for (int i = 0; i < 4; i++) {
        if (i2c_master_transmit_receive(pmic, &regs[i], 1, &found[i], 1, 100) != ESP_OK) {
            ESP_LOGE(TAG, "AXP2101: no answer reading 0x%02X, rails left alone", regs[i]);
            i2c_master_bus_rm_device(pmic);
            return;
        }
    }
    ESP_LOGI(TAG, "AXP2101 found: DCDC on 0x%02X, DC1 volts 0x%02X, LDO on 0x%02X, ALDO1 volts 0x%02X", found[0], found[1],
             found[2], found[3]);
    if (!(found[2] & 0x01)) {
        const uint8_t volts[] = {ALDO1_VOLTS, (3300 - 500) / 100}, on[] = {LDO_ON, found[2] | 0x01};
        i2c_master_transmit(pmic, volts, sizeof volts, 100);
        i2c_master_transmit(pmic, on, sizeof on, 100);
        ESP_LOGW(TAG, "AXP2101: ALDO1 was off, now on at 3.3 V");
    }
    if (!(found[0] & 0x01)) {
        const uint8_t on[] = {DCDC_ON, found[0] | 0x01};
        i2c_master_transmit(pmic, on, sizeof on, 100);
        ESP_LOGW(TAG, "AXP2101: DC1 was off, now on");
    }
    i2c_master_bus_rm_device(pmic);
}

void ui_start(void (*on_touch)(bool down)) {
    s_on_touch = on_touch;
    s_lock = xSemaphoreCreateMutex();
    ESP_ERROR_CHECK(bsp_i2c_init());
    power_rails_on();
    lv_display_t *display = bsp_display_start();
    if (!display) {
        ESP_LOGE(TAG, "display did not start; BOOT still works as the talk button");
        return;
    }
    ESP_LOGI(TAG, "display %dx%d and touch started, brightness %d%%", BSP_LCD_H_RES, BSP_LCD_V_RES, bsp_display_brightness_get());

    bsp_display_lock(-1);
    lv_obj_t *screen = lv_screen_active();
    lv_obj_set_flex_flow(screen, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(screen, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(screen, 18, 0);
    lv_obj_set_style_bg_opa(screen, LV_OPA_COVER, 0);
    lv_obj_set_scrollable(screen, false);
    lv_obj_add_event_cb(screen, on_press, LV_EVENT_PRESSED, NULL);
    lv_obj_add_event_cb(screen, on_press, LV_EVENT_RELEASED, NULL);

    /* Widths keep both lines inside the 466-pixel circle when they sit near its middle. */
    s_word = lv_label_create(screen);
    lv_obj_set_width(s_word, 380);
    lv_obj_set_style_text_font(s_word, &lv_font_montserrat_48, 0);
    s_detail = lv_label_create(screen);
    lv_obj_set_width(s_detail, 340);
    lv_obj_set_style_text_font(s_detail, &lv_font_montserrat_28, 0);
    lv_obj_t *labels[] = {s_word, s_detail};
    for (int i = 0; i < 2; i++) {
        lv_obj_set_style_text_color(labels[i], lv_color_white(), 0);
        lv_obj_set_style_text_align(labels[i], LV_TEXT_ALIGN_CENTER, 0);
        lv_label_set_long_mode(labels[i], LV_LABEL_LONG_MODE_WRAP);
    }

    /* Which build this is, small and dim at the foot of the circle. It floats, so the two lines
     * above stay centred. */
    lv_obj_t *version = lv_label_create(screen);
    lv_obj_add_flag(version, LV_OBJ_FLAG_FLOATING);
    lv_obj_set_width(version, 240);
    lv_obj_set_style_text_font(version, &lv_font_montserrat_14, 0);
    lv_obj_set_style_text_color(version, lv_color_white(), 0);
    lv_obj_set_style_text_opa(version, LV_OPA_60, 0);
    lv_obj_set_style_text_align(version, LV_TEXT_ALIGN_CENTER, 0);
    lv_label_set_long_mode(version, LV_LABEL_LONG_MODE_WRAP);
    lv_label_set_text_static(version, PR_VERSION);
    lv_obj_align(version, LV_ALIGN_BOTTOM_MID, 0, -30);

    /* Rows this far in from the edge fit inside the circle. */
    ctl_row(screen, CTL_VOLUME, LV_ALIGN_TOP_MID, 56);
    ctl_row(screen, CTL_MIC, LV_ALIGN_BOTTOM_MID, -56);

    render(NULL);
    lv_timer_create(render, 20, NULL);
    bsp_display_unlock();
}
