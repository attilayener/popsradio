/* The OLED panel test rig: the platform Radio's screens on a 128 x 64 SSD1309 over SPI. BOOT steps
 * through the screens; a long press steps the contrast. */
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_lcd_panel_io.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "oled_ui.h"

static const char *TAG = "oled";

#define BOOT_BUTTON GPIO_NUM_0
#define LONG_PRESS_MS 600
#define SPI_HZ (10 * 1000 * 1000)
static const uint8_t CONTRAST[] = {0x10, 0x40, 0x9F, 0xFF};

static esp_lcd_panel_io_handle_t s_io;
static uint8_t s_pages[OLED_W * OLED_H / 8];

/* SSD1309 commands and their arguments all go with DC low, so each byte is its own command. */
static void command(const uint8_t *bytes, int n) {
    for (int i = 0; i < n; i++) ESP_ERROR_CHECK(esp_lcd_panel_io_tx_param(s_io, bytes[i], NULL, 0));
}

static void panel_init(void) {
    gpio_set_direction(CONFIG_OLED_PIN_RST, GPIO_MODE_OUTPUT);
    gpio_set_level(CONFIG_OLED_PIN_RST, 0);
    vTaskDelay(pdMS_TO_TICKS(10));
    gpio_set_level(CONFIG_OLED_PIN_RST, 1);
    vTaskDelay(pdMS_TO_TICKS(10));
    const uint8_t init[] = {
        0xAE,       /* display off */
        0xD5, 0xA0, /* clock divide 1, oscillator frequency 10 */
        0xA8, 0x3F, /* multiplex 64 */
        0xD3, 0x00, /* display offset 0 */
        0x40,       /* start line 0 */
#if CONFIG_OLED_FLIP
        0xA0, 0xC0, /* column 0 to SEG0, COM0 first */
#else
        0xA1, 0xC8, /* column 127 to SEG0, COM63 first: upright with the pins on top */
#endif
        0xDA, 0x12, /* alternative COM pins, no left/right remap */
        0x81, CONTRAST[2],
        0xD9, 0xF1, /* precharge: phase 1 one clock, phase 2 fifteen */
        0xDB, 0x34, /* VCOMH about 0.78 x VCC */
        0x20, 0x00, /* horizontal addressing */
        0xA4,       /* show RAM */
        0xA6,       /* not inverted */
        0xAF,       /* display on. The SSD1309 has no charge pump: the module makes its own VCC */
    };
    command(init, sizeof init);
}

static bool on_sent(esp_lcd_panel_io_handle_t io, esp_lcd_panel_io_event_data_t *event, void *display) {
    lv_display_flush_ready(display);
    return false;
}

static void flush(lv_display_t *display, const lv_area_t *area, uint8_t *px_map) {
    oled_ui_to_pages(px_map, s_pages);
    const uint8_t window[] = {0x21, 0, OLED_W - 1, 0x22, 0, OLED_H / 8 - 1};
    command(window, sizeof window);
    ESP_ERROR_CHECK(esp_lcd_panel_io_tx_color(s_io, -1, s_pages, sizeof s_pages));
}

static uint32_t now_ms(void) { return esp_timer_get_time() / 1000; }

void app_main(void) {
    spi_bus_config_t bus = {
        .sclk_io_num = CONFIG_OLED_PIN_SCLK,
        .mosi_io_num = CONFIG_OLED_PIN_MOSI,
        .miso_io_num = -1,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = sizeof s_pages,
    };
    ESP_ERROR_CHECK(spi_bus_initialize(SPI2_HOST, &bus, SPI_DMA_CH_AUTO));

    lv_init();
    lv_tick_set_cb(now_ms);
    lv_display_t *display = lv_display_create(OLED_W, OLED_H);
    lv_display_set_color_format(display, LV_COLOR_FORMAT_L8);
    static uint8_t frame[OLED_W * OLED_H];
    lv_display_set_buffers(display, frame, NULL, sizeof frame, LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, flush);

    esp_lcd_panel_io_spi_config_t io = {
        .cs_gpio_num = CONFIG_OLED_PIN_CS,
        .dc_gpio_num = CONFIG_OLED_PIN_DC,
        .spi_mode = 0,
        .pclk_hz = SPI_HZ,
        .trans_queue_depth = 4,
        .lcd_cmd_bits = 8,
        .lcd_param_bits = 8,
        .on_color_trans_done = on_sent,
        .user_ctx = display,
    };
    ESP_ERROR_CHECK(esp_lcd_new_panel_io_spi((esp_lcd_spi_bus_handle_t)SPI2_HOST, &io, &s_io));
    panel_init();

    gpio_set_direction(BOOT_BUTTON, GPIO_MODE_INPUT);
    gpio_set_pull_mode(BOOT_BUTTON, GPIO_PULLUP_ONLY);

    int screen = 0, contrast = 2;
    uint32_t pressed_at = 0;
    bool was_down = false;
    oled_ui_show(screen);
    ESP_LOGI(TAG, "screen %d: %s", screen, OLED_SCREENS[screen].name);
    for (;;) {
        bool down = gpio_get_level(BOOT_BUTTON) == 0;
        if (down && !was_down) pressed_at = now_ms();
        if (!down && was_down) {
            if (now_ms() - pressed_at >= LONG_PRESS_MS) {
                contrast = (contrast + 1) % sizeof CONTRAST;
                command((const uint8_t[]){0x81, CONTRAST[contrast]}, 2);
                ESP_LOGI(TAG, "contrast 0x%02X", CONTRAST[contrast]);
            } else {
                screen = (screen + 1) % OLED_SCREEN_COUNT;
                oled_ui_show(screen);
                ESP_LOGI(TAG, "screen %d: %s", screen, OLED_SCREENS[screen].name);
            }
        }
        was_down = down;
        lv_timer_handler();
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}
