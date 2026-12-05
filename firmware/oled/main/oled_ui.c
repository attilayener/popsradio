#include "oled_ui.h"

#include <string.h>

/* Montserrat sizes the screens use, largest first, so a word too wide for its space can step down. */
static const struct {
    const lv_font_t *font;
    int px;
} FONTS[] = {
    {&lv_font_montserrat_30, 30}, {&lv_font_montserrat_28, 28}, {&lv_font_montserrat_26, 26},
    {&lv_font_montserrat_24, 24}, {&lv_font_montserrat_22, 22}, {&lv_font_montserrat_20, 20},
    {&lv_font_montserrat_18, 18}, {&lv_font_montserrat_16, 16}, {&lv_font_montserrat_14, 14},
    {&lv_font_montserrat_12, 12}, {&lv_font_montserrat_10, 10},
};

static lv_color_t ink(bool lit) { return lit ? lv_color_white() : lv_color_black(); }

/* s with its capital tops at y, in the largest size up to px that fits maxw. Centred when x < 0. */
static void text_fit(lv_obj_t *parent, const char *s, int y, int px, int x, bool lit, int maxw) {
    int i = 0;
    lv_point_t size;
    while (FONTS[i].px > px) i++;
    for (;; i++) {
        lv_text_get_size(&size, s, FONTS[i].font, 0, 0, LV_COORD_MAX, LV_TEXT_FLAG_NONE);
        if (size.x <= maxw || i == (int)(sizeof FONTS / sizeof FONTS[0]) - 1) break;
    }
    const lv_font_t *font = FONTS[i].font;
    lv_font_glyph_dsc_t cap;
    lv_font_get_glyph_dsc(font, &cap, 'H', 0);
    /* A label's y is the top of its line box; the mock places the top of the capitals. */
    int cap_top = font->line_height - font->base_line - cap.ofs_y - cap.box_h;
    if (x < 0) x = (OLED_W - size.x) / 2;
    /* The OLED_LIT threshold thickens lit text and thins dark text, which breaks up. Dark text is
     * drawn twice, a pixel apart, to stand as heavy as lit text. */
    for (int dx = 0; dx <= !lit; dx++) {
        lv_obj_t *label = lv_label_create(parent);
        lv_label_set_text(label, s);
        lv_obj_set_style_text_font(label, font, 0);
        lv_obj_set_style_text_color(label, ink(lit), 0);
        lv_obj_set_pos(label, x + dx, y - cap_top);
    }
}

static void text(lv_obj_t *parent, const char *s, int y, int px, int x, bool lit) {
    text_fit(parent, s, y, px, x, lit, OLED_W - 4);
}

/* A lit rectangle from x1, y1 to x2, y2 inclusive. */
static lv_obj_t *box(lv_obj_t *parent, int x1, int y1, int x2, int y2) {
    lv_obj_t *obj = lv_obj_create(parent);
    /* With no theme a scrollable object still draws a 4 px black scrollbar down its right side. */
    lv_obj_set_scrollable(obj, false);
    lv_obj_set_pos(obj, x1, y1);
    lv_obj_set_size(obj, x2 - x1 + 1, y2 - y1 + 1);
    lv_obj_set_style_bg_color(obj, lv_color_white(), 0);
    lv_obj_set_style_bg_opa(obj, LV_OPA_COVER, 0);
    lv_obj_set_style_border_width(obj, 0, 0);
    lv_obj_set_style_radius(obj, 0, 0);
    return obj;
}

static void dark_box(lv_obj_t *parent, int x1, int y1, int x2, int y2) {
    lv_obj_set_style_bg_color(box(parent, x1, y1, x2, y2), lv_color_black(), 0);
}

/* Built from rectangles: at 5 px a round object thresholds into a ragged blob. */
static void dots(lv_obj_t *screen, int n, int current) {
    for (int i = 0; i < n; i++) {
        int x = OLED_W - 4 - (n - 1 - i) * 7, y = 2;
        if (i == current) {
            box(screen, x - 1, y, x + 1, y + 4);
            box(screen, x - 2, y + 1, x + 2, y + 3);
        } else {
            box(screen, x - 1, y, x + 1, y);
            box(screen, x - 1, y + 4, x + 1, y + 4);
            box(screen, x - 2, y + 1, x - 2, y + 3);
            box(screen, x + 2, y + 1, x + 2, y + 3);
        }
    }
}

static void one_mode(lv_obj_t *screen, const char *mode, int current, const char *choice, const char *under) {
    text(screen, mode, 1, 10, 2, true);
    dots(screen, 4, current);
    box(screen, 0, 12, OLED_W - 1, 12);
    text(screen, choice, 20, 30, -1, true);
    text(screen, under, 53, 10, -1, true);
}

static void talk_state(lv_obj_t *screen, const char *word, const char *detail) {
    text(screen, word, detail ? 8 : 18, 26, -1, true);
    if (detail) text(screen, detail, 46, 12, -1, true);
}

