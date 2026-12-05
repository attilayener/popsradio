package nz.chrisbarlow.popsradio

/**
 * A talk button that can't be held (#430): the notification's Talk and a headset's button. One
 * press talks, the next ends the Turn, and a Turn left talking ends at 60 s, the longest Turn,
 * as the service ends it everywhere. Times are the caller's clock, in ms.
 */
class TalkToggle(private val maxMs: Long = MAX_TURN_MS) {
    enum class Do { DOWN, UP }

    /** Talking, or asking to, since a press. */
    var down = false
        private set
    private var since = 0L

    /** A press: the talk button goes down, or comes up if it was down. */
    fun press(now: Long): Do {
        if (down) { down = false; return Do.UP }
        down = true
        since = now
        return Do.DOWN
    }

    /** How long until the 60 s limit, while down; null while up. */
    fun left(now: Long): Long? = if (down) (since + maxMs - now).coerceAtLeast(0) else null

    /** [Do.UP] once the Turn has run 60 s, else null. */
    fun tick(now: Long): Do? = if (down && now - since >= maxMs) { down = false; Do.UP } else null

    /** The Turn ended some other way (the service's `end`, or the screen's button). Says whether it was down. */
    fun ended(): Boolean = down.also { down = false }

    companion object {
        /** The longest Turn (docs/protocol.md): [Playout.MAX_FRAMES] Frames of 20 ms. */
        const val MAX_TURN_MS = Playout.MAX_FRAMES * FrameHeader.FRAME_MS
    }
}
