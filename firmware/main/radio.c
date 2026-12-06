/* One task owns the Radio's place in its Account: it asks the service, feeds the answers to the
 * state machine in core/pairing.c, and carries out what it says. The session and the screen only
 * hear from it. The key and the clock are also read by the session's tasks, to sign, under s_lock. */
#include "radio.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>

#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"
#include "sodium.h"

#include "board.h"
#include "closed.h"
#include "session.h"
#include "sign.h"

static const char *TAG = "radio";

#define HTTP_TIMEOUT_MS 15000
#define URL_MAX 768
#define BODY_MAX 4096 /* a full Channel list is a few hundred bytes */
#define NVS_SPACE "radio"
#define NVS_SEED "seed"

static SemaphoreHandle_t s_lock;
static QueueHandle_t s_nudges;

/* What the session tells the task. closed_ms is set for radio_closed, and ev unused then. */
typedef struct {
    pr_link_event ev;
    uint32_t closed_ms;
} nudge;

/* Guarded by s_lock. */
static uint8_t s_public[crypto_sign_PUBLICKEYBYTES], s_secret[crypto_sign_SECRETKEYBYTES];
static pr_clock s_clock;

static int64_t now_ms(void) {
    return esp_timer_get_time() / 1000;
}

/* ---- the key. Only the 32-byte seed is kept; the key pair is made from it at each start.
 * TEMPORARY(hack day): kept in plain NVS, as RFC 0003 and #201 agreed for the hack day puck. NVS
 * encryption keyed from an eFuse HMAC key would protect it, but burning that eFuse can't be undone
 * (see #285 for what the ESP-IDF docs say). */

static void key_make(bool fresh) {
    uint8_t seed[crypto_sign_SEEDBYTES];
    size_t len = sizeof seed;
    nvs_handle_t nvs;
    ESP_ERROR_CHECK(nvs_open(NVS_SPACE, NVS_READWRITE, &nvs));
    if (fresh) nvs_erase_key(nvs, NVS_SEED);
    if (fresh || nvs_get_blob(nvs, NVS_SEED, seed, &len) != ESP_OK || len != sizeof seed) {
        /* Wi-Fi is up by now, so this is the hardware RNG's true randomness (esp_random.h). */
        esp_fill_random(seed, sizeof seed);
        ESP_ERROR_CHECK(nvs_set_blob(nvs, NVS_SEED, seed, sizeof seed));
        ESP_ERROR_CHECK(nvs_commit(nvs));
        ESP_LOGI(TAG, "made a new key");
    }
    nvs_close(nvs);

    xSemaphoreTake(s_lock, portMAX_DELAY);
    crypto_sign_seed_keypair(s_public, s_secret, seed);
    xSemaphoreGive(s_lock);
    sodium_memzero(seed, sizeof seed);

    char shown[PR_KEY_CHARS + 1];
    pr_base64url(shown, sizeof shown, s_public, sizeof s_public);
    ESP_LOGI(TAG, "this Radio's key: %s", shown); /* the public half: no secret */
}

static void sodium_sign(void *ctx, const uint8_t *msg, size_t len, uint8_t sig[PR_SIG_BYTES]) {
    crypto_sign_detached(sig, NULL, msg, len, ctx);
}

int radio_sign_url(const char *method, char *url, size_t cap, const uint8_t body_hash[32]) {
    uint8_t nonce[PR_NONCE_BYTES];
    esp_fill_random(nonce, sizeof nonce);
    xSemaphoreTake(s_lock, portMAX_DELAY);
    pr_signer k = {.sign = sodium_sign, .ctx = s_secret};
    memcpy(k.key, s_public, sizeof k.key);
    int n = pr_sign_url(&k, method, url, cap, pr_clock_now(&s_clock, now_ms()), nonce, body_hash);
    xSemaphoreGive(s_lock);
    return n;
}

/* ---- asking the service */

typedef struct {
    int status; /* -1: no answer */
    char date[48];
    char etag[PR_ETAG_MAX + 1];
    char retry_after[48];
    char body[BODY_MAX];
    size_t len;
} answer;

