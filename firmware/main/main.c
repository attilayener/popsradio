/* Pop's Radio on the Waveshare ESP32-S3-Touch-AMOLED-1.75C: Wi-Fi, the talk button, the session, then
 * pairing and the Channel list (radio.c). */
#include <string.h>

#include "driver/gpio.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs_flash.h"

#include "audio.h"
#include "pr_version.h"
#include "radio.h"
#include "session.h"
#include "ui.h"

#define BUTTON_GPIO GPIO_NUM_0 /* BOOT, active low */
#define BUTTON_POLL_MS 10
#define BUTTON_STABLE_POLLS 2
#define VERSION_LOG_MS 10000

static const char *TAG = "radio";
static SemaphoreHandle_t s_got_ip;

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

static void on_wifi(void *arg, esp_event_base_t base, int32_t id, void *data) {
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        const wifi_event_sta_disconnected_t *d = data;
        ESP_LOGW(TAG, "Wi-Fi down (reason %d), reconnecting", d->reason);
        ui_set_wifi(false);
        esp_wifi_connect();
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        const ip_event_got_ip_t *e = data;
        ESP_LOGI(TAG, "Wi-Fi up, " IPSTR, IP2STR(&e->ip_info.ip));
        ui_set_wifi(true);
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

    if (CONFIG_PR_WIFI_SSID[0] == '\0') {
        ESP_LOGE(TAG, "no Wi-Fi name set: run idf.py menuconfig, \"Pop's Radio\"");
    }
    s_got_ip = xSemaphoreCreateBinary();
    s_talk_lock = xSemaphoreCreateMutex();
    ui_start(on_touch);
    audio_start();
    wifi_start();
    ESP_LOGI(TAG, "joining Wi-Fi \"%s\"", CONFIG_PR_WIFI_SSID);
    xSemaphoreTake(s_got_ip, portMAX_DELAY);

    session_set_view_cb(ui_show);
    session_start();
#if CONFIG_PR_JOIN_BY_NAME
    session_join(NULL, CONFIG_PR_CHANNEL, CONFIG_PR_NAME);
#else
    radio_start(); /* pairs if it must, then joins its first Channel by reference */
#endif
    xTaskCreate(button_task, "button", 3072, NULL, 5, NULL);

    /* An idle puck logs nothing else, so this is how a serial port opened at any time learns which
     * build is running. */
    for (;;) {
        ESP_LOGI(TAG, "firmware %s", PR_VERSION);
        vTaskDelay(pdMS_TO_TICKS(VERSION_LOG_MS));
    }
}
