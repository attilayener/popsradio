/* Pop's Radio on the Waveshare ESP32-S3-Touch-AMOLED-1.75C: Wi-Fi, the talk button, then the session. */
#include <string.h>

#include "driver/gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs_flash.h"

#include "audio.h"
#include "pr_version.h"
#include "session.h"
#include "ui.h"
#include "wifi.h"

#define BUTTON_GPIO GPIO_NUM_0 /* BOOT, active low */
#define BUTTON_POLL_MS 10
#define BUTTON_STABLE_POLLS 2
#define VERSION_LOG_MS 10000

static const char *TAG = "radio";

/* The talk button is down while BOOT or a finger on the screen is down. This is the only place
 * that combines them. */
typedef enum { TALK_BOOT, TALK_TOUCH } talk_source;
static SemaphoreHandle_t s_talk_lock;

static void talk_button(talk_source source, bool down) {
    static unsigned down_sources;
    xSemaphoreTake(s_talk_lock, portMAX_DELAY);
    bool was_down = down_sources != 0;
    down_sources = down ? down_sources | 1u << source : down_sources & ~(1u << source);
    if (was_down != (down_sources != 0)) session_button(down_sources != 0);
    xSemaphoreGive(s_talk_lock);
}

static void on_touch(bool down) {
    talk_button(TALK_TOUCH, down);
}

static void button_task(void *arg) {
    /* A plain polled input: another firmware on this board logged that GPIO 0 "is conflict with
     * others and be overwritten", so no interrupt service is installed for it. */
    const gpio_config_t io = {
        .pin_bit_mask = 1ULL << BUTTON_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&io));

    bool down = false;
    int differing = 0;
    for (;;) {
        bool now = gpio_get_level(BUTTON_GPIO) == 0;
        differing = now != down ? differing + 1 : 0;
        if (differing >= BUTTON_STABLE_POLLS) {
            down = now;
            differing = 0;
            ESP_LOGI(TAG, "BOOT %s", down ? "down" : "up");
            talk_button(TALK_BOOT, down);
        }
        vTaskDelay(pdMS_TO_TICKS(BUTTON_POLL_MS));
    }
}

void app_main(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
    ESP_LOGI(TAG, "firmware %s", PR_VERSION);

    s_talk_lock = xSemaphoreCreateMutex();
    ui_start(on_touch);
    audio_start();
    wifi_start();
    wifi_wait_up();

    session_set_view_cb(ui_show);
    session_start();
    xTaskCreate(button_task, "button", 3072, NULL, 5, NULL);

    /* An idle puck logs nothing else, so this is how a serial port opened at any time learns which
     * build is running. */
    for (;;) {
        ESP_LOGI(TAG, "firmware %s", PR_VERSION);
        vTaskDelay(pdMS_TO_TICKS(VERSION_LOG_MS));
    }
}
