package nz.chrisbarlow.popsradio

/**
 * What the R1 does with its Channel list and its pairing answers (#208): plain Kotlin, for
 * the JVM tests. The rules are docs/client-behaviour.md's "The Channel list" and RFC 0003's
 * "Learning it was added".
 */
object ChannelPlan {
    /** How often the pairing screen asks whether an Admin has added it. */
    const val POLL_MS = 5_000L

    /** Fetch the list at least this often while running, with `If-None-Match`. */
    const val LIST_EVERY_MS = 60 * 60 * 1_000L

    /**
     * Which Channel to be on with a new list: the one it's on while it's still listed (renamed
     * or moved makes no difference), else the first. Null for an empty list: the pairing screen.
     */
    fun whereNext(list: List<Channel>, onRef: String?): String? = when {
        list.isEmpty() -> null
        onRef != null && list.any { it.ref == onRef } -> onRef
        else -> list.first().ref
    }

    /** The Channel the wheel moves to, [by] places from [onRef] in the Portal's order, wrapping round. */
    fun wheel(list: List<Channel>, onRef: String, by: Int): String = Wheel.next(list.map { it.ref }, onRef, by)

    fun nameOf(list: List<Channel>, ref: String?): String? = list.firstOrNull { it.ref == ref }?.name

    /** How long the pairing screen waits before asking again, after [answer]. */
    fun pollAfter(answer: RadioLink.Pair): Long = when (answer) {
        is RadioLink.Pair.Removed -> 0 // a new key was made: register it now
        is RadioLink.Pair.Busy -> answer.ms
        else -> POLL_MS
    }

    /** After a request that got no useful answer: 5 s, doubling to 60 s. */
    class Backoff {
        private var ms = 0L
        fun next(): Long { ms = if (ms == 0L) 5_000L else (ms * 2).coerceAtMost(60_000L); return ms }
        fun reset() { ms = 0L }
    }

    /** What a join by reference refused before the upgrade means (docs/protocol.md "Connecting"). */
    enum class Refused {
        /** 404: no such Channel, or archived. Fetch the list again. */
        FETCH_LIST,
        /** 403 Not paired: the pairing screen. */
        PAIRING,
        /** 410 Removed: a new key, then the pairing screen. */
        NEW_KEY,
        /** 423 Account closed (RFC 0008): CLOSED, and its list again after Retry-After, never sooner. */
        ACCOUNT_CLOSED,
        /** Anything else (a wrong clock, a full Channel, no answer): reconnect with backoff, signed afresh. */
        RECONNECT,
    }

    fun refused(status: Int?): Refused = when (status) {
        404 -> Refused.FETCH_LIST
        403 -> Refused.PAIRING
        410 -> Refused.NEW_KEY
        423 -> Refused.ACCOUNT_CLOSED
        else -> Refused.RECONNECT
    }

    /** What the service closing the connection means, by its reason (docs/protocol.md "Connecting"). */
    enum class Closed {
        /** `archived` or `deleted`: an Admin took the Channel away, so fetch the list again. */
        FETCH_LIST,
        /** `closed` (RFC 0008): the Account is closed. CLOSED, and its list again after a minute. */
        ACCOUNT_CLOSED,
        /** Any other reason, known or not, is a drop: reconnect with backoff. */
        RECONNECT,
    }

    fun closed(reason: String): Closed = when (reason) {
        "archived", "deleted" -> Closed.FETCH_LIST
        "closed" -> Closed.ACCOUNT_CLOSED
        else -> Closed.RECONNECT
    }

    /**
     * How long a closed Account's Radio waits before it checks again (RFC 0008): the answer's
     * `Retry-After`, in whole seconds, or a minute after a close, which carries none. Never less
     * than a minute, so a service that sent 0 can't start a loop.
     */
    fun closedWait(retryAfter: String?): Long =
        (retryAfter?.trim()?.toLongOrNull()?.let { it * 1_000 } ?: CLOSED_WAIT_MS).coerceAtLeast(CLOSED_WAIT_MS)

    const val CLOSED_WAIT_MS = 60_000L
}
