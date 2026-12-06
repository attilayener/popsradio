/* The round screen: one colour, one big word, one line under it. Touching it anywhere is the talk
 * button. Owns every LVGL and display call. */
#ifndef UI_H
#define UI_H

#include <stdbool.h>

#include "session.h"

/* Brings up the display and touch and shows CONNECTING. on_touch runs on the LVGL task, and so
 * does on_wifi_setup, when Set up Wi-Fi is tapped in settings. */
void ui_start(void (*on_touch)(bool down), void (*on_wifi_setup)(void));

/* A session_view_cb. Safe from any task and never waits on the display: the screen follows within
 * about 20 ms. */
void ui_show(const session_view *view);

/* Safe from any task. */
void ui_set_wifi(bool up);

/* Shows SET UP WI-FI over every other screen: the access point's name and a QR code that joins it,
 * and why the last network failed when why is not empty. NULL takes it away. Safe from any task. */
void ui_set_setup(const char *ap_name, const char *why);

/* The pairing screen (RFC 0003): the Pairing code as it is shown ("K7P 2XM"), its QR code, which
 * carries qr, and "Ask an Admin to add this Radio". An empty code shows the screen while the puck
 * waits for one. code NULL takes the screen away. Safe from any task. */
void ui_show_pairing(const char *code, const char *qr);

/* The Channel the puck is on and its own name, for READY. Safe from any task. */
void ui_set_channel(const char *channel, const char *radio);

#endif
