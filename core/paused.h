/* One Radio's "Transcripts paused" state (Overline RFC 0007, docs/protocol.md). The Account
 * resumes at a time in milliseconds since 1970-01-01T00:00:00Z; the caller passes a clock in the
 * same scale. Nothing here keeps audio or a Transcript. */
#ifndef PR_PAUSED_H
#define PR_PAUSED_H

#include <stdbool.h>
#include <stdint.h>

typedef struct {
    bool on;
    int64_t resumes_ms;
} pr_paused;

void pr_paused_init(pr_paused *p);

/* on: true sets the pause until resumes_ms, false clears it. */
void pr_paused_set(pr_paused *p, bool on, int64_t resumes_ms);

/* True while paused; at or after resumes_ms the state clears itself. */
bool pr_paused_active(pr_paused *p, int64_t now_ms);

/* A /transcribe 429 "Transcripts paused" sets the same state. False when the status is not that
 * refusal or it carries no usable time. A refused Turn is never retried: that is the caller's job. */
bool pr_paused_on_429(pr_paused *p, int status, int64_t resumes_ms);

#endif
