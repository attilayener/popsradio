package nz.chrisbarlow.popsradio

/**
 * Silences captured audio for a moment (#46): the chirp on `granted` plays through the
 * R1's speaker while the microphone is capturing, so without this it would go out at
 * the start of the Turn. Muted Frames are still sent, as silence, so `seq` has no gap.
 * Thread-safe: the main thread mutes, the capture thread applies it.
 */
class CaptureMute {
    @Volatile private var until = 0L

    /** Mute what's captured for [ms] from [now]. */
    fun muteFor(ms: Long, now: Long) {
        until = maxOf(until, now + ms)
    }

    fun muted(now: Long) = now < until

    /** Zero [samples] in place if they were captured while muted. */
    fun apply(samples: ShortArray, now: Long) {
        if (muted(now)) samples.fill(0)
    }
}
