/* Host stand-ins for the board support package: just what ui.c uses. render.c defines them. */
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "lvgl.h"
#define BSP_LCD_H_RES 466
#define BSP_LCD_V_RES 466
typedef int esp_err_t;
#define ESP_OK 0
#define ESP_ERROR_CHECK(x) ((void)(x))
esp_err_t bsp_i2c_init(void);
void *bsp_i2c_get_handle(void);
lv_display_t *bsp_display_start(void);
bool bsp_display_lock(int timeout_ms);
void bsp_display_unlock(void);
int bsp_display_brightness_get(void);
esp_err_t bsp_display_brightness_set(int percent);

/* ui.c's draw in pieces: on the host LVGL draws to memory, so registering it does nothing. */
typedef void *esp_lcd_panel_handle_t;
typedef struct {
    esp_err_t (*custom_draw_bitmap)(lv_display_t *, esp_lcd_panel_handle_t, int, int, int, int, const void *, void *);
} esp_lv_adapter_draw_bitmap_callbacks_t;
static inline esp_err_t esp_lv_adapter_set_draw_bitmap_callbacks(lv_display_t *d, const esp_lv_adapter_draw_bitmap_callbacks_t *c, void *u) { return ESP_OK; }
static inline esp_err_t esp_lcd_panel_draw_bitmap(esp_lcd_panel_handle_t p, int x0, int y0, int x1, int y1, const void *c) { return ESP_OK; }
