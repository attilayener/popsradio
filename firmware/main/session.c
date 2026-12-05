/* One task owns everything here. The WebSocket task, the button task and capture only post to
 * its inbox, so the push-to-talk state machine (core/ptt.c) and the Turn counters need no lock,
 * and every send to the Channel service comes from the same task, in order. */
#include "session.h"

#include <math.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>

#include "cJSON.h"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "esp_websocket_client.h"
#include "freertos/FreeRTOS.h"
#include "freertos/idf_additions.h"
#include "freertos/ringbuf.h"
#include "freertos/task.h"

#include "audio.h"
#include "closed.h"
#include "frame.h"
#include "preroll.h"
#include "ptt.h"

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "codec 0 is little-endian; samples are copied as they lie in memory");

#define PING_MS 30000
#define PONG_TIMEOUT_MS 10000
#define BACKOFF_MIN_MS 1000
#define BACKOFF_MAX_MS 30000
#define SEND_TIMEOUT pdMS_TO_TICKS(1000)
#define WS_BUFFER_BYTES 2048 /* over PR_MAX_FRAME_BYTES, so every Frame arrives in one event */
#define INBOX_BYTES (64 * 1024)
#define MAX_MEMBERS 10
#define WS_OP_TEXT 1
#define WS_OP_BINARY 2
#define WS_OP_CLOSE 8

static const char *TAG = "session";

/* The wait after a close, or a refusal we can't read a Retry-After from. */
static const uint32_t CLOSED_WAIT = PR_CLOSED_WAIT_MS;

typedef enum { MSG_BUTTON, MSG_PCM, MSG_WS_OPEN, MSG_WS_DOWN, MSG_WS_TEXT, MSG_WS_FRAME, MSG_CLOSED } msg_kind;

/* data starts 8 bytes in and inbox items are word-aligned, so a Frame's audio (8 more bytes in)
 * can be read as int16_t where it lies. */
typedef struct {
    uint8_t kind;
    uint8_t down;  /* MSG_BUTTON */
    uint16_t len;
    uint32_t conn; /* MSG_WS_*: which connection it came from */
    uint8_t data[];
} msg;

static struct {
    pr_ptt ptt;
    pr_preroll preroll;
    uint16_t you;

    /* Our Turn. spurt carries on across reconnects. */
    uint16_t spurt, seq;
    unsigned sent;
    int64_t floor_asked_ms;

    uint16_t talker;       /* who else has the Floor, 0 for nobody */
    bool private_on;       /* the Channel's mode: while Private, no Turn is sent for a Transcript */
    const char *link_note; /* why there is no link, for the screen */
    pr_closed closed;      /* the Account is closed, and when to check again */

    struct {
        bool open;
        uint16_t sender, spurt, next_seq;
        unsigned frames, lost;
    } heard;

    struct {
        uint16_t id;
        char name[48];
    } members[MAX_MEMBERS];

    uint32_t conn; /* the open connection; 0 when there is none */
    int64_t ping_at, pong_due; /* ms since boot; pong_due 0 when no pong is owed */
    int backoff_ms;
} s = {.spurt = UINT16_MAX, .backoff_ms = BACKOFF_MIN_MS, .link_note = "connecting"};

static esp_websocket_client_handle_t s_ws;
static RingbufHandle_t s_inbox;
static session_view_cb s_view_cb;

static int64_t now_ms(void) {
    return esp_timer_get_time() / 1000;
}

static bool post(msg_kind kind, bool down, uint32_t conn, const void *data, size_t len, TickType_t wait) {
    msg *m;
    if (xRingbufferSendAcquire(s_inbox, (void **)&m, sizeof *m + len, wait) != pdTRUE) return false;
    *m = (msg){.kind = kind, .down = down, .len = (uint16_t)len, .conn = conn};
    if (len) memcpy(m->data, data, len);
    xRingbufferSendComplete(s_inbox, m);
    return true;
}

/* ---- our Turn's recording, for its Transcript (docs/protocol.md, "Transcripts"). The session
 * task fills it; the upload task POSTs it to /transcribe, so the session never waits on HTTP. */

#define WAV_HEADER_BYTES 44
#define REC_MAX_BYTES (62 * 50 * PR_PCM16_BYTES) /* the protocol's longest Turn */
#define REC_TIMEOUT_MS 30000

