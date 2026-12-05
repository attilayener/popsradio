package nz.chrisbarlow.popsradio

import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

/**
 * Whether the Account's Transcripts are paused (#371, docs/protocol.md "Transcripts Paused",
 * RFC 0007): the one piece of state a Radio keeps for it, paused until [resumes] or not.
 * A `paused` message sets or clears it, a 429 `Transcripts paused` from /transcribe sets it,
 * every `joined` clears it, and it clears by itself at `resumes`. Times are by the service's
 * clock, which the caller gives. Plain Kotlin, for the JVM tests. All calls come on the main thread.
 */
class TranscriptsPaused {
    /** Paused until [resumes] (ms since 1970, the service's clock), or not paused when null. */
    data class Update(val resumes: Long?)

    private var resumes: Long? = null

    fun update(u: Update) { resumes = u.resumes }

    /** Joined (or rejoined): not paused, unless a `paused` follows. */
    fun joined() { resumes = null }

    /** Paused at [serviceNow]. Past `resumes` it has cleared, for good. */
    fun paused(serviceNow: Long): Boolean {
        val r = resumes ?: return false
        if (serviceNow < r) return true
        resumes = null
        return false
    }

    /** "Transcripts paused until 13:00", with "tomorrow" if it's the next day in [zone]; null when not paused. */
    fun line(serviceNow: Long, zone: ZoneId = ZoneId.systemDefault()): String? {
        if (!paused(serviceNow)) return null
        val at = Instant.ofEpochMilli(resumes ?: return null).atZone(zone)
        val today = Instant.ofEpochMilli(serviceNow).atZone(zone).toLocalDate()
        val day = if (at.toLocalDate().isAfter(today)) " tomorrow" else ""
        return "Transcripts paused until ${SaidAt.clock(at)}$day"
    }

    companion object {
        /** The Update in a control message, or null if it isn't a `paused` with a true or false `on` (and `resumes` when true). */
        fun message(m: JSONObject): Update? {
            if (m.optString("t") != "paused") return null
            return when (m.opt("on")) {
                false -> Update(null)
                true -> (m.opt("resumes") as? Number)?.let { Update(it.toLong()) }
                else -> null
            }
        }

        /** The `resumes` of a /transcribe answer that's a 429 `Transcripts paused`, else null. */
        fun refused(status: Int, body: String?): Long? {
            if (status != 429) return null
            val j = body?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
            if (j.optString("error") != "Transcripts paused") return null
            return (j.opt("resumes") as? Number)?.toLong()
        }
    }
}
