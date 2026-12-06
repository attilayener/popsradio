package nz.chrisbarlow.popsradio

/**
 * The phone's closed Account (RFC 0008, docs/client-behaviour.md "Account closed", #465), as
 * the R1 has it (#448), on the shared [AccountClosed]:
 * - every Channel list fetch asks [fetchWait] first, so nothing (the screen coming back, a
 *   `channels` message, a refused join) asks sooner than `Retry-After`;
 * - a press of the talk button checks again at most once a minute ([pressChecks]);
 * - the steady [line] goes where the newest Transcript sits.
 *
 * Plain Kotlin, so the JVM tests can check it; the caller gives the time.
 */
class WhileClosed {
    private val gate = AccountClosed()

    val isClosed get() = gate.isClosed

    /** Closed with `closed`, or a 423 on the join or a Transcript. Says how long until it may check again. */
    fun closed(now: Long, retryMs: Long): Long = gate.closed(now, retryMs)

    /**
     * A Channel list answer. A 423 closes it, and says how long until the next fetch; any
     * other answer that says where to be (the list, or the pairing screen after erasure)
     * opens it again. Null: carry on as the answer says.
     */
    fun listed(now: Long, got: RadioLink.Listed): Long? = when (got) {
        is RadioLink.Listed.Closed -> gate.closed(now, got.ms)
        is RadioLink.Listed.Got, RadioLink.Listed.Pairing, RadioLink.Listed.Removed, is RadioLink.Listed.Empty -> { gate.opened(); null }
        is RadioLink.Listed.Busy, is RadioLink.Listed.Problem -> null
    }

    /** Another Channel service: its Accounts are its own. */
    fun forget() = gate.opened()

    /** How long until it may fetch the Channel list: 0 for now. */
    fun fetchWait(now: Long): Long = gate.waitLeft(now)

    /** After a fetch that got no answer: the backoff, but while closed never sooner than a closed Account's wait. */
    fun afterProblem(backoffMs: Long): Long = if (isClosed) maxOf(backoffMs, ChannelPlan.CLOSED_WAIT_MS) else backoffMs

    /** A press of the talk button: true if it should fetch the list now. */
    fun pressChecks(now: Long): Boolean = gate.pressChecks(now)

    /** The steady line where the newest Transcript sits: closed, the Portal's words; else [paused], or none. */
    fun line(paused: String?): String? = if (isClosed) AccountClosed.LINE else paused
}