static struct {
    uint8_t *wav; /* in PSRAM: the WAV header, then the Turn as sent */
    size_t pcm_bytes;
    bool skip;             /* this Turn began while the last one was still uploading */
    atomic_bool uploading; /* the upload task is reading wav */
    uint16_t who, spurt;   /* of the Turn being uploaded */
    TaskHandle_t task;
} rec;

static size_t url_encode(char *out, size_t cap, const char *in);

static void rec_begin(void) {
    /* ponytail: one recording. A Turn that starts while the last is still uploading (a second or
     * two) gets no Transcript; give the upload its own copy if that shows up in use. */
    rec.skip = atomic_load(&rec.uploading);
    if (rec.skip) {
        /* pcm_bytes stays as it is: the upload task may not have read it yet. */
        ESP_LOGW(TAG, "the last Turn is still uploading: this Turn gets no Transcript");
        return;
    }
    rec.pcm_bytes = 0;
}

static void rec_add(const uint8_t *pcm) {
    if (rec.skip || rec.pcm_bytes + PR_PCM16_BYTES > REC_MAX_BYTES) return;
    memcpy(rec.wav + WAV_HEADER_BYTES + rec.pcm_bytes, pcm, PR_PCM16_BYTES);
    rec.pcm_bytes += PR_PCM16_BYTES;
}

static void rec_send(uint16_t who, uint16_t spurt, bool private_on) {
    if (rec.skip || rec.pcm_bytes == 0) return;
    /* How loud the Turn was, for tuning PR_MIC_GAIN_DB: full scale is 32767. */
    const int16_t *samples = (const int16_t *)(rec.wav + WAV_HEADER_BYTES);
    size_t count = rec.pcm_bytes / 2;
    int peak = 0;
    uint64_t squares = 0;
    for (size_t i = 0; i < count; i++) {
        int v = samples[i] < 0 ? -samples[i] : samples[i];
        if (v > peak) peak = v;
        squares += (uint64_t)(v * v);
    }
    ESP_LOGI(TAG, "Turn %u level: rms %d, peak %d of 32767", spurt, (int)sqrt((double)(squares / count)), peak);
    if (private_on) {
        ESP_LOGI(TAG, "the Channel is Private: Turn %u is not sent for a Transcript", spurt);
        rec.pcm_bytes = 0;
        return;
    }
    /* 16 kHz mono 16-bit PCM. Little-endian, as the assert at the top of this file promises. */
    const uint32_t riff = 36 + (uint32_t)rec.pcm_bytes, fmt_len = 16, rate = 16000, byte_rate = 32000, data = (uint32_t)rec.pcm_bytes;
    const uint16_t pcm_format = 1, channels = 1, block = 2, bits = 16;
    uint8_t *h = rec.wav;
    memcpy(h, "RIFF", 4);
    memcpy(h + 4, &riff, 4);
    memcpy(h + 8, "WAVEfmt ", 8);
    memcpy(h + 16, &fmt_len, 4);
    memcpy(h + 20, &pcm_format, 2);
    memcpy(h + 22, &channels, 2);
    memcpy(h + 24, &rate, 4);
    memcpy(h + 28, &byte_rate, 4);
    memcpy(h + 32, &block, 2);
    memcpy(h + 34, &bits, 2);
    memcpy(h + 36, "data", 4);
    memcpy(h + 40, &data, 4);

    rec.who = who;
    rec.spurt = spurt;
    rec.skip = true; /* until the next rec_begin: this Turn is handed over */
    atomic_store(&rec.uploading, true);
    xTaskNotifyGive(rec.task);
}

/* The upload's Retry-After, for a 423. Only rec_task's HTTP client writes it. */
static char rec_retry_after[16];

static esp_err_t rec_on_http(esp_http_client_event_t *e) {
    if (e->event_id == HTTP_EVENT_ON_HEADER && strcasecmp(e->header_key, "Retry-After") == 0) {
        strlcpy(rec_retry_after, e->header_value, sizeof rec_retry_after);
    }
    return ESP_OK;
}

