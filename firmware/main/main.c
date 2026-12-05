/* Pop's Radio on an ESP32-S3, the same on every board: the board (board.h), Wi-Fi, the talk
 * button, the session, then pairing and the Channel list (radio.c). */
#include <stdatomic.h>
#include <string.h>

#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs_flash.h"

#include "audio.h"
#include "board.h"
#include "pr_version.h"
#include "radio.h"
#include "session.h"

#define VERSION_LOG_MS 10000

static const char *TAG = "radio";
static SemaphoreHandle_t s_got_ip;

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

static void on_wifi(void *arg, esp_event_base_t base, int32_t id, void *data) {
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        const wifi_event_sta_disconnected_t *d = data;
        ESP_LOGW(TAG, "Wi-Fi down (reason %d), reconnecting", d->reason);
        board_set_wifi(false);
        esp_wifi_connect();
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        const ip_event_got_ip_t *e = data;
        ESP_LOGI(TAG, "Wi-Fi up, " IPSTR, IP2STR(&e->ip_info.ip));
        board_set_wifi(true);
        xSemaphoreGive(s_got_ip);
    }
}

static void wifi_start(void) {
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();
    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi, NULL));

    wifi_config_t cfg = {0};
    strlcpy((char *)cfg.sta.ssid, CONFIG_PR_WIFI_SSID, sizeof cfg.sta.ssid);
    strlcpy((char *)cfg.sta.password, CONFIG_PR_WIFI_PASSWORD, sizeof cfg.sta.password);
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &cfg));
    ESP_ERROR_CHECK(esp_wifi_start());
    /* Modem sleep off: the Radio answers `granted` and incoming Frames without waiting for the next
     * beacon. This trades battery for latency; revisit when the puck runs from its battery. */
    ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_NONE));
}

void app_main(void) {
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);
    ESP_LOGI(TAG, "firmware %s, %s board", PR_VERSION, BOARD_NAME);

    if (CONFIG_PR_WIFI_SSID[0] == '\0') {
        ESP_LOGE(TAG, "no Wi-Fi name set: run idf.py menuconfig, \"Pop's Radio\"");
    }
    s_got_ip = xSemaphoreCreateBinary();
    s_talk_lock = xSemaphoreCreateMutex();
    board_start(talk_button);
    audio_start();
    wifi_start();
    ESP_LOGI(TAG, "joining Wi-Fi \"%s\"", CONFIG_PR_WIFI_SSID);
    xSemaphoreTake(s_got_ip, portMAX_DELAY);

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
        ESP_LOGI(TAG, "firmware %s, %s board", PR_VERSION, BOARD_NAME);
        vTaskDelay(pdMS_TO_TICKS(VERSION_LOG_MS));
    }
}
