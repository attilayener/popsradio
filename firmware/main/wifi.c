#include "wifi.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "lwip/sockets.h"
#include "nvs.h"

#include "form.h"
#include "board.h"

static const char *TAG = "wifi";

/* The rules of #406. The access point is open while the puck has no network: from the start when
 * none is saved, after WIFI_GIVE_UP_MS off the saved one, and when asked, to change a network that still works:
 * from the puck's settings screen, or by holding the talk button as Wi-Fi starts. While it is open and no phone is on it, the puck
 * tries the saved network again every RETRY_MS: a router that took longer than the puck to come
 * back after a power cut still gets the puck back. */
#define WIFI_GIVE_UP_MS 30000
#define RETRY_MS 60000
#define SUBMIT_DELAY_MS 1500 /* the phone gets its "connecting" page before the access point goes */
#define TICK_MS 500
#define MAX_NETWORKS 20

/* STACKS_IN_PSRAM: the screen needs one 32 KB block of internal DMA memory for each strip it draws
 * (sdkconfig.defaults), and main's build leaves only about 34 KB. So everything here that can lives
 * in PSRAM: the Wi-Fi task's, the setup page's and the DNS responder's stacks, and the scan's
 * results. With no phone on the access point, the page isn't running at all (portal_start). */

/* The event handler and the HTTP server write these; the Wi-Fi task acts on them. */
static volatile bool s_up, s_setup, s_submitted, s_unsaved, s_asked;
static volatile int64_t s_down_since, s_submitted_at;
static volatile int s_phones; /* stations on the access point */
static SemaphoreHandle_t s_got_ip;

/* The Wi-Fi task's own. */
static bool s_have_network, s_ap_on;
static httpd_handle_t s_server; /* the setup page, only while a phone may be on the access point */
static char s_ap_name[33];
static esp_netif_t *s_ap_netif;
static char s_networks[MAX_NETWORKS][33]; /* what the last scan saw, for the page's list */
static int s_network_count;

/* What the phone gave, until the Wi-Fi task takes it. */
static char s_new_ssid[33], s_new_pass[65];

/* Why the network a phone gave failed, for SET UP WI-FI, or empty. */
static char s_why[64];

static int64_t now_ms(void) { return esp_timer_get_time() / 1000; }

/* ---- the saved network: NVS, or menuconfig when NVS has none (the development fallback) */

static bool load_network(wifi_config_t *cfg) {
    nvs_handle_t nvs;
    size_t ssid_len = sizeof cfg->sta.ssid, pass_len = sizeof cfg->sta.password;
    if (nvs_open("wifi", NVS_READONLY, &nvs) == ESP_OK) {
        bool ok = nvs_get_str(nvs, "ssid", (char *)cfg->sta.ssid, &ssid_len) == ESP_OK &&
                  nvs_get_str(nvs, "pass", (char *)cfg->sta.password, &pass_len) == ESP_OK;
        nvs_close(nvs);
        if (ok && cfg->sta.ssid[0]) {
            ESP_LOGI(TAG, "saved network \"%s\"", (char *)cfg->sta.ssid);
            return true;
        }
    }
    strlcpy((char *)cfg->sta.ssid, CONFIG_PR_WIFI_SSID, sizeof cfg->sta.ssid);
    strlcpy((char *)cfg->sta.password, CONFIG_PR_WIFI_PASSWORD, sizeof cfg->sta.password);
    if (cfg->sta.ssid[0]) ESP_LOGI(TAG, "no saved network; menuconfig's \"%s\"", (char *)cfg->sta.ssid);
    else ESP_LOGI(TAG, "no saved network and none in menuconfig");
    return cfg->sta.ssid[0] != '\0';
}

static void save_network(void) {
    wifi_config_t cfg;
    nvs_handle_t nvs;
    if (esp_wifi_get_config(WIFI_IF_STA, &cfg) != ESP_OK || nvs_open("wifi", NVS_READWRITE, &nvs) != ESP_OK) return;
    esp_err_t err = nvs_set_str(nvs, "ssid", (char *)cfg.sta.ssid);
    if (err == ESP_OK) err = nvs_set_str(nvs, "pass", (char *)cfg.sta.password);
    if (err == ESP_OK) err = nvs_commit(nvs);
    nvs_close(nvs);
    ESP_LOGI(TAG, "saved network \"%s\": %s", (char *)cfg.sta.ssid, esp_err_to_name(err));
}

/* ---- events */

