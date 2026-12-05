/* The radio's 2.4 inch SPI TFT, an ST7789 or an ILI9341 as Kconfig's "Radio screen" says, turned
 * to lie 320 wide and 240 high, and its LEDC-dimmed backlight. It runs LVGL on its own task. */
#ifndef LCD_H
#define LCD_H

#include <stdbool.h>

#include "lvgl.h"

#define LCD_H_RES 320
#define LCD_V_RES 240

/* Starts the SPI bus, the panel, the backlight at 0 and LVGL. NULL if the panel didn't start. */
lv_display_t *lcd_start(void);

/* Hold this round every LVGL call made off LVGL's own task. Timers run with it held. */
void lcd_lock(void);
void lcd_unlock(void);

/* The backlight, 0 (off) to 100. */
void lcd_backlight(int percent);

#endif
