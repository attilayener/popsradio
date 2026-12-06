/* Pop's Radio on an ESP32-S3, the same on every board: the board (board.h), Wi-Fi, the talk
 * button, the session, then pairing and the Channel list (radio.c). */
#include <stdatomic.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs_flash.h"

#include "audio.h"
#include "board.h"
#include "pr_version.h"
#include "radio.h"
#include "session.h"
#include "wifi.h"

#define VERSION_LOG_MS 10000

static const char *TAG = "radio";

/* The talk button is down while any of the board's talk inputs is down: on the puck, BOOT or a
 * finger on the screen. This is the only place that combines them. Until the session has started
 * there is nothing to send a press to, so a change then is counted but not sent. */
static SemaphoreHandle_t s_talk_lock;
static atomic_bool s_session_up;

static void talk_button(int input, bool down) {
    static unsigned down_inputs;
    xSemaphoreTake(s_talk_lock, portMAX_DELAY);
    bool was_down = down_inputs != 0;
    down_inputs = down ? down_inputs | 1u << input : down_inputs & ~(1u << input);
    bool now_down = down_inputs != 0;
    if (was_down != now_down && atomic_load(&s_session_up)) session_button(now_down);
    xSemaphoreGive(s_talk_lock);
}

void app_main(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
    ESP_LOGI(TAG, "firmware %s, %s board", PR_VERSION, BOARD_NAME);

    s_talk_lock = xSemaphoreCreateMutex();
    board_start(talk_button, wifi_setup_now);
    audio_start();
    wifi_start();
    wifi_wait_up();

    session_set_view_cb(board_show);
    session_start();
#if CONFIG_PR_JOIN_BY_NAME
    session_join(NULL, CONFIG_PR_CHANNEL, CONFIG_PR_NAME);
#else
    radio_start(); /* pairs if it must, then joins its first Channel by reference */
#endif
    atomic_store(&s_session_up, true);
    board_buttons_start();

    /* An idle Radio logs nothing else, so this is how a serial port opened at any time learns which
     * build is running. */
    for (;;) {
        /* The largest block of internal DMA memory: the screen needs 32 KB of it for each strip it
         * draws, and when it runs short the draws fail with ESP_ERR_NO_MEM. */
        ESP_LOGI(TAG, "firmware %s, %s board, largest DMA block %u KB, internal free %u KB", PR_VERSION, BOARD_NAME,
                 (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA) / 1024,
                 (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024);
        vTaskDelay(pdMS_TO_TICKS(VERSION_LOG_MS));
    }
}