static void on_wifi(void *arg, esp_event_base_t base, int32_t id, void *data) {
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        if (s_have_network && !s_asked) esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        const wifi_event_sta_disconnected_t *d = data;
        if (s_up) s_down_since = now_ms();
        s_up = false;
        board_set_wifi(false);
        /* While the access point is offered, stop hopping channels: it would drop the phone. The
         * Wi-Fi task tries again every RETRY_MS instead. */
        /* A network from a phone that fails before it is ever up: say why on SET UP WI-FI. The
         * latest refusal, as the first is often a vague one: a wrong password came as reason 2
         * (AUTH_EXPIRE), then 15 (4WAY_HANDSHAKE_TIMEOUT). */
        if (s_unsaved && !s_setup) {
            const char *what = d->reason == WIFI_REASON_NO_AP_FOUND || (d->reason >= WIFI_REASON_NO_AP_FOUND_W_COMPATIBLE_SECURITY &&
                                                                      d->reason <= WIFI_REASON_NO_AP_FOUND_IN_RSSI_THRESHOLD)
                                   ? "not found"
                               : d->reason == WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT || d->reason == WIFI_REASON_HANDSHAKE_TIMEOUT ||
                                       d->reason == WIFI_REASON_AUTH_FAIL
                                   ? "wrong password"
                                   : "could not join";
            char why[sizeof s_why];
            snprintf(why, sizeof why, "%.32s:\n%s", (char *)d->ssid, what);
            if (strcmp(why, s_why)) ESP_LOGW(TAG, "\"%.32s\": %s", (char *)d->ssid, what);
            strlcpy(s_why, why, sizeof s_why);
        }
        if (s_setup) {
            ESP_LOGW(TAG, "Wi-Fi down (reason %d)", d->reason);
        } else {
            ESP_LOGW(TAG, "Wi-Fi down (reason %d), reconnecting", d->reason);
            esp_wifi_connect();
        }
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_AP_STACONNECTED) {
        s_phones++;
        ESP_LOGI(TAG, "a phone joined the access point");
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_AP_STADISCONNECTED) {
        if (s_phones > 0) s_phones--;
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        const ip_event_got_ip_t *e = data;
        ESP_LOGI(TAG, "Wi-Fi up, " IPSTR, IP2STR(&e->ip_info.ip));
        s_up = true;
        /* Saved here and not on the Wi-Fi task: this handler's task has an internal stack, and
         * writing NVS needs one. */
        if (s_unsaved) save_network();
        s_unsaved = false;
        s_why[0] = '\0';
        board_set_wifi(true);
        xSemaphoreGive(s_got_ip);
    }
}

/* ---- the captive portal: every name a phone looks up is the puck, and every page is the form */

/* Answers every DNS question for an address with the access point's own, 192.168.4.1. That is
 * what makes a phone that joins open the page by itself. */
static void dns_task(void *arg) {
    int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    struct sockaddr_in at = {.sin_family = AF_INET, .sin_port = htons(53), .sin_addr.s_addr = htonl(INADDR_ANY)};
    if (sock < 0 || bind(sock, (struct sockaddr *)&at, sizeof at) != 0) {
        ESP_LOGE(TAG, "DNS: no socket on port 53");
        for (;;) vTaskDelay(portMAX_DELAY);
    }
    uint8_t buf[256];
    for (;;) {
        struct sockaddr_in from;
        socklen_t from_len = sizeof from;
        int n = recvfrom(sock, buf, sizeof buf - 16, 0, (struct sockaddr *)&from, &from_len);
        if (n < 12 || buf[2] & 0x80) continue; /* too short, or not a question */
        int q = 12;
        while (q < n && buf[q]) q += buf[q] + 1; /* past the name */
        if (q + 5 > n) continue;
        bool address = buf[q + 1] == 0 && buf[q + 2] == 1 && buf[q + 3] == 0 && buf[q + 4] == 1; /* A, IN */
        n = q + 5; /* the one question; anything after it (EDNS) is dropped */
        buf[2] = 0x80 | (buf[2] & 0x01); /* an answer, keeping "recursion desired" */
        buf[3] = 0x80;                   /* recursion available, no error */
        buf[4] = 0, buf[5] = 1;          /* one question */
        buf[6] = 0, buf[7] = address;    /* one answer, or none */
        memset(&buf[8], 0, 4);
        if (address) {
            static const uint8_t answer[16] = {0xC0, 0x0C, 0, 1, 0, 1, 0, 0, 0, 0, 0, 4, 192, 168, 4, 1};
            memcpy(&buf[n], answer, sizeof answer);
            n += sizeof answer;
        }
        sendto(sock, buf, n, 0, (struct sockaddr *)&from, from_len);
    }
}