static esp_err_t on_http(esp_http_client_event_t *e) {
    answer *a = e->user_data;
    if (e->event_id != HTTP_EVENT_ON_HEADER) return ESP_OK;
    if (strcasecmp(e->header_key, "Date") == 0) strlcpy(a->date, e->header_value, sizeof a->date);
    if (strcasecmp(e->header_key, "ETag") == 0) strlcpy(a->etag, e->header_value, sizeof a->etag);
    if (strcasecmp(e->header_key, "Retry-After") == 0) strlcpy(a->retry_after, e->header_value, sizeof a->retry_after);
    return ESP_OK;
}

int64_t radio_service_now(void) {
    if (!s_lock) return now_ms(); /* joined by name: no radio_start, no clock */
    xSemaphoreTake(s_lock, portMAX_DELAY);
    int64_t t = pr_clock_now(&s_clock, now_ms());
    xSemaphoreGive(s_lock);
    return t;
}

void radio_saw_date(const char *date) {
    if (!date || !date[0] || !s_lock) return;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    pr_clock_set(&s_clock, date, now_ms());
    xSemaphoreGive(s_lock);
}

static void ask_once(const char *method, const char *path, const char *body, const char *if_none_match, answer *a) {
    static char url[URL_MAX];
    memset(a, 0, sizeof *a);
    a->status = -1;
    /* wss://host becomes https://host, and ws://host becomes http://host. */
    snprintf(url, sizeof url, "http%s%s", CONFIG_PR_SERVER_URL + 2, path);
    uint8_t hash[32];
    if (body) pr_sha256((const uint8_t *)body, strlen(body), hash);
    if (radio_sign_url(method, url, sizeof url, body ? hash : NULL) < 0) {
        ESP_LOGE(TAG, "%s %s: the signed URL doesn't fit", method, path);
        return;
    }
    const esp_http_client_config_t cfg = {
        .url = url,
        .method = body ? HTTP_METHOD_POST : HTTP_METHOD_GET,
        .crt_bundle_attach = esp_crt_bundle_attach,
        .timeout_ms = HTTP_TIMEOUT_MS,
        .event_handler = on_http,
        .user_data = a,
    };
    esp_http_client_handle_t http = esp_http_client_init(&cfg);
    if (!http) return;
    if (body) esp_http_client_set_header(http, "Content-Type", "application/json");
    if (if_none_match && if_none_match[0]) esp_http_client_set_header(http, "If-None-Match", if_none_match);
    int len = body ? (int)strlen(body) : 0;
    if (esp_http_client_open(http, len) == ESP_OK && (len == 0 || esp_http_client_write(http, body, len) == len) &&
        esp_http_client_fetch_headers(http) >= 0) {
        a->status = esp_http_client_get_status_code(http);
        for (int got; a->len < sizeof a->body - 1 &&
                      (got = esp_http_client_read(http, a->body + a->len, (int)(sizeof a->body - 1 - a->len))) > 0;) {
            a->len += (size_t)got;
        }
        a->body[a->len] = '\0';
    }
    esp_http_client_cleanup(http);
    radio_saw_date(a->date);
}

/* Signs and sends a request. On 401 Clock it has already taken the service's time from that
 * answer's Date, so it signs again and tries once more (RFC 0003, "Clocks"). */
static pr_answer_kind ask(const char *method, const char *path, const char *body, const char *if_none_match, answer *a) {
    ask_once(method, path, body, if_none_match, a);
    pr_answer_kind kind = pr_answer(a->status, a->body, a->len);
    if (kind == PR_ANS_CLOCK) {
        ESP_LOGW(TAG, "%s %s: 401 Clock, trying again by the service's clock", method, path);
        ask_once(method, path, body, if_none_match, a);
        kind = pr_answer(a->status, a->body, a->len);
        if (kind == PR_ANS_CLOCK) kind = PR_ANS_FAILED; /* once only */
    }
    if (kind != PR_ANS_OK && kind != PR_ANS_SAME) ESP_LOGW(TAG, "%s %s: %d %s", method, path, a->status, a->body);
    return kind;
}

