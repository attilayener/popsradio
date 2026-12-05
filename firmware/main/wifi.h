/* Wi-Fi: joins the saved network, and when there is none, or it has been gone for WIFI_GIVE_UP_MS,
 * opens the puck's own access point with a page where a phone gives it a network (#406). Tells the
 * screen with ui_set_wifi and ui_set_setup. */
#ifndef WIFI_H
#define WIFI_H

/* Starts Wi-Fi and the setup page. Call once, after nvs_flash_init and ui_start. */
void wifi_start(void);

/* Waits until the puck first has an IP address. */
void wifi_wait_up(void);

#endif