static void rec_task(void *arg) {
    static char url[640];
    for (;;) {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        const unsigned who = rec.who, spurt = rec.spurt;
        const size_t total = WAV_HEADER_BYTES + rec.pcm_bytes;

        /* wss://host becomes https://host, and ws://host becomes http://host.
         * TEMPORARY(hack day): the shared test token goes in the URL. */
        size_t n = (size_t)snprintf(url, sizeof url, "http%s/transcribe?token=", CONFIG_PR_SERVER_URL + 2);
        n += url_encode(url + n, sizeof url - n, CONFIG_PR_TOKEN);
        snprintf(url + n, sizeof url - n, "&channel=%s&who=%u&spurt=%u", CONFIG_PR_CHANNEL, who, spurt);
        const esp_http_client_config_t cfg = {
            .url = url,
            .method = HTTP_METHOD_POST,
            .crt_bundle_attach = esp_crt_bundle_attach,
            .timeout_ms = REC_TIMEOUT_MS,
            .event_handler = rec_on_http,
        };
        esp_http_client_handle_t http = esp_http_client_init(&cfg);
        if (!http) {
            ESP_LOGE(TAG, "Transcript of Turn %u: no HTTP client", spurt);
            atomic_store(&rec.uploading, false);
            continue;
        }
        esp_http_client_set_header(http, "Content-Type", "audio/wav");
        int64_t began = now_ms();
        rec_retry_after[0] = '\0';
        bool sent = esp_http_client_open(http, (int)total) == ESP_OK;
        for (size_t done = 0; sent && done < total;) {
            int wrote = esp_http_client_write(http, (const char *)rec.wav + done, (int)(total - done));
            if (wrote <= 0) sent = false;
            else done += (size_t)wrote;
        }
        atomic_store(&rec.uploading, false); /* the recording is free for the next Turn */

        int status = sent && esp_http_client_fetch_headers(http) >= 0 ? esp_http_client_get_status_code(http) : -1;
        if (status == 200) {
            ESP_LOGI(TAG, "Transcript of Turn %u: sent %u bytes, answered in %d ms", spurt, (unsigned)total, (int)(now_ms() - began));
        } else if (status == 423) {
            /* The Account is closed (docs/protocol.md, "Closed Accounts"). The connection goes too, with `closed`. */
            uint32_t retry_ms = pr_closed_retry_ms(rec_retry_after[0] ? rec_retry_after : NULL);
            ESP_LOGW(TAG, "Transcript of Turn %u refused: the Account is closed (Retry-After %s)", spurt, rec_retry_after);
            post(MSG_CLOSED, false, 0, &retry_ms, sizeof retry_ms, portMAX_DELAY);
        } else {
            ESP_LOGW(TAG, "Transcript of Turn %u failed: %s %d (409 Private, 413 too long, 502 transcription failed)", spurt,
                     sent ? "HTTP" : "could not send, status", status);
        }
        esp_http_client_cleanup(http);
    }
}

/* ---- sending */

static void send_text(const char *json) {
    if (!esp_websocket_client_is_connected(s_ws)) return;
    if (esp_websocket_client_send_text(s_ws, json, (int)strlen(json), SEND_TIMEOUT) < 0) {
        ESP_LOGW(TAG, "could not send %s", json);
    }
}

static void send_frame(const uint8_t *pcm) {
    uint8_t out[PR_HEADER_BYTES + PR_PCM16_BYTES];
    const pr_header h = {.codec = PR_CODEC_PCM16, .sender = s.you, .spurt = s.spurt, .seq = s.seq};
    size_t n = pr_encode(&h, pcm, PR_PCM16_BYTES, out, sizeof out);
    if (!esp_websocket_client_is_connected(s_ws)) return;
    if (esp_websocket_client_send_bin(s_ws, (const char *)out, (int)n, SEND_TIMEOUT) < 0) {
        ESP_LOGW(TAG, "could not send Frame %u of Turn %u", s.seq, s.spurt);
        return;
    }
    s.seq++;
    s.sent++;
    rec_add(pcm);
}

static void sound(pr_sound which, const char *name) {
    ESP_LOGI(TAG, "sound: %s", name);
    audio_sound(which);
}

/* ---- the actions core/ptt.c asks for, in ascending bit order as ptt.h requires */

