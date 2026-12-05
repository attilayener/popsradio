/* Draws the OLED's screens on this computer, with no panel: the real main/oled_ui.c and the real
 * LVGL, drawing into memory. Each frame goes through the same page conversion
 * the panel gets, and the sheet reads it back from the pages, as the SSD1309 would. `make` here
 * gives oled-screens.png. */
#include <stdio.h>
#include <string.h>

#include "oled_ui.h"

enum { S = 5, PAD = 36, COLS = 2, ROWS = 5 };
enum { SHEET_W = PAD + COLS * (OLED_W * S + PAD), SHEET_H = PAD + ROWS * (OLED_H * S + PAD) };

static uint8_t s_pages[OLED_W * OLED_H / 8];
static uint8_t s_sheet[SHEET_W * SHEET_H * 3]; /* B, G, R */

static void flush(lv_display_t *display, const lv_area_t *area, uint8_t *px_map) {
    oled_ui_to_pages(px_map, s_pages);
    lv_display_flush_ready(display);
}

/* Pixels with a known state, read back through the page conversion: thin lines reaching the
 * edge, and things that would move if x and y or the bit order went wrong. */
static const struct {
    const char *screen;
    int x, y, lit;
} PROBES[] = {
    {"Talk, one mode at a time", 0, 12, 1},
    {"Talk, one mode at a time", 127, 12, 1},
    {"Chess clock", 64, 0, 1},
    {"Pong", 85, 41, 1},
    {"Pong", 85, 33, 0},
    {"Pong", 4, 30, 1},
    {"Pong", 124, 44, 1},
};

static int lit(int x, int y) { return s_pages[y / 8 * OLED_W + x] >> (y % 8) & 1; }

static void paint(int left, int top, int w, int h, uint32_t rgb) {
    for (int y = top; y < top + h; y++)
        for (int x = left; x < left + w; x++) {
            uint8_t *p = &s_sheet[(y * SHEET_W + x) * 3];
            p[0] = rgb, p[1] = rgb >> 8, p[2] = rgb >> 16;
        }
}

int main(int argc, char **argv) {
    if (argc != 2) return fprintf(stderr, "usage: %s out.bmp\n", argv[0]), 2;
    paint(0, 0, SHEET_W, SHEET_H, 0xF5F3EE);
    lv_init();
    lv_display_t *display = lv_display_create(OLED_W, OLED_H);
    lv_display_set_color_format(display, LV_COLOR_FORMAT_L8);
    static uint8_t frame[OLED_W * OLED_H];
    lv_display_set_buffers(display, frame, NULL, sizeof frame, LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, flush);

    int failed = 0;
    for (int i = 0; i < OLED_SCREEN_COUNT; i++) {
        oled_ui_show(i);
        lv_refr_now(NULL);
        int on = 0;
        for (int y = 0; y < OLED_H; y++)
            for (int x = 0; x < OLED_W; x++) on += lit(x, y);
        bool talking = !strcmp(OLED_SCREENS[i].name, "TALKING");
        if (on == 0 || talking != (on > OLED_W * OLED_H / 2)) {
            fprintf(stderr, "FAIL: %s has %d of %d pixels lit\n", OLED_SCREENS[i].name, on, OLED_W * OLED_H);
            failed = 1;
        }
        for (size_t p = 0; p < sizeof PROBES / sizeof PROBES[0]; p++) {
            if (strcmp(OLED_SCREENS[i].name, PROBES[p].screen) || lit(PROBES[p].x, PROBES[p].y) == PROBES[p].lit) continue;
            fprintf(stderr, "FAIL: %s at %d, %d should be %s\n", PROBES[p].screen, PROBES[p].x, PROBES[p].y, PROBES[p].lit ? "lit" : "dark");
            failed = 1;
        }
        int left = PAD + i % COLS * (OLED_W * S + PAD), top = PAD + i / COLS * (OLED_H * S + PAD);
        paint(left, top, OLED_W * S, OLED_H * S, 0x000000);
        for (int y = 0; y < OLED_H; y++)
            for (int x = 0; x < OLED_W; x++)
                paint(left + x * S, top + y * S, S - 1, S - 1, lit(x, y) ? 0xEBF2FF : 0x0A0A0C);
    }
    if (failed) return 1;

    /* A 24-bit BMP, bottom row first, each row padded to a multiple of four bytes. */
    enum { ROW_PAD = (4 - SHEET_W * 3 % 4) % 4, PIXEL_BYTES = (SHEET_W * 3 + ROW_PAD) * SHEET_H };
    uint32_t header[] = {54 + PIXEL_BYTES, 0, 54, 40, SHEET_W, SHEET_H, 1 | 24 << 16, 0, PIXEL_BYTES, 2835, 2835, 0, 0};
    FILE *out = fopen(argv[1], "wb");
    if (!out) return perror(argv[1]), 1;
    fwrite("BM", 1, 2, out);
    fwrite(header, sizeof header, 1, out);
    for (int y = SHEET_H - 1; y >= 0; y--) {
        fwrite(&s_sheet[y * SHEET_W * 3], 1, SHEET_W * 3, out);
        fwrite("\0\0\0", 1, ROW_PAD, out);
    }
    return fclose(out) ? 1 : 0;
}
