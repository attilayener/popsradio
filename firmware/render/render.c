/* Draws the puck's screens on this computer, with no puck: the real main/board/puck/ui.c and the
 * real LVGL, drawing into memory in place of the AMOLED. Writes one picture of every screen, each cut to the
 * round glass. It also presses the glass and checks which touches reach the talk button, and checks when the
 * screen sleeps and dims. `make`
 * here gives puck-screens.png. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bsp/esp-bsp.h"

#include "audio.h"
#include "ui.h"

enum { W = BSP_LCD_H_RES, H = BSP_LCD_V_RES, GAP = 24, COLS = 5, ROWS = 4 };
enum { SHEET_W = COLS * (W + GAP) + GAP, SHEET_H = ROWS * (H + GAP) + GAP };
#define SHEET_GREY 0x16

/* Where settings' controls land: read off the sheet. */
enum { SET_VOL_Y = 117, SET_MIC_Y = 197, SET_VOL_UP_X = 330, SET_MIC_DOWN_X = 136, SET_WIFI_Y = 316 };

static uint8_t s_screen[W * H * 4];           /* what the panel would be showing: B, G, R, unused */
static uint8_t s_sheet[SHEET_W * SHEET_H * 3]; /* every screen side by side: B, G, R */

/* ---- the board, as far as ui.c knows */

static void flush(lv_display_t *display, const lv_area_t *area, uint8_t *pixels) {
    int width = lv_area_get_width(area);
    for (int y = area->y1; y <= area->y2; y++, pixels += width * 4) memcpy(&s_screen[(y * W + area->x1) * 4], pixels, width * 4);
    lv_display_flush_ready(display);
}

