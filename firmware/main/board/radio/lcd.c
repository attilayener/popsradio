#include "lcd.h"

#include "sdkconfig.h"
#include "driver/ledc.h"
#include "driver/spi_master.h"
#include "esp_heap_caps.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_panel_vendor.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#ifdef CONFIG_PR_LCD_ILI9341
#include "esp_lcd_ili9341.h"
#define CONTROLLER "ILI9341"
#else
#define CONTROLLER "ST7789"
#endif

/* Kconfig's yes-or-no options for the panel, as true or false. */
#ifdef CONFIG_PR_LCD_INVERT
#define INVERT true
#else
#define INVERT false
#endif
#ifdef CONFIG_PR_LCD_MIRROR_X
#define MIRROR_X true
#else
#define MIRROR_X false
#endif
#ifdef CONFIG_PR_LCD_MIRROR_Y
#define MIRROR_Y true
#else
#define MIRROR_Y false
#endif
#ifdef CONFIG_PR_LCD_BL_ACTIVE_LOW
#define BL_ACTIVE_LOW true
#else
#define BL_ACTIVE_LOW false
#endif

static const char *TAG = "lcd";

#define LCD_HOST SPI2_HOST
#define DRAW_LINES 24 /* each of the two draw buffers is this many rows of the panel */
#define LVGL_TASK_STACK 6144
#define LVGL_TASK_PRIORITY 2 /* under the session and audio tasks */
#define LVGL_MAX_WAIT_MS 30

#define BACKLIGHT_TIMER LEDC_TIMER_0
#define BACKLIGHT_CHANNEL LEDC_CHANNEL_0
#define BACKLIGHT_BITS LEDC_TIMER_10_BIT
#define BACKLIGHT_HZ 5000

static esp_lcd_panel_handle_t s_panel;
static SemaphoreHandle_t s_lvgl_lock;

/* The panel has taken one strip from LVGL's buffer, so LVGL may draw into it again. */
static bool on_strip_sent(esp_lcd_panel_io_handle_t io, esp_lcd_panel_io_event_data_t *event, void *display) {
    lv_display_flush_ready(display);
    return false;
}

static void flush(lv_display_t *display, const lv_area_t *area, uint8_t *pixels) {
    esp_lcd_panel_draw_bitmap(s_panel, area->x1, area->y1, area->x2 + 1, area->y2 + 1, pixels);
}

static uint32_t ms_now(void) {
    return (uint32_t)(esp_timer_get_time() / 1000);
}

static void lvgl_task(void *arg) {
    for (;;) {
        lcd_lock();
        uint32_t wait = lv_timer_handler();
        lcd_unlock();
        if (wait > LVGL_MAX_WAIT_MS) wait = LVGL_MAX_WAIT_MS;
        TickType_t ticks = pdMS_TO_TICKS(wait);
        vTaskDelay(ticks ? ticks : 1); /* at least one tick, so lower-priority tasks get to run */
    }
}

void lcd_lock(void) {
    xSemaphoreTakeRecursive(s_lvgl_lock, portMAX_DELAY);
}

void lcd_unlock(void) {
    xSemaphoreGiveRecursive(s_lvgl_lock);
}

void lcd_backlight(int percent) {
    uint32_t duty = (uint32_t)percent * ((1u << BACKLIGHT_BITS) - 1) / 100;
    ledc_set_duty(LEDC_LOW_SPEED_MODE, BACKLIGHT_CHANNEL, duty);
    ledc_update_duty(LEDC_LOW_SPEED_MODE, BACKLIGHT_CHANNEL);
}

static esp_err_t backlight_start(void) {
    const ledc_timer_config_t timer = {
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .duty_resolution = BACKLIGHT_BITS,
        .timer_num = BACKLIGHT_TIMER,
        .freq_hz = BACKLIGHT_HZ,
        .clk_cfg = LEDC_AUTO_CLK,
    };
    const ledc_channel_config_t channel = {
        .gpio_num = CONFIG_PR_LCD_PIN_BL,
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .channel = BACKLIGHT_CHANNEL,
        .timer_sel = BACKLIGHT_TIMER,
        .duty = 0,
        .flags.output_invert = BL_ACTIVE_LOW,
    };
    esp_err_t err = ledc_timer_config(&timer);
    return err == ESP_OK ? ledc_channel_config(&channel) : err;
}