/* ---- what the task asks, and what it does with the answer */

static pr_link s_link;
static pr_pair_answer s_pair; /* the last waiting answer, for the pairing screen */
static pr_channel_list s_next;
static int64_t s_listed_at;
static bool s_closed; /* the session shows CLOSED, by what this task told it */

/* Anything but 200 and 304: 403 and 410 by the key's state, 429 after Retry-After, and the rest
 * (400 unsigned, 401 after its retry, 404, 5xx, no answer) a failure with a backoff. */
static unsigned refused(pr_answer_kind kind, const answer *a) {
    if (kind == PR_ANS_CLOSED) {
        /* docs/protocol.md, "Closed Accounts": keep the key, the list and the Channel. */
        uint32_t wait = pr_closed_retry_ms(a->retry_after[0] ? a->retry_after : NULL);
        ESP_LOGW(TAG, "the Account is closed: asking again in %u s", (unsigned)(wait / 1000));
        s_closed = true;
        session_closed(wait);
        return pr_link_closed(&s_link, wait);
    }
    if (s_closed && (kind == PR_ANS_NOT_PAIRED || kind == PR_ANS_REMOVED)) {
        s_closed = false; /* the Account was erased, or the key removed: carry on as it says */
        session_opened();
    }
    switch (kind) {
    case PR_ANS_NOT_PAIRED: return pr_link_step(&s_link, PR_LEV_NOT_PAIRED, NULL);
    case PR_ANS_REMOVED: return pr_link_step(&s_link, PR_LEV_REMOVED, NULL);
    case PR_ANS_TOO_MANY: {
        unsigned wait = 0;
        xSemaphoreTake(s_lock, portMAX_DELAY);
        int64_t service_now = pr_clock_now(&s_clock, now_ms());
        xSemaphoreGive(s_lock);
        if (pr_retry_after(a->retry_after, service_now, &wait) != 0) wait = 0;
        return pr_link_too_many(&s_link, wait);
    }
    default: return pr_link_step(&s_link, PR_LEV_FAILED, NULL);
    }
}

static unsigned pair(void) {
    static answer a;
    static char body[64];
    snprintf(body, sizeof body, "{\"alg\":\"Ed25519\",\"model\":\"%s\"}", BOARD_NAME);
    pr_answer_kind kind = ask("POST", "/radio/pair", body, NULL, &a);
    pr_pair_answer got;
    if (kind != PR_ANS_OK) return refused(kind, &a);
    if (pr_parse_pair(a.body, a.len, &got) != 0) {
        ESP_LOGW(TAG, "POST /radio/pair: an answer we can't read: %s", a.body);
        return pr_link_step(&s_link, PR_LEV_FAILED, NULL);
    }
    if (got.state == PR_PAIR_PAIRED) {
        ESP_LOGI(TAG, "an Admin added this Radio as %s", got.name);
        return pr_link_step(&s_link, PR_LEV_PAIR_PAIRED, NULL);
    }
    if (strcmp(got.code, s_pair.code) != 0) ESP_LOGI(TAG, "Pairing code %s", got.code);
    s_pair = got;
    return pr_link_step(&s_link, PR_LEV_PAIR_WAITING, NULL);
}

static unsigned fetch_list(void) {
    static answer a;
    pr_answer_kind kind = ask("GET", "/radio/channels", NULL, s_link.list.etag, &a);
    s_listed_at = now_ms();
    if (kind != PR_ANS_OK && kind != PR_ANS_SAME) return refused(kind, &a);
    if (s_closed) {
        s_closed = false;
        session_opened();
    }
    if (kind == PR_ANS_SAME) return pr_link_step(&s_link, PR_LEV_LIST_SAME, NULL);
    if (pr_parse_channels(a.body, a.len, &s_next) != 0) {
        ESP_LOGW(TAG, "GET /radio/channels: an answer we can't read: %s", a.body);
        return pr_link_step(&s_link, PR_LEV_FAILED, NULL);
    }
    strlcpy(s_next.etag, a.etag, sizeof s_next.etag);
    ESP_LOGI(TAG, "%s has %u Channels%s%s", s_next.radio, (unsigned)s_next.count, s_next.count ? ", first " : "",
             s_next.count ? s_next.list[0].name : "");
    return pr_link_step(&s_link, PR_LEV_LIST, &s_next);
}