/* The HTTP server listens on every interface, so a request that came in over the home network,
 * while a phone is mid-setup and the saved network has come back, is refused: only a phone on the
 * access point sets the Wi-Fi. */
static bool from_access_point(httpd_req_t *req) {
    struct sockaddr_storage me;
    socklen_t len = sizeof me;
    if (getsockname(httpd_req_to_sockfd(req), (struct sockaddr *)&me, &len) != 0) return false;
    const uint8_t ap[4] = {192, 168, 4, 1};
    if (me.ss_family == AF_INET) return !memcmp(&((struct sockaddr_in *)&me)->sin_addr, ap, 4);
    if (me.ss_family == AF_INET6) return !memcmp((uint8_t *)&((struct sockaddr_in6 *)&me)->sin6_addr + 12, ap, 4);
    return false;
}

static void send_escaped(httpd_req_t *req, const char *text) {
    char out[33 * 6];
    size_t n = 0;
    for (const char *c = text; *c && n < sizeof out - 7; c++) {
        const char *entity = *c == '&' ? "&amp;" : *c == '<' ? "&lt;" : *c == '>' ? "&gt;" : *c == '"' ? "&quot;" : NULL;
        if (entity) n += strlcpy(&out[n], entity, sizeof out - n);
        else out[n++] = *c;
    }
    httpd_resp_send_chunk(req, out, n);
}

#define PAGE_HEAD                                                                                                 \
    "<!doctype html><html lang=en><meta charset=utf-8>"                                                           \
    "<meta name=viewport content=\"width=device-width,initial-scale=1\"><title>Pop's Radio</title>"               \
    "<style>body{font:18px/1.4 system-ui,sans-serif;max-width:26em;margin:2em auto;padding:0 1em}"                \
    "label{display:block;margin:1em 0 .3em}input,select,button{font:inherit;width:100%;box-sizing:border-box;padding:.6em}" \
    "button{margin-top:1.4em}</style><h1>Pop's Radio</h1>"

static esp_err_t page_form(httpd_req_t *req) {
    if (!from_access_point(req)) return httpd_resp_send_err(req, HTTPD_403_FORBIDDEN, NULL);
    httpd_resp_set_type(req, "text/html");
    /* A plain select: a datalist's suggestions don't show in many phones' browsers, the one that
     * opens by itself on joining included. The box under it is for a network not in the list. */
    httpd_resp_sendstr_chunk(req, PAGE_HEAD "<p>Which Wi-Fi should this radio use?</p><form method=post action=/join>"
                                  "<label for=pick>Wi-Fi name</label><select id=pick name=pick>");
    for (int i = 0; i < s_network_count; i++) {
        httpd_resp_sendstr_chunk(req, "<option value=\"");
        send_escaped(req, s_networks[i]);
        httpd_resp_sendstr_chunk(req, "\">");
        send_escaped(req, s_networks[i]);
    }
    httpd_resp_sendstr_chunk(req, "<option value=\"\">Not in this list: type it below</select>"
                                  "<label for=ssid>Or type its name</label>"
                                  "<input id=ssid name=ssid maxlength=32 autocomplete=off autocapitalize=off "
                                  "autocorrect=off spellcheck=false>"
                                  "<label for=pass>Password</label>"
                                  "<input id=pass name=pass type=password maxlength=63 autocomplete=off>"
                                  "<button>Connect</button></form>");
    return httpd_resp_sendstr_chunk(req, NULL);
}

static bool in_sight(const char *ssid) {
    for (int i = 0; i < s_network_count; i++)
        if (!strcmp(s_networks[i], ssid)) return true;
    return false;
}

/* A typed name, as a network in sight has it. A phone keyboard adds a space after a word it
 * completes, and capitals come and go, so "badgersden " arrives for Badgersden. Unless a network
 * in sight has the name as typed: drop spaces at either end, then take the one network in sight
 * whose name differs only in case. */
static void match_in_sight(char *ssid) {
    if (in_sight(ssid)) return;
    char *start = ssid, *end = ssid + strlen(ssid);
    while (*start == ' ') start++;
    while (end > start && end[-1] == ' ') end--;
    *end = '\0';
    memmove(ssid, start, end - start + 1);
    int found = -1;
    for (int i = 0; i < s_network_count; i++) {
        if (strcasecmp(s_networks[i], ssid)) continue;
        if (found >= 0) return; /* two differ only in case: leave it as typed */
        found = i;
    }
    if (found >= 0) strlcpy(ssid, s_networks[found], 33);
}

