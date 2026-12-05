#pragma once

#include <stdint.h>

#include "lvgl.h"

#define OLED_W 128
#define OLED_H 64

/* The platform Radio's screens, drawn for a 128 x 64 one-colour OLED. Lit is white, unlit black. */
typedef struct {
    const char *name;
    void (*draw)(lv_obj_t *screen);
} oled_screen;

extern const oled_screen OLED_SCREENS[];
extern const int OLED_SCREEN_COUNT;

/* Rebuilds the active LVGL screen as OLED_SCREENS[screen]. */
void oled_ui_show(int screen);

/* LVGL draws in 8-bit grey (L8), not I1: LVGL 9.6's I1 blending lights a white glyph's pixel only
 * at full coverage and darkens a black one's at any coverage, so white text came out broken and
 * black text bold. Here each grey pixel at or over OLED_LIT is lit, the way the mock thresholds,
 * and the frame becomes the SSD1309's layout: 8 pages of 128 bytes, each byte a column of 8 pixels
 * with the top one in bit 0. */
#define OLED_LIT 64
void oled_ui_to_pages(const uint8_t grey[OLED_W * OLED_H], uint8_t pages[OLED_W * OLED_H / 8]);