lv_display_t *bsp_display_start(void) {
    static uint8_t draw[W * H * 4];
    lv_display_t *display = lv_display_create(W, H);
    lv_display_set_buffers(display, draw, NULL, sizeof draw, LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(display, flush);
    return display;
}
esp_err_t bsp_i2c_init(void) { return ESP_OK; }
void *bsp_i2c_get_handle(void) { return NULL; }
bool bsp_display_lock(int timeout_ms) { return true; }
void bsp_display_unlock(void) {}
static int s_brightness = 100;
int bsp_display_brightness_get(void) { return s_brightness; }
esp_err_t bsp_display_brightness_set(int percent) { return s_brightness = percent, ESP_OK; }

/* The power chip: every rail on, USB power there or not as s_usb says, and a short press of the
 * upper button when s_upper says, which the read clears as the puck's write back would. */
static bool s_usb = true, s_upper;
uint8_t render_pmic_read(uint8_t reg) {
    if (reg == 0x49) return s_upper ? (s_upper = false, 1 << 3) : 0;
    return reg == 0x00 ? s_usb << 5 : 0xFF;
}

/* The values main/Kconfig.projbuild starts the puck with. */
static int s_volume = 85, s_mic_gain = 37;
int audio_volume(void) { return s_volume; }
void audio_set_volume(int volume) { s_volume = volume; }
int audio_mic_gain(void) { return s_mic_gain; }
void audio_set_mic_gain(int db) { s_mic_gain = db; }
void audio_sound(pr_sound sound) {}

/* A voice for the meter: loud and quiet by turns, the same every run. */
int audio_level(void) {
    static unsigned n;
    static const int said[] = {900, 5200, 14000, 22000, 9000, 2600, 400, 3100, 12000, 26000, 17000, 6000, 1500, 200, 4800, 11000};
    return said[n++ % (sizeof said / sizeof said[0])];
}

/* ---- a finger */

static int s_talk_presses, s_wifi_setups;
static void on_touch(bool down) { s_talk_presses += down; }
static void on_wifi_setup(void) { s_wifi_setups++; }


static struct { int x, y; bool down; } s_finger;
static void finger_read(lv_indev_t *indev, lv_indev_data_t *data) {
    data->point.x = s_finger.x;
    data->point.y = s_finger.y;
    data->state = s_finger.down ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
}

static void pass(int ms) {
    for (int t = 0; t < ms; t += 10) {
        lv_tick_inc(10);
        lv_timer_handler();
    }
}

/* A short press of the upper button, and long enough for the puck to see it. */
static void upper(void) {
    s_upper = true;
    pass(200);
}

/* Taps the glass at x, y. Returns 1 if the tap pressed the talk button as `talks` says it should. */
static int tap(int x, int y, bool talks, const char *where) {
    int before = s_talk_presses;
    s_finger.x = x, s_finger.y = y, s_finger.down = true;
    pass(100);
    s_finger.down = false;
    pass(100);
    bool talked = s_talk_presses != before;
    if (talked != talks) fprintf(stderr, "FAIL: a tap on %s %s the talk button\n", where, talked ? "pressed" : "did not press");
    return talked == talks;
}

/* ---- the pictures */

/* Lets `ms` pass, and copies the screen into the next place on the sheet. */
static void snap(int ms) {
    static int taken;
    pass(ms);
    lv_refr_now(NULL);
    if (taken >= COLS * ROWS) return;
    int left = GAP + taken % COLS * (W + GAP), top = GAP + taken / COLS * (H + GAP);
    taken++;
    for (int y = 0; y < H; y++) {
        for (int x = 0; x < W; x++) {
            int dx = 2 * x + 1 - W, dy = 2 * y + 1 - H;
            if (dx * dx + dy * dy > W * W) continue; /* outside the round glass */
            memcpy(&s_sheet[((top + y) * SHEET_W + left + x) * 3], &s_screen[(y * W + x) * 4], 3);
        }
    }
}

/* Shows a view and snaps it. */
static void shot(pr_state state, bool held, const char *talker, const char *detail, bool wifi_up, int ms) {
    session_view view = {.state = state, .held = held, .private_on = detail[0] == 'P', .closed = strcmp(detail, "closed") == 0};
    strlcpy(view.talker, talker, sizeof view.talker);
    strlcpy(view.detail, detail, sizeof view.detail);
    ui_show(&view);
    ui_set_wifi(wifi_up);
    snap(ms);
}

int main(int argc, char **argv) {
    if (argc != 2) return fprintf(stderr, "usage: %s out.bmp\n", argv[0]), 2;
    memset(s_sheet, SHEET_GREY, sizeof s_sheet);
    lv_init();
    ui_start(on_touch, on_wifi_setup);

    lv_indev_t *finger = lv_indev_create();
    lv_indev_set_type(finger, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(finger, finger_read);

    /* In the order a puck meets them, then Private, then a drop: CONNECTING only after the 2 s a
     * short drop is given, and NOT CONNECTED while a press made off the Channel is held. Then a
     * closed Account, held down: CLOSED, a press and all. */
    shot(PR_NO_LINK, false, "", "", false, 400);
    shot(PR_READY, false, "", "", true, 100);
    shot(PR_REQUESTING, true, "", "", true, 100);
    shot(PR_TALKING, true, "", "", true, 1300);
    ui_show(&(session_view){.state = PR_READY});
    pass(100);
    shot(PR_LISTENING, false, "Chris", "", true, 100);
    shot(PR_WAIT, true, "Chris", "", true, 100);
    shot(PR_READY, false, "", "Private", true, 100);
    shot(PR_TALKING, true, "", "Private", true, 1300);
    ui_show(&(session_view){.state = PR_READY});
    shot(PR_NO_LINK, false, "", "connection lost", true, 2400);
    shot(PR_NO_LINK, true, "", "connection lost", true, 100);
    ui_show(&(session_view){.state = PR_READY});
    pass(100);
    shot(PR_NO_LINK, true, "", "closed", true, 100);
    /* No network: SET UP WI-FI over everything, and a tap on it does not talk (#406). */
    ui_set_setup("Pop's Radio 3F2A", NULL);
    shot(PR_NO_LINK, false, "", "", false, 100);
    if (!tap(W / 2, H / 2, false, "SET UP WI-FI")) return 1;
    ui_set_setup("Pop's Radio 3F2A", "Badgersden:\nwrong password"); /* a network from a phone failed */
    snap(100);
    ui_set_setup(NULL, NULL);

    /* Pairing (RFC 0003): asking for a code, then the code and its QR code; then added, on the
     * first Channel of its list. A touch on the pairing screen is not the talk button. */
    ui_show(&(session_view){.state = PR_NO_LINK, .detail = "not on a Channel"});
    ui_show_pairing("", "");
    snap(100);
    ui_show_pairing("K7P 2XM", "https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM");
    snap(100);
    if (!tap(W / 2, H / 2, false, "the pairing screen's QR code") || !tap(W / 2, 84, false, "the pairing screen's top")) return 1;
    ui_show_pairing(NULL, NULL);
    ui_set_channel("kitchen", "Hall puck");
    shot(PR_READY, false, "", "", true, 100);
    ui_set_channel("family", "Puck");

    /* The whole glass is the talk button, rim to rim (#393). */
    ui_show(&(session_view){.state = PR_READY});
    pass(100);
    int right = tap(W / 2, H / 2, true, "the middle") + tap(8, H / 2, true, "the rim at nine o'clock") +
                tap(W / 2, 6, true, "the rim at twelve o'clock") + tap(W / 2, 84, true, "the top") +
                tap(W / 2, H - 84, true, "the bottom") + tap(W / 2, H - 6, true, "the rim at six o'clock");
    if (right != 6) return 1;

    /* Settings, on a short press of the upper button: nothing on it talks, its buttons work, and it
     * closes on another press, after a while untouched, on Set up Wi-Fi, or when a Turn comes in. */
    upper();
    snap(100);
    int volume = s_volume, mic = s_mic_gain;
    right = tap(W / 2, H / 2, false, "settings") + tap(SET_VOL_UP_X, SET_VOL_Y, false, "settings' volume up") +
            tap(SET_MIC_DOWN_X, SET_MIC_Y, false, "settings' mic down");
    if (right != 3 || s_volume != volume + 5 || s_mic_gain != mic - 3)
        return fprintf(stderr, "FAIL: settings' buttons: volume %d, mic %d\n", s_volume, s_mic_gain), 1;
    upper();
    if (!tap(W / 2, H / 2, true, "the glass after settings closed")) return 1;
    upper();
    pass(8200);
    if (!tap(W / 2, H / 2, true, "the glass 8 s after settings opened")) return 1;
    upper();
    if (!tap(W / 2, SET_WIFI_Y, false, "settings' Set up Wi-Fi") || s_wifi_setups != 1)
        return fprintf(stderr, "FAIL: Set up Wi-Fi asked %d times\n", s_wifi_setups), 1;
    if (!tap(W / 2, H / 2, true, "the glass after Set up Wi-Fi")) return 1;
    upper();
    ui_show(&(session_view){.state = PR_LISTENING, .talker = "Chris"});
    pass(100);
    ui_show(&(session_view){.state = PR_READY});
    pass(100);
    if (!tap(W / 2, H / 2, true, "the glass after a Turn came in over settings")) return 1;

    /* Sleep and dim: dark after 30 s left alone; the waking tap does not talk; a held button or a
     * Turn keeps it lit and a Turn coming in wakes it; dimmer off USB power. */
    #define CHECK(ok, what) if (!(ok)) return fprintf(stderr, "FAIL: %s (brightness %d)\n", what, s_brightness), 1
    CHECK(s_brightness == 100, "lit and bright on USB power after a tap");
    pass(29000);
    CHECK(s_brightness == 100, "still lit after 29 s alone");
    pass(2000);
    CHECK(s_brightness == 0, "dark after 31 s alone");
    CHECK(tap(W / 2, H / 2, false, "the dark glass") && s_brightness == 100, "a tap wakes it and does not talk");
    CHECK(s_brightness == 100 && tap(W / 2, H / 2, true, "the woken glass"), "the next tap talks");
    ui_show(&(session_view){.state = PR_TALKING, .held = true});
    pass(40000);
    CHECK(s_brightness == 100, "lit through a 40 s Turn");
    ui_show(&(session_view){.state = PR_READY});
    pass(31000);
    CHECK(s_brightness == 0, "dark again 31 s after the Turn");
    ui_show(&(session_view){.state = PR_NO_LINK});
    pass(3000);
    CHECK(s_brightness == 0, "a dropped connection does not light it");
    ui_show(&(session_view){.state = PR_LISTENING});
    pass(100);
    CHECK(s_brightness == 100, "a Turn coming in lights it");
    s_usb = false;
    pass(1100);
    CHECK(s_brightness == 40, "dimmer off USB power");
    ui_show(&(session_view){.state = PR_READY});
    pass(31000);
    CHECK(s_brightness == 0, "dark on the battery too");

    /* A 24-bit BMP, bottom row first, each row padded to a multiple of four bytes. */
    enum { PAD = (4 - SHEET_W * 3 % 4) % 4, PIXEL_BYTES = (SHEET_W * 3 + PAD) * SHEET_H };
    uint32_t header[] = {54 + PIXEL_BYTES, 0, 54, 40, SHEET_W, SHEET_H, 1 | 24 << 16, 0, PIXEL_BYTES, 2835, 2835, 0, 0};
    FILE *out = fopen(argv[1], "wb");
    if (!out) return perror(argv[1]), 1;
    fwrite("BM", 1, 2, out);
    fwrite(header, sizeof header, 1, out);
    for (int y = SHEET_H - 1; y >= 0; y--) {
        fwrite(&s_sheet[y * SHEET_W * 3], 1, SHEET_W * 3, out);
        fwrite("\0\0\0", 1, PAD, out);
    }
    return fclose(out) ? 1 : 0;
}
