/* One Radio's connection to one Channel, protocol v0.1 (docs/protocol.md). No audio hardware here:
 * capture (audio.c) hands Frames in through session_send_pcm, and the session hands heard Frames
 * and sounds to audio.h. */
#ifndef SESSION_H
#define SESSION_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "ptt.h"

/* Sets the session up, joined to nothing. Call once, after Wi-Fi is up. */
void session_start(void);

/* Joins a Channel and stays on it, reconnecting, until the next join or a leave. With a ref, by
 * reference (RFC 0004), signed with this Radio's key, as the Member name the service has for it;
 * channel and name are for the log and the Transcripts. With ref NULL, by name, as an unpaired
 * Radio does: the development fallback. Safe from any task. */
void session_join(const char *ref, const char *channel, const char *name);

/* Leaves the Channel, if on one, and stops reconnecting. Safe from any task. */
void session_leave(void);

/* The Radio's Channel list answered 423 (docs/protocol.md, "Closed Accounts"): show CLOSED, and
 * join nothing until the next session_join. retry_ms is from its Retry-After (core/closed.h).
 * session_opened: it answered something else since. Both safe from any task. */
void session_closed(uint32_t retry_ms);
void session_opened(void);

/* The talk button changed. Safe from any task. */
void session_button(bool down);

/* One Frame of captured audio: n must be 320 (16 kHz mono, 20 ms). Safe from any task; never
 * blocks. Dropped unless the button is held and the Floor is asked for or ours. */
void session_send_pcm(const int16_t *samples, size_t n);

/* What a screen needs to show. Called on the session task each time any of it changes, and once
 * at start. Set it before session_start. */
typedef struct {
    pr_state state;
    bool held;
    bool private_on; /* the Channel is Private */
    bool transcripts_paused; /* the Account's Transcripts are paused */
    int64_t resumes_ms; /* when they resume, in the service's clock; 0 when not paused */
    bool closed;     /* the Account is closed (docs/client-behaviour.md, "Account closed") */
    char talker[48]; /* the Talker's name while someone else has the Floor, else empty */
    char detail[48]; /* while PR_NO_LINK: why */
} session_view;
typedef void (*session_view_cb)(const session_view *view);
void session_set_view_cb(session_view_cb cb);

#endif
