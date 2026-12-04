package nz.chrisbarlow.popsradio

/**
 * The WebSocket subprotocol that agrees the connection's Overline version
 * (docs/protocol.md, "Subprotocol"; RFC 0001). The R1 offers `overline.v1`.
 *
 * OkHttp doesn't check the 101's `Sec-WebSocket-Protocol` against what was offered
 * (protocol.md, "Implementation Notes"), so the R1 checks it itself with [check], and
 * checks `joined`'s `v` with [checkJoined]. Plain Kotlin, for the JVM tests.
 */
object Subprotocol {
    /** The version this app speaks. */
    const val VERSION = FrameHeader.VERSION

    /** What the R1 sends in `Sec-WebSocket-Protocol`. */
    const val OFFER = "overline.v$VERSION"

    const val HEADER = "Sec-WebSocket-Protocol"

    /** WebSocket close code for a protocol error, used when `joined`'s `v` disagrees. */
    const val PROTOCOL_ERROR = 1002

    sealed interface Answer {
        /** The connection's version is [version]. [subprotocol] is what the 101 carried, or null if nothing. */
        data class Agreed(val version: Int, val subprotocol: String?) : Answer
        /** The service answered something we didn't offer: fail the connection (RFC 6455 Section 4.1). */
        data class Fail(val why: String) : Answer
    }

    /**
     * The 101's `Sec-WebSocket-Protocol` [answer]. A subprotocol we didn't offer fails
     * the connection. No answer isn't a failure under RFC 6455, so `joined`'s `v` then
     * says the version, and it must be the one we offered.
     */
    fun check(answer: String?): Answer = when (answer) {
        null -> Answer.Agreed(VERSION, null)
        OFFER -> Answer.Agreed(VERSION, OFFER)
        else -> Answer.Fail("the service answered subprotocol \"$answer\", but we offered $OFFER")
    }

    /** Why `joined`'s [v] disagrees with what [agreed] said, or null if it matches. */
    fun checkJoined(agreed: Answer, v: Int?): String? {
        val a = agreed as? Answer.Agreed ?: return "joined on a failed connection"
        val said = if (a.subprotocol != null) "the subprotocol agreed ${a.version}" else "we offered only $OFFER"
        return when {
            v == null -> "joined has no v, but $said"
            v != a.version -> "joined v $v, but $said"
            else -> null
        }
    }
}
