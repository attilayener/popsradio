/* The puck's screen in a window on this computer: the real main/board/puck/ui.c and the real
 * LVGL, drawn by LVGL's SDL driver in place of the AMOLED. The mouse is the finger, and keys play
 * the Channel.
 * `make live`, or `build/live "c t s"` to play keys a second apart and quit after the last. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <SDL2/SDL.h>
#include "bsp/esp-bsp.h"

#include "audio.h"
#include "ui.h"

enum { W = BSP_LCD_H_RES, H = BSP_LCD_V_RES, RIM = 100 };
#define REQUEST_MS 300 /* how long "..." shows before the Floor is ours */

static const char *KEYS = "space  BOOT, the other talk button (hold it)\n"
                          "c  join or drop the Channel\n"
                          "t  another Member's Turn comes in, or ends\n"
                          "p  Private on or off\n"
                          "a  the Account closes, or opens again\n"
                          "w  Wi-Fi up or down\n"
                          "u  USB power in or out (the screen dims on battery)\n"
                          "o  a short press of the upper button: settings open or close\n"
                          "s  save the window to build/live-N.bmp\n";

/* ---- the board, as far as ui.c knows */

static lv_display_t *s_display;
static lv_obj_t *s_shade; /* over the screen, as dark as the panel is dim */
static int s_brightness = 100;