static void run(unsigned acts) {
    if (acts & PR_ACT_SEND_FLOOR) {
        s.spurt++;
        s.seq = 0;
        s.sent = 0;
        rec_begin();
        ESP_LOGI(TAG, "floor asked (Turn %u)", s.spurt);
        s.floor_asked_ms = now_ms();
        send_text("{\"t\":\"floor\"}");
    }
    if (acts & PR_ACT_START_CAPTURE) audio_capture(true);
    if (acts & PR_ACT_STOP_CAPTURE) audio_capture(false);
    if (acts & PR_ACT_FLUSH_PREROLL) {
        ESP_LOGI(TAG, "Pre-roll: sending %u Frames", (unsigned)s.preroll.count);
        for (const uint8_t *pcm; (pcm = pr_preroll_pop(&s.preroll)) != NULL;) send_frame(pcm);
    }
    if (acts & PR_ACT_DISCARD_PREROLL) {
        ESP_LOGI(TAG, "Pre-roll: thrown away (%u Frames)", (unsigned)s.preroll.count);
        pr_preroll_clear(&s.preroll);
    }
    if (acts & PR_ACT_SEND_END) {
        send_text("{\"t\":\"end\"}");
        ESP_LOGI(TAG, "Turn %u ended: %u Frames sent", s.spurt, s.sent);
        rec_send(s.you, s.spurt, s.private_on);
    }
    if (acts & PR_ACT_CHIRP) sound(PR_SOUND_CHIRP, "chirp");
    if (acts & PR_ACT_BUSY) sound(PR_SOUND_BUSY, "busy");
    if (acts & PR_ACT_NO_LINK) sound(PR_SOUND_NO_LINK, "no link");
    if (acts & PR_ACT_ROGER) sound(PR_SOUND_ROGER, "roger");
}

static void on_pcm(const uint8_t *pcm) {
    if (!s.ptt.held) return;
    if (s.ptt.state == PR_REQUESTING) pr_preroll_push(&s.preroll, pcm);
    else if (s.ptt.state == PR_TALKING) send_frame(pcm);
}

/* ---- Members */

static const char *name_of(int id) {
    for (int i = 0; i < MAX_MEMBERS; i++) {
        if (s.members[i].id == id && id != 0) return s.members[i].name;
    }
    return "Someone"; /* docs/client-behaviour.md: the name for a Member this Radio never saw one for */
}

static void member_set(int id, const char *name, bool present) {
    int slot = -1;
    for (int i = 0; i < MAX_MEMBERS; i++) {
        if (s.members[i].id == id) {
            slot = i;
            break;
        }
        if (s.members[i].id == 0 && slot < 0) slot = i;
    }
    if (slot < 0) return;
    s.members[slot].id = present ? (uint16_t)id : 0;
    strlcpy(s.members[slot].name, name, sizeof s.members[slot].name);
}

/* ---- heard Turns */

static void heard_close(const char *why) {
    if (!s.heard.open) return;
    ESP_LOGI(TAG, "heard Turn from %u (%s), spurt %u: %u Frames, %u lost to seq gaps (%s)", s.heard.sender,
             name_of(s.heard.sender), s.heard.spurt, s.heard.frames, s.heard.lost, why);
    s.heard.open = false;
    audio_heard_end();
}

static void on_frame(const uint8_t *in, size_t len) {
    pr_header h;
    const uint8_t *pcm;
    size_t pcm_len;
    if (pr_decode(in, len, &h, &pcm, &pcm_len) != 0 || h.codec != PR_CODEC_PCM16 || pcm_len != PR_PCM16_BYTES) {
        ESP_LOGD(TAG, "dropped a bad Frame (%u bytes)", (unsigned)len);
        return;
    }
    /* An `end` closes the heard Turn, so the next Frame opens a new one even when the service
     * has reused the sender id and the spurt matches. */
    if (!s.heard.open || s.heard.sender != h.sender || s.heard.spurt != h.spurt) {
        heard_close("a new Turn started");
        s.heard.open = true;
        s.heard.sender = h.sender;
        s.heard.spurt = h.spurt;
        s.heard.next_seq = h.seq; /* joining mid-Turn: what came before isn't lost, just not ours */
        s.heard.frames = 0;
        s.heard.lost = 0;
        ESP_LOGI(TAG, "hearing Talker %u (%s), spurt %u", h.sender, name_of(h.sender), h.spurt);
        sound(PR_SOUND_KERCHUNK, "kerchunk");
    }
    uint16_t ahead = (uint16_t)(h.seq - s.heard.next_seq);
    if (ahead >= 0x8000) {
        ESP_LOGD(TAG, "dropped Frame seq %u, already past it", h.seq);
        return;
    }
    if (ahead) {
        ESP_LOGW(TAG, "seq gap: expected %u, got %u", s.heard.next_seq, h.seq);
        s.heard.lost += ahead;
    }
    s.heard.next_seq = (uint16_t)(h.seq + 1);
    s.heard.frames++;
    ESP_LOGD(TAG, "Frame from %u, spurt %u, seq %u", h.sender, h.spurt, h.seq);
    audio_heard(&h, pcm);
}