static esp_err_t page_join(httpd_req_t *req) {
    if (!from_access_point(req)) return httpd_resp_send_err(req, HTTPD_403_FORBIDDEN, NULL);
    char body[512];
    int got = 0;
    while (got < (int)req->content_len && got < (int)sizeof body - 1) {
        int n = httpd_req_recv(req, &body[got], sizeof body - 1 - got);
        if (n <= 0) return ESP_FAIL;
        got += n;
    }
    body[got] = '\0';
    char ssid[33], pass[65];
    bool got_ssid = form_value(body, "ssid", ssid, sizeof ssid);
    if (got_ssid) match_in_sight(ssid);
    if (got_ssid && !ssid[0]) got_ssid = form_value(body, "pick", ssid, sizeof ssid); /* nothing typed: the list's */
    if (!got_ssid || !ssid[0] || !form_value(body, "pass", pass, sizeof pass) ||
        (pass[0] && strlen(pass) < 8)) {
        httpd_resp_set_type(req, "text/html");
        return httpd_resp_sendstr(req, PAGE_HEAD "<p>That needs a Wi-Fi name, and a password of 8 characters or more"
                                                 " (or none, for an open network).</p><p><a href=/>Try again</a></p>");
    }
    if (s_submitted) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "busy"); /* a double tap */
    strlcpy(s_new_ssid, ssid, sizeof s_new_ssid);
    strlcpy(s_new_pass, pass, sizeof s_new_pass);
    s_submitted_at = now_ms();
    s_submitted = true;
    ESP_LOGI(TAG, "the phone gave \"%s\"", ssid);
    httpd_resp_set_type(req, "text/html");
    httpd_resp_sendstr_chunk(req, PAGE_HEAD "<p>Connecting to <b>");
    send_escaped(req, ssid);
    httpd_resp_sendstr_chunk(req, "</b>.</p><p>This phone will leave the radio's network now. The radio shows "
                                  "CONNECTING, then the Channel.</p><p>If it shows SET UP WI-FI again, the name or "
                                  "password was wrong: scan its code and try again.</p>");
    return httpd_resp_sendstr_chunk(req, NULL);
}

/* Anything else a phone asks for, its "am I online?" checks included, is sent to the form. */
static esp_err_t page_elsewhere(httpd_req_t *req, httpd_err_code_t err) {
    httpd_resp_set_status(req, "302 Found");
    httpd_resp_set_hdr(req, "Location", "http://192.168.4.1/");
    return httpd_resp_send(req, NULL, 0);
}

/* The setup page costs about 9 KB of internal memory even with its stack in PSRAM, so it runs only
 * from the first phone joining the access point until the access point closes. */
static void portal_start(void) {
    if (s_server) return;
    httpd_handle_t server;
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.lru_purge_enable = true; /* phones open many sockets and leave them */
    config.task_caps = MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT; /* see STACKS_IN_PSRAM */
    if (httpd_start(&server, &config) != ESP_OK) {
        ESP_LOGE(TAG, "the setup page did not start");
        return;
    }
    httpd_register_uri_handler(server, &(httpd_uri_t){.uri = "/", .method = HTTP_GET, .handler = page_form});
    httpd_register_uri_handler(server, &(httpd_uri_t){.uri = "/join", .method = HTTP_POST, .handler = page_join});
    httpd_register_err_handler(server, HTTPD_404_NOT_FOUND, page_elsewhere);
    s_server = server;
    ESP_LOGI(TAG, "setup page up");
}

static void portal_stop(void) {
    if (!s_server) return;
    httpd_stop(s_server);
    s_server = NULL;
    ESP_LOGI(TAG, "setup page down");
}

/* ---- the access point and the SET UP WI-FI screen */

static void ap_set(bool on) {
    if (on == s_ap_on) return;
    s_ap_on = on;
    ESP_ERROR_CHECK(esp_wifi_set_mode(on ? WIFI_MODE_APSTA : WIFI_MODE_STA));
    if (on) {
        wifi_config_t ap = {.ap = {.channel = 1, .authmode = WIFI_AUTH_OPEN, .max_connection = 4}};
        strlcpy((char *)ap.ap.ssid, s_ap_name, sizeof ap.ap.ssid);
        ap.ap.ssid_len = strlen(s_ap_name);
        ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &ap));
    } else {
        s_phones = 0;
        portal_stop();
    }
    ESP_LOGI(TAG, "access point \"%s\" %s", s_ap_name, on ? "open" : "closed");
}

