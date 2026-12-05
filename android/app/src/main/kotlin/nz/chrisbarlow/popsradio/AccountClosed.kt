package nz.chrisbarlow.popsradio

/**
 * Whether the Radio's Account is closed, and when it may check again (RFC 0008, docs/protocol.md
 * "Closed Accounts", docs/client-behaviour.md "Account closed"). Every Channel list fetch goes
 * through [waitLeft], so nothing (a `channels` message, a refused join, coming back into use)
 * asks sooner than `Retry-After`: that was the once-a-second loop (#448).
 *
 * Plain Kotlin, so the JVM tests can check it; the caller gives the time.
 */
class AccountClosed {
    var isClosed = false
        private set
    private var notBefore = 0L
    private var lastPress = Long.MIN_VALUE / 2 // no press yet; halved so `now - lastPress` can't overflow

    /** Closed with `closed`, or a 423: no check before [retryMs] from [now]. Says how long that is. A later answer never shortens it. */
    fun closed(now: Long, retryMs: Long): Long {
        isClosed = true
        notBefore = maxOf(notBefore, now + retryMs)
        return notBefore - now
    }

    /** An answer that isn't 423: carry on as it says. */
    fun opened() { isClosed = false; notBefore = 0L }

    /** How long until it may ask the service again: 0 for now. */
    fun waitLeft(now: Long): Long = if (isClosed) (notBefore - now).coerceAtLeast(0) else 0L

    /**
     * A press of the talk button while closed: true if it should check now, so someone just told
     * it's open again can try at once. At most once a minute, and never before `Retry-After`.
     */
    fun pressChecks(now: Long): Boolean {
        if (!isClosed || waitLeft(now) > 0 || now - lastPress < PRESS_EVERY_MS) return false
        lastPress = now
        return true
    }

    companion object {
        /** The one steady line where the newest Transcript sits: the Portal's words to a Person with no role. */
        const val LINE = "This Account isn't open just now. Ask its Owner."
        const val PRESS_EVERY_MS = 60_000L
    }
}