/* ---- control messages */

static int num(const cJSON *m, const char *key) {
    const cJSON *v = cJSON_GetObjectItem(m, key);
    return cJSON_IsNumber(v) ? v->valueint : -1;
}

static const char *str(const cJSON *m, const char *key) {
    const char *v = cJSON_GetStringValue(cJSON_GetObjectItem(m, key));
    return v ? v : "";
}

static void on_joined(const cJSON *m) {
    int you = num(m, "you");
    if (you < 1 || you > UINT16_MAX) {
        ESP_LOGW(TAG, "joined without a usable id, ignored");
        return;
    }
    s.you = (uint16_t)you;
    s.private_on = cJSON_IsTrue(cJSON_GetObjectItem(m, "private"));
    memset(s.members, 0, sizeof s.members);
    char list[256] = "";
    size_t at = 0;
    const cJSON *member;
    cJSON_ArrayForEach(member, cJSON_GetObjectItem(m, "members")) {
        int id = num(member, "id");
        if (id < 1 || id > UINT16_MAX) continue;
        member_set(id, str(member, "name"), true);
        if (at < sizeof list) at += (size_t)snprintf(list + at, sizeof list - at, "%s%d %s", at ? ", " : "", id, name_of(id));
    }
    int talking = num(m, "talking");
    ESP_LOGI(TAG, "joined Channel %s as %s, id %u. Members: %s. Talker: %s", CONFIG_PR_CHANNEL, CONFIG_PR_NAME, s.you,
             list, talking > 0 ? name_of(talking) : "none");
    run(pr_ptt_event(&s.ptt, PR_EV_LINK_UP));
    if (talking > 0 && talking != you) {
        s.talker = (uint16_t)talking;
        run(pr_ptt_event(&s.ptt, PR_EV_OTHER_TALKING));
    }
}

static void on_end(int who, const char *reason) {
    if (who == s.you) {
        /* The service echoes our own `end` back. By then we may have pressed again, and ptt.c
         * only acts on END_MINE while TALKING, which a new press cannot have reached yet: the
         * service answers in order, so the echo always comes before the next `granted`. */
        if (s.ptt.state == PR_TALKING) {
            ESP_LOGW(TAG, "the service ended our Turn %u (%s): %u Frames sent", s.spurt, reason, s.sent);
            rec_send(s.you, s.spurt, s.private_on);
        }
        run(pr_ptt_event(&s.ptt, PR_EV_END_MINE));
        return;
    }
    if (s.heard.open && s.heard.sender == who) heard_close(reason);
    else ESP_LOGI(TAG, "Turn from %d (%s) ended (%s), no Frames heard", who, name_of(who), reason);
    s.talker = 0;
    run(pr_ptt_event(&s.ptt, PR_EV_END_OTHER));
}

static void on_text(const char *text, size_t len) {
    cJSON *m = cJSON_ParseWithLength(text, len);
    if (!m) return;
    const char *t = str(m, "t");
    if (strcmp(t, "pong") == 0) {
        s.pong_due = 0;
    } else if (strcmp(t, "joined") == 0) {
        on_joined(m);
    } else if (strcmp(t, "member") == 0) {
        bool present = cJSON_IsTrue(cJSON_GetObjectItem(m, "present"));
        ESP_LOGI(TAG, "Member %d (%s) %s", num(m, "id"), str(m, "name"), present ? "joined" : "left");
        if (num(m, "id") > 0) member_set(num(m, "id"), str(m, "name"), present);
    } else if (strcmp(t, "granted") == 0) {
        if (s.ptt.state == PR_REQUESTING) ESP_LOGI(TAG, "granted %d ms after floor", (int)(now_ms() - s.floor_asked_ms));
        run(pr_ptt_event(&s.ptt, PR_EV_GRANTED));
    } else if (strcmp(t, "denied") == 0) {
        ESP_LOGI(TAG, "denied %d ms after floor: %d (%s) has the Floor", (int)(now_ms() - s.floor_asked_ms), num(m, "who"),
                 name_of(num(m, "who")));
        run(pr_ptt_event(&s.ptt, PR_EV_DENIED));
    } else if (strcmp(t, "talking") == 0) {
        if (num(m, "who") != s.you) {
            ESP_LOGI(TAG, "Talker is %d (%s)", num(m, "who"), name_of(num(m, "who")));
            s.talker = (uint16_t)num(m, "who");
            run(pr_ptt_event(&s.ptt, PR_EV_OTHER_TALKING));
        }
    } else if (strcmp(t, "end") == 0) {
        on_end(num(m, "who"), str(m, "reason"));
    } else if (strcmp(t, "private") == 0) {
        s.private_on = cJSON_IsTrue(cJSON_GetObjectItem(m, "on"));
        ESP_LOGI(TAG, "%s turned Private %s", str(m, "name"), s.private_on ? "on" : "off");
    }
    cJSON_Delete(m);
}