/* The SPI bus and the controller, turned to lie 320 wide. Logs and gives the first error. */
static esp_err_t panel_start(esp_lcd_panel_io_handle_t *io) {
    const spi_bus_config_t bus = {
        .sclk_io_num = CONFIG_PR_LCD_PIN_SCLK,
        .mosi_io_num = CONFIG_PR_LCD_PIN_MOSI,
        .miso_io_num = -1,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = LCD_H_RES * DRAW_LINES * sizeof(uint16_t),
    };
    const esp_lcd_panel_io_spi_config_t io_config = {
        .dc_gpio_num = CONFIG_PR_LCD_PIN_DC,
        .cs_gpio_num = CONFIG_PR_LCD_PIN_CS,
        .pclk_hz = CONFIG_PR_LCD_SPI_MHZ * 1000 * 1000,
        .lcd_cmd_bits = 8,
        .lcd_param_bits = 8,
        .spi_mode = 0,
        .trans_queue_depth = 10,
    };
    const esp_lcd_panel_dev_config_t panel_config = {
        .reset_gpio_num = CONFIG_PR_LCD_PIN_RST,
        .rgb_ele_order = LCD_RGB_ELEMENT_ORDER_RGB, /* black and white look the same either way */
        .bits_per_pixel = 16,
    };
    esp_err_t err;
#define TRY(call)                                                   \
    if ((err = (call)) != ESP_OK) {                                 \
        ESP_LOGE(TAG, "%s: %s", #call, esp_err_to_name(err));       \
        return err;                                                 \
    }
    TRY(spi_bus_initialize(LCD_HOST, &bus, SPI_DMA_CH_AUTO));
    TRY(esp_lcd_new_panel_io_spi((esp_lcd_spi_bus_handle_t)LCD_HOST, &io_config, io));
#ifdef CONFIG_PR_LCD_ILI9341
    TRY(esp_lcd_new_panel_ili9341(*io, &panel_config, &s_panel));
#else
    TRY(esp_lcd_new_panel_st7789(*io, &panel_config, &s_panel));
#endif
    TRY(esp_lcd_panel_reset(s_panel));
    TRY(esp_lcd_panel_init(s_panel));
    TRY(esp_lcd_panel_invert_color(s_panel, INVERT));
    TRY(esp_lcd_panel_swap_xy(s_panel, true)); /* the panel is 240 x 320 standing up */
    TRY(esp_lcd_panel_mirror(s_panel, MIRROR_X, MIRROR_Y));
    TRY(esp_lcd_panel_disp_on_off(s_panel, true));
#undef TRY
    return ESP_OK;
}

lv_display_t *lcd_start(void) {
    if (backlight_start() != ESP_OK) ESP_LOGE(TAG, "backlight did not start on GPIO %d", CONFIG_PR_LCD_PIN_BL);
    esp_lcd_panel_io_handle_t io;
    if (panel_start(&io) != ESP_OK) return NULL;

    s_lvgl_lock = xSemaphoreCreateRecursiveMutex();
    lv_init();
    lv_tick_set_cb(ms_now);
    lv_display_t *display = lv_display_create(LCD_H_RES, LCD_V_RES);
    /* The panel takes each pixel's two bytes high byte first. */
    lv_display_set_color_format(display, LV_COLOR_FORMAT_RGB565_SWAPPED);
    const size_t bytes = LCD_H_RES * DRAW_LINES * sizeof(uint16_t);
    void *draw[2] = {heap_caps_malloc(bytes, MALLOC_CAP_DMA), heap_caps_malloc(bytes, MALLOC_CAP_DMA)};
    if (!draw[0] || !draw[1]) {
        ESP_LOGE(TAG, "no DMA memory for the draw buffers");
        return NULL;
    }
    lv_display_set_buffers(display, draw[0], draw[1], bytes, LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(display, flush);
    const esp_lcd_panel_io_callbacks_t callbacks = {.on_color_trans_done = on_strip_sent};
    esp_lcd_panel_io_register_event_callbacks(io, &callbacks, display);

    xTaskCreate(lvgl_task, "lvgl", LVGL_TASK_STACK, NULL, LVGL_TASK_PRIORITY, NULL);
    ESP_LOGI(TAG, "%s %dx%d on SPI at %d MHz, backlight on GPIO %d", CONTROLLER,
             LCD_H_RES, LCD_V_RES, CONFIG_PR_LCD_SPI_MHZ, CONFIG_PR_LCD_PIN_BL);
    return display;
}
