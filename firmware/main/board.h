/* The board layer: everything that differs between the puck and the radio. Kconfig's "Board"
 * picks one folder under board/ to build, and that folder defines everything here. Above it,
 * main.c, wifi.c (Wi-Fi and its setup page), session.c (Overline) and audio.c (the playout buffer and the sounds) are the
 * same on every board, and know no pins, screen or audio part. */
#ifndef BOARD_H
#define BOARD_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pairing.h"
#include "session.h"

/* "puck" or "radio", for the log. */
extern const char BOARD_NAME[];

/* The talk button is down while any of the board's talk inputs is down: the puck has two, the
 * BOOT button and its screen. The board numbers its inputs from 0 and calls on_talk(input, down)
 * on whichever task sees one change. main.c combines them. */
typedef void (*board_talk_cb)(int input, bool down);

/* Brings up the screen and its touch, and shows CONNECTING. Call once, first. on_wifi_setup runs
 * when someone asks the board for SET UP WI-FI: the puck's settings screen has a button for it. */
void board_start(board_talk_cb on_talk, void (*on_wifi_setup)(void));

/* Starts the buttons. Call once, after session_start. The puck has always set up BOOT's pin last,
 * after the audio codec's: another firmware for its board found GPIO 0 taken over by other parts. */
void board_buttons_start(void);

/* Whether the talk button is held now. Wi-Fi asks once as it starts: held then opens SET UP WI-FI. */
bool board_talk_held(void);

/* The screen. A session_view_cb, and whether Wi-Fi is up. Both are safe from any task and never
 * wait on the display. */
void board_show(const session_view *view);
void board_set_wifi(bool up);

/* SET UP WI-FI (#406): the setup access point's name, to show with a QR code that joins it, or
 * NULL when it is gone. why, when not empty, says why the last network from a phone failed
 * ("Badgersden:\nwrong password"). Safe from any task. */
void board_set_setup(const char *ap_name, const char *why);

/* The pairing screen (RFC 0003): the Pairing code as it is shown ("K7P 2XM"), its QR code, which
 * carries qr, and "Ask an Admin to add this Radio". An empty code shows the screen while the Radio
 * waits for one. code NULL takes the screen away. Safe from any task. */
void board_show_pairing(const char *code, const char *qr);

/* The Channel list (RFC 0004) and which of it the Radio is on, for the screen: the Channel's name
 * and the Radio's own. Safe from any task; the board keeps what it needs. */
void board_set_channel(const pr_channel_list *list, int on);

/* The audio parts, at 16 kHz, mono, 16 bits. Each open gives false when the board has no such
 * part or it didn't start, and audio.c leaves that half out. */
bool board_speaker_open(int volume);
bool board_mic_open(int gain_db);

/* Each blocks until the part has taken or given `bytes`, so the part's clock paces the caller. */
bool board_speaker_write(const int16_t *pcm, size_t bytes);
bool board_mic_read(int16_t *pcm, size_t bytes);

/* The speaker's volume, 0 to 100, and the microphone's gain in dB. Only after its open. */
void board_speaker_set_volume(int volume);
void board_mic_set_gain(int db);

#endif
