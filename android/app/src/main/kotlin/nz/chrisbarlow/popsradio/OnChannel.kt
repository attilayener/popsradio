package nz.chrisbarlow.popsradio

/**
 * Whether the R1 is on the Channel, and what the radio screen shows while it isn't, as
 * decided on #112 (docs/protocol.md "What clients show and play"; talk-radio.js does the same):
 *
 * - Off the Channel: grey CONNECTING, and silent.
 * - A press while off: amber NOT CONNECTED (the caller plays the low double buzz), for as
 *   long as the button is down.
 * - Dropping off the Channel keeps the current screen for up to [graceMs] while the R1
 *   rejoins, then CONNECTING. Only a drop from being on starts that: a rejoin that fails
 *   doesn't buy the old screen more time.
 *
 * Plain Kotlin, so the JVM tests can check it; the caller gives the time.
 */
class OnChannel(private val graceMs: Long = GRACE_MS) {
    enum class Shows {
        /** On the Channel: its own states (READY, LISTENING, …) apply. */
        CHANNEL,
        /** A short drop: leave the screen as it is. */
        KEEP,
        CONNECTING,
        NOT_CONNECTED,
        /** The Account is closed (RFC 0008): CLOSED, a press and all, until it's back on its Channel. */
        CLOSED,
    }

    var isOn = false
        private set
    private var pressedWhileOff = false
    private var graceEndsAt: Long? = null
    private var closed = false

    /** The service's `joined`: on the Channel. */
    fun joined() { isOn = true; graceEndsAt = null; pressedWhileOff = false; closed = false }

    /** Closed with `closed`, or a 423 (RFC 0008): off the Channel, with no grace, since it won't be back by itself. */
    fun accountClosed() { isOn = false; graceEndsAt = null; closed = true }

    fun dropped(now: Long) {
        if (isOn) graceEndsAt = now + graceMs
        isOn = false
    }

    /** Off to a (new) Channel: CONNECTING at once, with no grace. */
    fun restarted() { isOn = false; graceEndsAt = null; closed = false }

    /** The button went down. True if the R1 is off the Channel: buzz, and show NOT CONNECTED. */
    fun pressed(): Boolean {
        if (isOn) return false
        pressedWhileOff = true
        return true
    }

    fun released() { pressedWhileOff = false }

    /** How long until a short drop's grace runs out, or null if there's none going. */
    fun graceLeft(now: Long): Long? = graceEndsAt?.let { it - now }?.takeIf { it > 0 }

    fun shows(now: Long): Shows = when {
        isOn -> Shows.CHANNEL
        closed -> Shows.CLOSED
        pressedWhileOff -> Shows.NOT_CONNECTED
        graceLeft(now) != null -> Shows.KEEP
        else -> Shows.CONNECTING
    }

    companion object {
        /** How long a drop keeps the screen before it shows CONNECTING (#112). */
        const val GRACE_MS = 2_000L
    }
}