static void scan(void) {
    uint16_t count = MAX_NETWORKS;
    s_network_count = 0;
    wifi_ap_record_t *found = heap_caps_malloc(MAX_NETWORKS * sizeof *found, MALLOC_CAP_SPIRAM);
    if (!found || esp_wifi_scan_start(NULL, true) != ESP_OK || esp_wifi_scan_get_ap_records(&count, found) != ESP_OK) {
        free(found);
        return;
    }
    for (int i = 0; i < count; i++) {
        const char *ssid = (const char *)found[i].ssid;
        bool seen = !ssid[0];
        for (int j = 0; j < s_network_count && !seen; j++) seen = !strcmp(s_networks[j], ssid);
        if (!seen) strlcpy(s_networks[s_network_count++], ssid, sizeof s_networks[0]);
    }
    free(found);
    ESP_LOGI(TAG, "%d networks in sight", s_network_count);
}

static void setup_set(bool on) {
    if (on == s_setup) return;
    s_setup = on;
    if (on) {
        ap_set(true);
        s_up = false; /* now, not when the disconnect's event comes: the task must not close setup first */
        esp_wifi_disconnect(); /* stop hopping channels, so the phone keeps the access point */
        scan();
    }
    board_set_setup(on ? s_ap_name : NULL, s_why);
    ESP_LOGI(TAG, "SET UP WI-FI %s", on ? "shown" : "done");
}

static void wifi_task(void *arg) {
    int64_t last_try = 0;
    for (;;) {
        int64_t now = now_ms();
        if (s_ap_on && s_phones > 0) portal_start();
        if (s_submitted && now - s_submitted_at >= SUBMIT_DELAY_MS) {
            wifi_config_t cfg = {0};
            strlcpy((char *)cfg.sta.ssid, s_new_ssid, sizeof cfg.sta.ssid);
            strlcpy((char *)cfg.sta.password, s_new_pass, sizeof cfg.sta.password);
            s_have_network = true;
            s_unsaved = true; /* saved once it works, so a typo never replaces a network that worked */
            s_why[0] = '\0';
            setup_set(false);
            ap_set(false);
            esp_wifi_disconnect();
            ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &cfg));
            s_down_since = now;
            esp_wifi_connect();
            ESP_LOGI(TAG, "joining Wi-Fi \"%s\"", s_new_ssid);
            s_submitted = false;
        }
        if (s_asked) { /* a press made while it is up already asks for nothing */
            s_asked = false;
            if (!s_setup) ESP_LOGI(TAG, "asked for SET UP WI-FI");
            setup_set(true);
            last_try = now;
        } else if (s_up) {
            setup_set(false);
            if (s_phones == 0) ap_set(false);
        } else if (!s_setup && (!s_have_network || now - s_down_since >= WIFI_GIVE_UP_MS)) {
            setup_set(true);
            last_try = now;
        } else if (s_setup && s_have_network && s_phones == 0 && now - last_try >= RETRY_MS) {
            ESP_LOGI(TAG, "trying the saved network again");
            esp_wifi_connect();
            last_try = now;
        }
        vTaskDelay(pdMS_TO_TICKS(TICK_MS));
    }
}

void wifi_start(void) {
    s_got_ip = xSemaphoreCreateBinary();
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();
    s_ap_netif = esp_netif_create_default_wifi_ap();
    /* DHCP tells a phone where the page is too (RFC 8910), for the phones that ask. */
    static const char portal_uri[] = "http://192.168.4.1/";
    esp_netif_dhcps_stop(s_ap_netif);
    esp_netif_dhcps_option(s_ap_netif, ESP_NETIF_OP_SET, ESP_NETIF_CAPTIVEPORTAL_URI, (void *)portal_uri, sizeof portal_uri - 1);
    esp_netif_dhcps_start(s_ap_netif);

    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM)); /* the network lives in our own NVS keys */
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi, NULL));

    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_SOFTAP);
    snprintf(s_ap_name, sizeof s_ap_name, "Pop's Radio %02X%02X", mac[4], mac[5]);

    wifi_config_t cfg = {0};
    s_have_network = load_network(&cfg);
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &cfg));
    s_asked = board_talk_held();
    ESP_ERROR_CHECK(esp_wifi_start());
    /* Modem sleep off: the Radio answers `granted` and incoming Frames without waiting for the next
     * beacon. This trades battery for latency; revisit when the puck runs from its battery. */
    ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_NONE));
    xTaskCreateWithCaps(dns_task, "dns", 3072, NULL, 4, NULL, MALLOC_CAP_SPIRAM);
    xTaskCreateWithCaps(wifi_task, "wifi", 4096, NULL, 5, NULL, MALLOC_CAP_SPIRAM);
}

void wifi_setup_now(void) {
    s_asked = true;
}

void wifi_wait_up(void) {
    xSemaphoreTake(s_got_ip, portMAX_DELAY);
}
