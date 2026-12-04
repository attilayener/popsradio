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
