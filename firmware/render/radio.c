/* Draws the radio's screens on this computer, with no radio: the real main/board/radio/ui.c and the
 * real LVGL, drawing into memory in place of the 2.4 inch TFT. Writes one picture of every screen,
 * and checks that the word fits each and when the backlight dims. `make` here gives
 * radio-screens.png. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "lcd.h"
#include "ui.h"

enum { W = LCD_H_RES, H = LCD_V_RES, GAP = 24, COLS = 6, ROWS = 3 };
enum { SHEET_W = COLS * (W + GAP) + GAP, SHEET_H = ROWS * (H + GAP) + GAP };
#define SHEET_GREY 0x60 /* between the black and the white, so each screen's edge shows */

static uint8_t s_screen[W * H * 4];            /* what the panel would be showing: B, G, R, unused */
static uint8_t s_sheet[SHEET_W * SHEET_H * 3]; /* every screen side by side: B, G, R */

/* ---- the panel, as far as ui.c knows */

static void flush(lv_display_t *display, const lv_area_t *area, uint8_t *pixels) {
    int width = lv_area_get_width(area);
    for (int y = area->y1; y <= area->y2; y++, pixels += width * 4) memcpy(&s_screen[(y * W + area->x1) * 4], pixels, width * 4);
    lv_display_flush_ready(display);
}

