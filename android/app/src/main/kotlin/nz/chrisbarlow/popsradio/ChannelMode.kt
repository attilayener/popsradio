package nz.chrisbarlow.popsradio

import org.json.JSONObject

/**
 * The Channel's mode (#124, docs/protocol.md "Private"): **Transcribe** (the default) or
 * **Private**, kept by the service. It comes in `joined`'s `private`, and changes with
 * each `private` the service sends when a Member flips the switch. While Private, this
 * R1 doesn't send its Turns for transcription. Plain Kotlin, so the JVM tests can check
 * it; the caller gives the time. All calls come on the main thread.
 */
class ChannelMode(private val bannerMs: Long = BANNER_MS) {
    /** A `private` from the service: the mode is now [on] (true for Private), flipped by [who], [name]. */
    data class Flip(val on: Boolean, val who: Int, val name: String) {
        /** What the screen says for 5 s. */
        val line get() = if (on) "$name turned Private on" else "$name turned transcripts back on"

        companion object {
            /** The Flip in a control message, or null if it isn't a `private` with a true or false `on`. */
            fun from(m: JSONObject): Flip? {
                if (m.optString("t") != "private") return null
                val on = m.opt("on") as? Boolean ?: return null
                return Flip(on, m.optInt("who"), m.optString("name").ifEmpty { "Someone" })
            }
        }
    }

    var private = false
        private set

    private var banner: String? = null
    private var bannerAt = 0L
    /** The Turn going on (or the last one) was Private at some moment while it was held. */
    private var turnWasPrivate = false

    /** Joined (or rejoined) the Channel: its mode now, with no banner. */
    fun joined(private: Boolean) {
        set(private)
    }

    /** Someone flipped the switch: the new mode, and a banner saying who. */
    fun flipped(f: Flip, now: Long) {
        set(f.on)
        banner = f.line
        bannerAt = now
    }

    /** "Chris turned Private on" for [bannerMs] after a flip, else null. */
    fun banner(now: Long): String? = banner?.takeIf { now - bannerAt < bannerMs }

    /** Our Turn began (`floor` went out). */
    fun turnStarted() { turnWasPrivate = private }

    /** Our Turn ended: send it to /transcribe only if it was never Private while held. */
    fun mayTranscribe() = !private && !turnWasPrivate

    companion object {
        /** The mode in `joined`: Private only if `private` is true (a service from before Private sends none). */
        fun fromJoined(m: JSONObject): Boolean = m.opt("private") == true

        /** How long "Chris turned Private on" shows after a flip. */
        const val BANNER_MS = 5_000L
    }

    private fun set(on: Boolean) {
        private = on
        if (on) turnWasPrivate = true
    }
}