/* ---- the link */

static void link_down(const char *why) {
    s.link_note = why;
    if (s.conn == 0) return;
    ESP_LOGW(TAG, "link down: %s", why);
    s.conn = 0;
    s.talker = 0;
    s.pong_due = 0;
    if (s.ptt.state == PR_TALKING) ESP_LOGW(TAG, "Turn %u cut short: %u Frames sent", s.spurt, s.sent);
    run(pr_ptt_event(&s.ptt, PR_EV_LINK_DOWN));
    heard_close("link down");
    s.you = 0;
}

static void next_backoff(void) {
    /* Protocol "Reconnecting": 1 s doubling to 30 s, plus up to 1 s of random delay. The client
     * reads this while it waits, so setting it after the drop still shapes this wait. While the
     * Account is closed the join waits for Retry-After instead ("Closed Accounts"), every time and
     * no more: the client's wait began a moment before this, so a second on top keeps it from
     * ever being sooner. */
    uint32_t closed_ms = pr_closed_wait_left(&s.closed, (uint32_t)now_ms());
    int wait_ms = closed_ms ? (int)closed_ms + BACKOFF_MIN_MS : s.backoff_ms;
    esp_websocket_client_set_reconnect_timeout(s_ws, wait_ms + (int)(esp_random() % 1000));
    if (!closed_ms) s.backoff_ms = s.backoff_ms * 2 > BACKOFF_MAX_MS ? BACKOFF_MAX_MS : s.backoff_ms * 2;
}

static void pong_missed(void) {
    link_down("no pong within 10 s");
    /* ponytail: restarting the client reconnects at once, not after the protocol's backoff; a
     * failed attempt then backs off as usual. Add a delayed start if a pong timeout storm shows up. */
    esp_websocket_client_stop(s_ws);
    esp_websocket_client_start(s_ws);
}

static void handle(const msg *m) {
    switch ((msg_kind)m->kind) {
    case MSG_BUTTON:
        run(pr_ptt_event(&s.ptt, m->down ? PR_EV_DOWN : PR_EV_UP));
        /* Closed, a press checks again (at most once a minute, never before Retry-After), so
         * someone just told it's open again can try at once. It buzzed as with no link. */
        if (m->down && s.ptt.state == PR_NO_LINK && pr_closed_press_checks(&s.closed, (uint32_t)now_ms())) {
            ESP_LOGI(TAG, "the Account is closed: a press checks again now");
            esp_websocket_client_stop(s_ws);
            esp_websocket_client_start(s_ws);
        }
        return;
    case MSG_PCM:
        on_pcm(m->data);
        return;
    case MSG_WS_OPEN:
        s.conn = m->conn;
        s.backoff_ms = BACKOFF_MIN_MS;
        s.ping_at = now_ms() + PING_MS;
        s.pong_due = 0;
        s.link_note = "joining";
        if (s.closed.closed) ESP_LOGI(TAG, "the Account is open again");
        pr_closed_opened(&s.closed); /* the join was not refused with 423 */
        ESP_LOGI(TAG, "connected, waiting for joined");
        return;
    case MSG_WS_DOWN:
        next_backoff();
        if (m->conn == s.conn) link_down(s.conn ? "connection lost" : "no answer from the service");
        return;
    case MSG_WS_TEXT:
    case MSG_WS_FRAME:
        /* A connection that has been replaced can still have messages in the inbox. */
        if (m->conn != s.conn) return;
        if (m->kind == MSG_WS_TEXT) on_text((const char *)m->data, m->len);
        else on_frame(m->data, m->len);
        return;
    case MSG_CLOSED: {
        /* docs/protocol.md, "Closed Accounts": keep everything, show CLOSED, and don't join again
         * before Retry-After. The drop that follows (MSG_WS_DOWN) sets the wait. */
        uint32_t retry_ms;
        memcpy(&retry_ms, m->data, sizeof retry_ms);
        uint32_t wait = pr_closed_closed(&s.closed, (uint32_t)now_ms(), retry_ms);
        s.link_note = "the Account is closed";
        ESP_LOGW(TAG, "the Account is closed: checking again in %u s", (unsigned)(wait / 1000));
        return;
    }
    }
}

