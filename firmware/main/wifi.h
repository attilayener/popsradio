/* Wi-Fi: joins the saved network, and when there is none, or it has been gone for WIFI_GIVE_UP_MS,
 * opens the Radio's own access point with a page where a phone gives it a network (#406). Tells the
 * board with board_set_wifi and board_set_setup. */
#ifndef WIFI_H
#define WIFI_H

/* Starts Wi-Fi and the setup page. Call once, after nvs_flash_init and board_start. */
void wifi_start(void);

/* Opens SET UP WI-FI now, whatever the network is doing. Safe from any task. */
void wifi_setup_now(void);

/* Waits until the Radio first has an IP address. */
void wifi_wait_up(void);

#endif