lv_display_t *lcd_start(void) {
    static uint8_t draw[W * H * 4];
    lv_display_t *display = lv_display_create(W, H);
    lv_display_set_buffers(display, draw, NULL, sizeof draw, LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(display, flush);
    return display;
}
void lcd_lock(void) {}
void lcd_unlock(void) {}
static int s_backlight = -1;
void lcd_backlight(int percent) { s_backlight = percent; }

static void pass(int ms) {
    for (int t = 0; t < ms; t += 10) {
        lv_tick_inc(10);
        lv_timer_handler();
    }
}

/* ---- the pictures */

static const char *const ONE[] = {"Family"};
static const char *const THREE[] = {"Chris", "Family", "Nurse"};
static const char *const TALK[] = {"TALK"};
static const char *const MODES[] = {"TALK", "FM", "NET", "PLAY"};

/* Every screen is black and white and nothing else. */
static int black_and_white(void) {
    for (int i = 0; i < W * H; i++) {
        const uint8_t *p = &s_screen[i * 4];
        if (p[0] != p[1] || p[1] != p[2]) return fprintf(stderr, "FAIL: a pixel in colour at %d, %d\n", i % W, i / W), 0;
    }
    return 1;
}

/* The word has a column of black, all the way down, at both edges of the band: so it didn't run
 * off the side of the panel. Only checked on the screens whose band is white. */
static int word_fits(int band_top, int band_bottom) {
    for (int x = 0; x < W; x += W - 1) {
        for (int y = band_top; y < band_bottom; y++) {
            if (s_screen[(y * W + x) * 4] < 0x80) return fprintf(stderr, "FAIL: the word reaches the edge at %d, %d\n", x, y), 0;
        }
    }
    return 1;
}

/* Shows a view, lets `ms` pass, and copies the screen into the next place on the sheet. */
static int shot(pr_state state, bool held, const char *talker, const char *detail, int ms) {
    static int taken;
    session_view view = {.state = state, .held = held, .private_on = strcmp(detail, "Private") == 0,
                         .closed = strcmp(detail, "closed") == 0};
    strlcpy(view.talker, talker, sizeof view.talker);
    strlcpy(view.detail, detail, sizeof view.detail);
    ui_show(&view);
    pass(ms);
    lv_refr_now(NULL);
    if (taken >= COLS * ROWS) return fprintf(stderr, "FAIL: more screens than the sheet holds\n"), 0;
    int left = GAP + taken % COLS * (W + GAP), top = GAP + taken / COLS * (H + GAP);
    taken++;
    for (int y = 0; y < H; y++) {
        for (int x = 0; x < W; x++) memcpy(&s_sheet[((top + y) * SHEET_W + left + x) * 3], &s_screen[(y * W + x) * 4], 3);
    }
    return black_and_white();
}

int main(int argc, char **argv) {
    if (argc != 2) return fprintf(stderr, "usage: %s out.bmp\n", argv[0]), 2;
    memset(s_sheet, SHEET_GREY, sizeof s_sheet);
    lv_init();
    ui_start();
    ui_set_modes(TALK, 1, 0);
    ui_set_channels(THREE, 3, 1);

    /* In the order a radio meets them, then Private, a drop, a closed Account, the one Channel the
     * firmware joins today, and the mode row as it will be once more than Talk is switched on. */
    int right = shot(PR_NO_LINK, false, "", "", 400);
    ui_set_wifi(true);
    right += shot(PR_READY, false, "", "", 100);
    right += shot(PR_REQUESTING, true, "", "", 100);
    right += shot(PR_TALKING, true, "", "", 100);
    right += word_fits(0, 60);
    right += shot(PR_LISTENING, false, "Chris", "", 100);
    right += word_fits(0, 60);
    right += shot(PR_WAIT, true, "Chris", "", 100);
    right += shot(PR_READY, false, "", "Private", 100);
    ui_show(&(session_view){.state = PR_READY});
    pass(100);
    right += shot(PR_NO_LINK, true, "", "connection lost", 100);
    right += word_fits(0, 40);
    ui_show(&(session_view){.state = PR_READY});
    pass(100);
    right += shot(PR_NO_LINK, false, "", "connection lost", 2400);
    right += shot(PR_NO_LINK, false, "", "closed", 100);
    ui_set_channels(ONE, 1, 0);
    right += shot(PR_READY, false, "", "", 100);
    ui_set_modes(MODES, 4, 0);
    ui_set_channels(THREE, 3, 1);
    right += shot(PR_LISTENING, false, "Chris", "", 100);
    if (right != 15) return 1;

    /* Pairing (RFC 0003): asking for a code, then the code and its QR code; then added, on the
     * first Channel of its list. */
    ui_set_modes(TALK, 1, 0);
    ui_show_pairing("", "");
    right += shot(PR_NO_LINK, false, "", "not on a Channel", 100);
    ui_show_pairing("K7P 2XM", "https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM");
    right += shot(PR_NO_LINK, false, "", "not on a Channel", 100);
    ui_show_pairing(NULL, NULL);
    ui_set_channels(THREE, 3, 0);
    right += shot(PR_READY, false, "", "", 100);
    if (right != 18) return 1;

    /* The backlight: dim after 30 s left alone, never dark; a held button or a Turn keeps it lit,
     * and a Turn coming in lights it again. */
    #define CHECK(ok, what) if (!(ok)) return fprintf(stderr, "FAIL: %s (backlight %d)\n", what, s_backlight), 1
    ui_show(&(session_view){.state = PR_READY});
    pass(100);
    CHECK(s_backlight == 100, "lit after a Turn");
    pass(29000);
    CHECK(s_backlight == 100, "still lit after 29 s alone");
    pass(2000);
    CHECK(s_backlight == 15, "dim after 31 s alone");
    ui_show(&(session_view){.state = PR_TALKING, .held = true});
    pass(100);
    CHECK(s_backlight == 100, "a held button lights it");
    pass(40000);
    CHECK(s_backlight == 100, "lit through a 40 s Turn");
    ui_show(&(session_view){.state = PR_READY});
    pass(31000);
    CHECK(s_backlight == 15, "dim again 31 s after the Turn");
    ui_show(&(session_view){.state = PR_NO_LINK});
    pass(3000);
    CHECK(s_backlight == 15, "a dropped connection does not light it");
    ui_show(&(session_view){.state = PR_LISTENING});
    pass(100);
    CHECK(s_backlight == 100, "a Turn coming in lights it");

    /* A 24-bit BMP, bottom row first, each row padded to a multiple of four bytes. */
    enum { PAD = (4 - SHEET_W * 3 % 4) % 4, PIXEL_BYTES = (SHEET_W * 3 + PAD) * SHEET_H };
    uint32_t header[] = {54 + PIXEL_BYTES, 0, 54, 40, SHEET_W, SHEET_H, 1 | 24 << 16, 0, PIXEL_BYTES, 2835, 2835, 0, 0};
    FILE *out = fopen(argv[1], "wb");
    if (!out) return perror(argv[1]), 1;
    fwrite("BM", 1, 2, out);
    fwrite(header, sizeof header, 1, out);
    for (int y = SHEET_H - 1; y >= 0; y--) {
        fwrite(&s_sheet[y * SHEET_W * 3], 1, SHEET_W * 3, out);
        fwrite("\0\0\0", 1, PAD, out);
    }
    return fclose(out) ? 1 : 0;
}