static void show_pairing(void) {
    char shown[8] = "";
    if (s_pair.code[0]) pr_code_show(s_pair.code, shown);
    board_show_pairing(shown, s_pair.qr);
}

static void radio_task(void *arg) {
    unsigned acts = pr_link_step(&s_link, PR_LEV_START, NULL);
    for (;;) {
        /* Carry out the actions in bit order. A request is put off by wait_ms; a nudge that comes
         * in meanwhile can replace it. */
        unsigned pending = 0;
        if (acts & PR_LACT_NEW_KEY) {
            ESP_LOGW(TAG, "this Radio's key was removed: making a new one");
            key_make(true);
            memset(&s_pair, 0, sizeof s_pair);
        }
        if (acts & PR_LACT_LEAVE) session_leave();
        if (acts & PR_LACT_SHOW_PAIRING) show_pairing();
        if (acts & (PR_LACT_JOIN | PR_LACT_RELABEL)) {
            const pr_channel *c = &s_link.list.list[s_link.on];
            board_set_channel(&s_link.list, s_link.on);
            board_show_pairing(NULL, NULL);
            memset(&s_pair, 0, sizeof s_pair);
            if (acts & PR_LACT_JOIN) session_join(c->ref, c->name, s_link.list.radio);
        }
        if (acts & (PR_LACT_PAIR | PR_LACT_FETCH_LIST)) pending = acts & (PR_LACT_PAIR | PR_LACT_FETCH_LIST);
        int64_t due = now_ms() + (pending ? s_link.wait_ms : 0);
        acts = 0;

        while (!acts) {
            int64_t until = pending ? due : s_listed_at + PR_LIST_EVERY_MS;
            int64_t ms = until - now_ms();
            nudge n;
            if (xQueueReceive(s_nudges, &n, ms > 0 ? pdMS_TO_TICKS(ms) + 1 : 0) == pdTRUE) {
                ESP_LOGD(TAG, "nudged: %d, closed %u ms", n.ev, (unsigned)n.closed_ms);
                if (n.closed_ms) s_closed = true; /* the session shows CLOSED already */
                /* With nothing to do, the wait goes on. */
                acts = n.closed_ms ? pr_link_closed(&s_link, n.closed_ms) : pr_link_step(&s_link, n.ev, NULL);
                continue;
            }
            if (now_ms() < until) continue;
            if (pending & PR_LACT_PAIR) acts = pair();
            else if (pending & PR_LACT_FETCH_LIST) acts = fetch_list();
            else acts = pr_link_step(&s_link, PR_LEV_HOURLY, NULL);
            pending = 0;
            if (!acts) s_listed_at = now_ms(); /* nothing to do: wait out the next hour */
        }
    }
}

void radio_nudge(pr_link_event ev) {
    const nudge n = {.ev = ev};
    if (s_nudges && xQueueSend(s_nudges, &n, 0) != pdTRUE) ESP_LOGW(TAG, "nudge %d lost", ev);
}

void radio_closed(uint32_t wait_ms) {
    const nudge n = {.closed_ms = wait_ms ? wait_ms : PR_CLOSED_WAIT_MS};
    if (s_nudges && xQueueSend(s_nudges, &n, 0) != pdTRUE) ESP_LOGW(TAG, "closed lost");
}

void radio_start(void) {
    if (sodium_init() < 0) {
        ESP_LOGE(TAG, "libsodium did not start: no pairing");
        return;
    }
    s_lock = xSemaphoreCreateMutex();
    s_nudges = xQueueCreate(8, sizeof(nudge));
    assert(s_lock && s_nudges);
    pr_link_init(&s_link);
    key_make(false);
    s_listed_at = now_ms();
    /* TLS wants about 8 KB; the answers are static. */
    xTaskCreate(radio_task, "radio", 8 * 1024, NULL, 4, NULL);
}