static void publish_view(void) {
    static session_view shown;
    session_view v;
    memset(&v, 0, sizeof v); /* padding too: the comparison below is bytewise */
    v.state = s.ptt.state;
    v.held = s.ptt.held;
    v.private_on = s.private_on;
    v.closed = s.closed.closed;
    if (s.ptt.other_talking) strlcpy(v.talker, name_of(s.talker), sizeof v.talker);
    if (v.state == PR_NO_LINK) strlcpy(v.detail, s.link_note, sizeof v.detail);
    if (memcmp(&v, &shown, sizeof v) == 0) return;
    shown = v;
    if (s_view_cb) s_view_cb(&v);
}

static void session_task(void *arg) {
    for (;;) {
        publish_view();
        TickType_t wait = portMAX_DELAY;
        if (s.conn) {
            int64_t due = s.pong_due && s.pong_due < s.ping_at ? s.pong_due : s.ping_at;
            int64_t ms = due - now_ms();
            wait = ms > 0 ? pdMS_TO_TICKS(ms) + 1 : 0;
        }
        size_t size;
        msg *m = xRingbufferReceive(s_inbox, &size, wait);
        if (m) {
            handle(m);
            vRingbufferReturnItem(s_inbox, m);
        }
        if (!s.conn) continue;
        int64_t now = now_ms();
        if (s.pong_due && now >= s.pong_due) {
            pong_missed();
        } else if (now >= s.ping_at) {
            /* Exactly these bytes: the service answers them without waking the Channel. */
            send_text("{\"t\":\"ping\"}");
            s.ping_at = now + PING_MS;
            s.pong_due = now + PONG_TIMEOUT_MS;
        }
    }
}

static void on_ws(void *arg, esp_event_base_t base, int32_t id, void *event) {
    static uint32_t conn; /* only the WebSocket task runs this */
    const esp_websocket_event_data_t *e = event;
    msg_kind kind;
    const void *data = NULL;
    size_t len = 0;
    switch (id) {
    case WEBSOCKET_EVENT_CONNECTED:
        conn++;
        kind = MSG_WS_OPEN;
        break;
    case WEBSOCKET_EVENT_DISCONNECTED:
    case WEBSOCKET_EVENT_CLOSED:
        kind = MSG_WS_DOWN;
        break;
    case WEBSOCKET_EVENT_ERROR: {
        int status = e->error_handle.esp_ws_handshake_status_code;
        if (status >= 400) {
            ESP_LOGE(TAG, "the Channel service refused us: HTTP %d (401 wrong token, 400 bad Channel or name, 409 Channel full, 423 Account closed)",
                     status);
        }
        if (status != 423) return;
        /* ponytail: esp_websocket_client only hands over a refusal's headers from ESP-IDF 6 (its
         * header callback), so a 423 on the join waits the minute the service sends today. The
         * client sends this before the disconnect, so MSG_CLOSED is in the inbox first. */
        kind = MSG_CLOSED;
        break;
    }
    case WEBSOCKET_EVENT_DATA:
        if (e->op_code == WS_OP_CLOSE) {
            /* The close's body is its 2-byte code, then the reason. A close carries no Retry-After. */
            if (e->payload_offset != 0 || e->data_len < 2 || !pr_closed_reason(e->data_ptr + 2, (size_t)e->data_len - 2)) return;
            kind = MSG_CLOSED;
            break;
        }
        if (e->op_code != WS_OP_TEXT && e->op_code != WS_OP_BINARY) return;
        if (e->payload_offset != 0 || e->data_len != e->payload_len) {
            ESP_LOGD(TAG, "dropped part of a %d-byte message, too big", e->payload_len);
            return;
        }
        kind = e->op_code == WS_OP_TEXT ? MSG_WS_TEXT : MSG_WS_FRAME;
        data = e->data_ptr;
        len = (size_t)e->data_len;
        break;
    default:
        return;
    }
    if (kind == MSG_CLOSED) data = &CLOSED_WAIT, len = sizeof CLOSED_WAIT;
    /* ponytail: the WebSocket task holds the client's lock here, so it must not wait forever on
     * a session task that may itself be waiting to send. After 500 ms of a full inbox (over 1.5 s
     * of unprocessed Frames) the message is lost; force a reconnect here if that ever shows up. */
    if (!post(kind, false, conn, data, len, pdMS_TO_TICKS(500))) ESP_LOGE(TAG, "inbox full, dropped a message from the service");
}

