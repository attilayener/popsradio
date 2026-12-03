package nz.chrisbarlow.popsradio

/**
 * What the radio screen shows while the R1 isn't joined to the Channel, as decided on #112
 * (docs/protocol.md "What clients show and play"; talk-radio.js does the same):
 *
 * - Not joined: grey CONNECTING, and silent.
 * - A press with no connection: amber NOT CONNECTED (the caller plays the low double buzz),
 *   for as long as the button is down.
 * - A drop from the Channel keeps the current screen for up to [graceMs] while the R1
 *   rejoins, then CONNECTING. Only a drop from being joined starts that: a rejoin that
 *   fails doesn't buy the old screen more time.
 *
 * Plain Kotlin, so the JVM tests can check it; the caller gives the time.
 */
class Link(private val graceMs: Long = GRACE_MS) {
    enum class Shows {
        /** Joined: the Channel's own states (READY, LISTENING, …) apply. */
        CHANNEL,
        /** A short drop: leave the screen as it is. */
        KEEP,
        CONNECTING,
        NOT_CONNECTED,
    }

    var isJoined = false
        private set
    private var pressedOff = false // the button went down with no connection
    /** When a short drop's grace runs out, or null if there's none going. */
    var graceEndsAt: Long? = null
        private set

    fun joined() { isJoined = true; graceEndsAt = null; pressedOff = false }

    fun dropped(now: Long) {
        if (isJoined) graceEndsAt = now + graceMs
        isJoined = false
    }

    /** Off to a (new) Channel: CONNECTING at once, with no grace. */
    fun restarted() { isJoined = false; graceEndsAt = null }

    /** The button went down. True if there's no connection: buzz, and show NOT CONNECTED. */
    fun pressed(): Boolean {
        if (isJoined) return false
        pressedOff = true
        return true
    }

    fun released() { pressedOff = false }

    fun shows(now: Long): Shows = when {
        isJoined -> Shows.CHANNEL
        pressedOff -> Shows.NOT_CONNECTED
        graceEndsAt?.let { now < it } == true -> Shows.KEEP
        else -> Shows.CONNECTING
    }

    companion object {
        /** How long a drop keeps the screen before it shows CONNECTING (#112). */
        const val GRACE_MS = 2_000L
    }
}
