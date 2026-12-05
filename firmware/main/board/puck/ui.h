/* The round screen: one colour, one big word, one line under it. Touching it anywhere is the talk
 * button. Owns every LVGL and display call. */
#ifndef UI_H
#define UI_H

#include <stdbool.h>

#include "session.h"

/* Brings up the display and touch and shows CONNECTING. on_touch runs on the LVGL task. */
void ui_start(void (*on_touch)(bool down));

/* A session_view_cb. Safe from any task and never waits on the display: the screen follows within
 * about 20 ms. */
void ui_show(const session_view *view);

/* Safe from any task. */
void ui_set_wifi(bool up);

/* Shows SET UP WI-FI over every other screen: the access point's name and a QR code that joins it.
 * NULL takes it away. Safe from any task. */
void ui_set_setup(const char *ap_name);

#endif