/* ---- public */

void session_button(bool down) {
    if (!post(MSG_BUTTON, down, 0, NULL, 0, portMAX_DELAY)) ESP_LOGE(TAG, "button %s lost", down ? "down" : "up");
}

void session_send_pcm(const int16_t *samples, size_t n) {
    static unsigned dropped;
    if (n != PR_PCM16_SAMPLES) return;
    if (!post(MSG_PCM, false, 0, samples, PR_PCM16_BYTES, 0) && dropped++ % 50 == 0) {
        ESP_LOGW(TAG, "inbox full, dropping captured Frames (%u so far)", dropped);
    }
}

void session_set_view_cb(session_view_cb cb) {
    s_view_cb = cb;
}

static size_t url_encode(char *out, size_t cap, const char *in) {
    size_t n = 0;
    for (; *in && n + 4 <= cap; in++) {
        unsigned char c = (unsigned char)*in;
        bool plain = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || strchr("-._~", c);
        if (plain) out[n++] = (char)c;
        else n += (size_t)snprintf(out + n, cap - n, "%%%02X", c);
    }
    out[n < cap ? n : cap - 1] = '\0';
    return n;
}

void session_start(void) {
    pr_ptt_init(&s.ptt);
    pr_closed_init(&s.closed);
    uint8_t *storage = heap_caps_malloc(PR_PREROLL_FRAMES * PR_PCM16_BYTES, MALLOC_CAP_SPIRAM);
    s_inbox = xRingbufferCreateWithCaps(INBOX_BYTES, RINGBUF_TYPE_NOSPLIT, MALLOC_CAP_SPIRAM);
    rec.wav = heap_caps_malloc(WAV_HEADER_BYTES + REC_MAX_BYTES, MALLOC_CAP_SPIRAM);
    assert(storage && s_inbox && rec.wav);
    /* Its stack is in PSRAM: internal memory is short (sdkconfig.defaults), and TLS wants 8 KB. */
    xTaskCreateWithCaps(rec_task, "transcript", 8 * 1024, NULL, 4, &rec.task, MALLOC_CAP_SPIRAM);
    pr_preroll_init(&s.preroll, storage, PR_PREROLL_FRAMES);

    /* TEMPORARY(hack day): the shared test token goes in the URL. */
    static char url[512];
    size_t n = (size_t)snprintf(url, sizeof url, "%s/channel/%s/ws?token=", CONFIG_PR_SERVER_URL, CONFIG_PR_CHANNEL);
    assert(n < sizeof url);
    n += url_encode(url + n, sizeof url - n, CONFIG_PR_TOKEN);
    n += (size_t)snprintf(url + n, sizeof url - n, "&name=");
    url_encode(url + n, sizeof url - n, CONFIG_PR_NAME);

    /* TEMPORARY(hack day): TLS only, no end-to-end sealing. The certificate bundle is only used for wss://. */
    const esp_websocket_client_config_t cfg = {
        .uri = url,
        .crt_bundle_attach = esp_crt_bundle_attach,
        .buffer_size = WS_BUFFER_BYTES,
        .reconnect_timeout_ms = BACKOFF_MIN_MS,
        .enable_close_reconnect = true,
        .task_stack = 6 * 1024,
    };
    s_ws = esp_websocket_client_init(&cfg);
    assert(s_ws);
    ESP_ERROR_CHECK(esp_websocket_register_events(s_ws, WEBSOCKET_EVENT_ANY, on_ws, NULL));
    xTaskCreate(session_task, "session", 8 * 1024, NULL, 6, NULL);
    ESP_LOGI(TAG, "connecting to %s, Channel %s, as %s", CONFIG_PR_SERVER_URL, CONFIG_PR_CHANNEL, CONFIG_PR_NAME);
    ESP_ERROR_CHECK(esp_websocket_client_start(s_ws));
}