static void draw_designed_row(lv_obj_t *screen) {
    static const char *const MODES[] = {"TALK", "FM", "NET", "PLAY"};
    static const char *const NAMES[] = {"CHRIS", "FAMILY", "NURSE"};
    int slot = OLED_W / 4;
    for (int i = 0; i < 4; i++) {
        lv_point_t size;
        lv_text_get_size(&size, MODES[i], &lv_font_montserrat_10, 0, 0, LV_COORD_MAX, LV_TEXT_FLAG_NONE);
        if (i == 0) box(screen, 1, 0, slot - 2, 12);
        text(screen, MODES[i], 3, 10, i * slot + (slot - size.x) / 2, i != 0);
    }
    box(screen, 0, 14, OLED_W - 1, 14);
    for (int i = 0; i < 3; i++) {
        int y = 18 + i * 15;
        if (i == 1) box(screen, 2, y - 2, OLED_W - 3, y + 11);
        text(screen, NAMES[i], y, 13, -1, i != 1);
    }
}

static void draw_talk(lv_obj_t *screen) { one_mode(screen, "TALK", 0, "FAMILY", "Hold the button to talk"); }
static void draw_fm(lv_obj_t *screen) { one_mode(screen, "FM", 1, "Channel 1", "Concert FM"); }
static void draw_play(lv_obj_t *screen) { one_mode(screen, "PLAY", 3, "Pong", "Lay me on my back"); }

static void draw_talking(lv_obj_t *screen) {
    static const uint8_t LEVELS[] = {2, 3, 5, 8, 12, 9, 14, 16, 11, 7, 13, 15, 10, 6, 4, 3, 2};
    enum { BARS = sizeof LEVELS, BAR_W = 5, GAP = 2 };
    lv_obj_set_style_bg_color(screen, lv_color_white(), 0);
    text(screen, "TALKING", 8, 26, -1, false);
    int x0 = (OLED_W - (BARS * (BAR_W + GAP) - GAP)) / 2;
    for (int i = 0; i < BARS; i++) {
        int x = x0 + i * (BAR_W + GAP);
        dark_box(screen, x, 60 - LEVELS[i], x + BAR_W - 1, 60);
    }
}

static void draw_listening(lv_obj_t *screen) { talk_state(screen, "LISTENING", "Chris"); }
static void draw_wait(lv_obj_t *screen) { talk_state(screen, "WAIT", "Chris is talking"); }

static void draw_not_connected(lv_obj_t *screen) {
    text(screen, "NOT", 4, 22, -1, true);
    text(screen, "CONNECTED", 24, 22, -1, true);
    text(screen, "Press to try again", 50, 10, -1, true);
}

static void draw_chess(lv_obj_t *screen) {
    int mid = OLED_W / 2, arrow = OLED_W * 3 / 4;
    box(screen, mid, 0, mid, OLED_H - 1);
    text_fit(screen, "4:37", 20, 24, 4, true, 58);
    box(screen, mid + 2, 14, OLED_W - 3, 50);
    text_fit(screen, "3:52", 20, 24, mid + 7, false, 56);
    for (int row = 0; row < 6; row++) box(screen, arrow - 5 + row, 3 + row, arrow + 5 - row, 3 + row);
}

static void draw_pong(lv_obj_t *screen) {
    for (int y = 0; y < OLED_H; y += 6) box(screen, OLED_W / 2, y, OLED_W / 2, y + 2);
    text(screen, "3", 2, 14, OLED_W / 2 - 16, true);
    text(screen, "5", 2, 14, OLED_W / 2 + 8, true);
    box(screen, 3, 22, 5, 37);
    box(screen, OLED_W - 6, 30, OLED_W - 4, 45);
    box(screen, 84, 40, 87, 43);
}

const oled_screen OLED_SCREENS[] = {
    {"Talk, every mode in a row", draw_designed_row},
    {"Talk, one mode at a time", draw_talk},
    {"FM, one mode at a time", draw_fm},
    {"Play, one mode at a time", draw_play},
    {"TALKING", draw_talking},
    {"LISTENING", draw_listening},
    {"WAIT", draw_wait},
    {"NOT CONNECTED", draw_not_connected},
    {"Chess clock", draw_chess},
    {"Pong", draw_pong},
};
const int OLED_SCREEN_COUNT = sizeof OLED_SCREENS / sizeof OLED_SCREENS[0];

void oled_ui_show(int screen) {
    lv_obj_t *s = lv_screen_active();
    lv_obj_clean(s);
    lv_obj_set_scrollable(s, false);
    lv_obj_set_style_bg_color(s, lv_color_black(), 0);
    lv_obj_set_style_bg_opa(s, LV_OPA_COVER, 0);
    OLED_SCREENS[screen].draw(s);
}

void oled_ui_to_pages(const uint8_t grey[OLED_W * OLED_H], uint8_t pages[OLED_W * OLED_H / 8]) {
    memset(pages, 0, OLED_W * OLED_H / 8);
    for (int y = 0; y < OLED_H; y++)
        for (int x = 0; x < OLED_W; x++)
            if (grey[y * OLED_W + x] >= OLED_LIT) pages[y / 8 * OLED_W + x] |= 1 << (y % 8);
}