lv_display_t *bsp_display_start(void) {
    lv_display_t *display = s_display = lv_sdl_window_create(W, H);
    lv_sdl_window_set_title(display, "Pop's Radio puck");
    lv_sdl_mouse_create();

    /* The round glass: a black ring wide enough to cover the corners of the square window. Neither
     * it nor the shade takes touches, so a press goes through to ui.c as it would on the glass. */
    lv_obj_t *ring = lv_obj_create(lv_layer_top());
    lv_obj_remove_style_all(ring);
    lv_obj_set_size(ring, W + 2 * RIM, H + 2 * RIM);
    lv_obj_center(ring);
    lv_obj_set_style_radius(ring, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(ring, RIM, 0);
    lv_obj_set_style_border_color(ring, lv_color_black(), 0);
    lv_obj_set_style_border_opa(ring, LV_OPA_COVER, 0);
    lv_obj_remove_flag(ring, LV_OBJ_FLAG_CLICKABLE);

    s_shade = lv_obj_create(lv_layer_top());
    lv_obj_remove_style_all(s_shade);
    lv_obj_set_size(s_shade, W, H);
    lv_obj_set_style_bg_color(s_shade, lv_color_black(), 0);
    lv_obj_set_style_bg_opa(s_shade, LV_OPA_TRANSP, 0);
    lv_obj_remove_flag(s_shade, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_move_background(s_shade); /* under the ring */
    return display;
}
esp_err_t bsp_i2c_init(void) { return ESP_OK; }
void *bsp_i2c_get_handle(void) { return NULL; }
bool bsp_display_lock(int timeout_ms) { return true; }
void bsp_display_unlock(void) {}
int bsp_display_brightness_get(void) { return s_brightness; }
esp_err_t bsp_display_brightness_set(int percent) {
    s_brightness = percent;
    lv_obj_set_style_bg_opa(s_shade, (lv_opa_t)(255 * (100 - percent) / 100), 0);
    return ESP_OK;
}

/* The power chip says USB power is there while s_usb is. */
static bool s_usb = true;
static bool s_upper; /* the upper button's short press, until the puck reads it */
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
int audio_level(void) { return rand() % 26000; } /* a voice for the meter */

/* ---- the Channel, as far as the screen can tell. A stand-in for session.c: just enough to walk
 * every screen by hand. */

static struct {
    bool joined, dropped, other_talking, private_on, wifi_up, closed;
    bool finger, boot;   /* the talk button is down while either is, as main.c has it */
    bool held, our_turn; /* our_turn: the press began on READY, so it asks for the Floor */
    uint32_t pressed_at;
} s = {.wifi_up = true};

static void talk_button(void) {
    bool down = s.finger || s.boot;
    if (down == s.held) return;
    s.held = down;
    s.our_turn = down && s.joined && !s.other_talking;
    s.pressed_at = lv_tick_get();
}

static void on_touch(bool down) {
    s.finger = down;
    talk_button();
}

static session_view view_now(void) {
    session_view view = {.held = s.held, .private_on = s.joined && s.private_on, .closed = s.closed};
    if (!s.joined) {
        view.state = PR_NO_LINK;
        if (s.dropped) strlcpy(view.detail, "connection lost", sizeof view.detail);
    } else if (s.other_talking) {
        view.state = s.held ? PR_WAIT : PR_LISTENING;
        strlcpy(view.talker, "Chris", sizeof view.talker);
    } else if (s.our_turn) {
        view.state = lv_tick_elaps(s.pressed_at) < REQUEST_MS ? PR_REQUESTING : PR_TALKING;
    } else {
        view.state = PR_READY;
    }
    if (view.private_on) strlcpy(view.detail, "Private", sizeof view.detail);
    return view;
}

/* Hands ui.c the view whenever it changes, as session.c's view callback does. */
static void follow(lv_timer_t *timer) {
    static session_view shown = {.state = -1};
    session_view view = view_now();
    if (!memcmp(&view, &shown, sizeof view)) return;
    shown = view;
    ui_show(&view);
}

/* Saves what the glass shows: LVGL draws the screen again into memory, and this cuts it to the circle
 * and dims it as the panel is. (The window's own pixels can't be read back reliably once shown.) */
static void save(void) {
    static int n;
    lv_draw_buf_t *buf = lv_snapshot_take(lv_screen_active(), LV_COLOR_FORMAT_XRGB8888);
    SDL_Surface *shot = SDL_CreateRGBSurfaceWithFormat(0, W, H, 32, SDL_PIXELFORMAT_ARGB8888);
    for (int y = 0; y < H; y++) {
        uint8_t *from = buf->data + y * buf->header.stride, *to = (uint8_t *)shot->pixels + y * shot->pitch;
        for (int x = 0; x < W; x++, from += 4, to += 4) {
            int dx = 2 * x + 1 - W, dy = 2 * y + 1 - H;
            bool glass = dx * dx + dy * dy <= W * W;
            for (int c = 0; c < 3; c++) to[c] = glass ? from[c] * s_brightness / 100 : 0;
            to[3] = 0xFF;
        }
    }
    lv_draw_buf_destroy(buf);
    char path[32];
    snprintf(path, sizeof path, "build/live-%d.bmp", ++n);
    printf(SDL_SaveBMP(shot, path) ? "could not save %s\n" : "saved %s\n", path);
    SDL_FreeSurface(shot);
}

static void key(char k) {
    switch (k) {
    case ' ': s.boot = !s.boot, talk_button(); break;
    case 'c': s.dropped = s.joined, s.joined = !s.joined, s.other_talking = false; break;
    case 't': s.other_talking = s.joined && !s.other_talking && !s.our_turn; break;
    case 'p': s.private_on = !s.private_on; break;
    case 'a': s.closed = !s.closed, s.joined = s.joined && !s.closed, s.other_talking = s.other_talking && !s.closed; break;
    case 'w': ui_set_wifi(s.wifi_up = !s.wifi_up); break;
    case 'u': s_usb = !s_usb; break;
    case 'o': s_upper = true; break;
    case 's': save(); return;
    default: return;
    }
    printf("joined %d  other Turn %d  Private %d  closed %d  Wi-Fi %d  USB %d  held %d\n", s.joined, s.other_talking,
           s.private_on, s.closed, s.wifi_up, s_usb, s.held);
}

/* Space is held like BOOT; every other key acts once as it goes down. */
static int on_key(void *unused, SDL_Event *event) {
    bool down = event->type == SDL_KEYDOWN;
    if ((!down && event->type != SDL_KEYUP) || event->key.repeat) return 0;
    SDL_Keycode code = event->key.keysym.sym;
    if (code == SDLK_SPACE ? down != s.boot : down && code < 128) key((char)code);
    return 0;
}

/* Plays the script a key a second, then quits. */
static const char *s_script;
static void play(lv_timer_t *timer) {
    if (!*s_script) exit(0);
    key(*s_script++);
}

int main(int argc, char **argv) {
    setvbuf(stdout, NULL, _IOLBF, 0);
    fputs(KEYS, stdout);
    lv_init();
    ui_start(on_touch, NULL);
    ui_set_wifi(s.wifi_up);
    SDL_AddEventWatch(on_key, NULL);
    lv_timer_create(follow, 20, NULL);
    if (argc > 1) s_script = argv[1], lv_timer_create(play, 1000, NULL);
    for (;;) {
        uint32_t idle = lv_timer_handler();
        SDL_Delay(idle < 5 ? idle : 5);
    }
}
