/* The radio's 2.4 inch screen, 320 x 240, in black and white (docs/Pop's Radio as a Platform.md,
 * "What the screen shows"): the mode row when more than one mode is on, the state word with one
 * line under it, and the Channel list with the current Channel highlighted. Owns every LVGL call;
 * the panel and its backlight are lcd.h. */
#ifndef UI_H
#define UI_H

#include <stdbool.h>

#include "session.h"

#define UI_MAX_MODES 4
#define UI_MAX_CHANNELS 16
#define UI_NAME_LEN 32

/* Brings up the panel and shows CONNECTING. Call once, first. */
void ui_start(void);

/* A session_view_cb. Safe from any task and never waits on the display: the screen follows within
 * about 20 ms. */
void ui_show(const session_view *view);

/* Each is safe from any task. */
void ui_set_wifi(bool up);

/* The Account is closed (docs/client-behaviour.md, "Account closed"): CLOSED in place of
 * CONNECTING, with the Portal's line under it. */
void ui_set_closed(bool closed);

/* The modes switched on, in the row's order, and the one highlighted. With only one, there's no
 * row: the brief's "With Talk only, there is no row at all". */
void ui_set_modes(const char *const *labels, int count, int current);

/* The Channel list, by name, and the one the Select knob is on. */
void ui_set_channels(const char *const *names, int count, int current);

#endif
