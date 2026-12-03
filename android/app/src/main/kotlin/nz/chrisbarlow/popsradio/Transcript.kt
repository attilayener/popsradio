package nz.chrisbarlow.popsradio

import org.json.JSONObject

/**
 * The words of [who]'s Turn [spurt], from the service's `transcript` message (#99,
 * docs/protocol.md "Transcripts"). Every Member gets one for every Turn, their own included.
 * [name] is the Talker's name at the time and [at] when the Turn ended, in ms since 1970
 * (#120); both are null from a service that doesn't send them.
 */
data class Transcript(val who: Int, val spurt: Int, val text: String, val name: String? = null, val at: Long? = null) {
    /** The Talker's name: its own, else the name known for the sender id. */
    fun name(names: Map<Int, String>): String = name ?: names[who] ?: "Someone"

    /** What the radio screen shows: "Pop: Dinner's at six". */
    fun line(names: Map<Int, String>): String = "${name(names)}: ${text.ifEmpty { "(nothing heard)" }}"

    companion object {
        /** The Transcript in a control message, or null if it isn't a whole `transcript`. */
        fun from(m: JSONObject): Transcript? = if (m.optString("t") == "transcript") entry(m) else null

        /**
         * The Channel's recent Transcripts, oldest first, from the `transcripts` message sent
         * straight after `joined` (#120), or null if it isn't a whole one. Broken entries are skipped.
         */
        fun list(m: JSONObject): List<Transcript>? {
            if (m.optString("t") != "transcripts") return null
            val arr = m.optJSONArray("list") ?: return null // not to be read as "none", which would clear the screen
            return (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.let(::entry) }
        }

        /** One Transcript, shaped like a `transcript` without its `t`. */
        private fun entry(m: JSONObject): Transcript? {
            if (!m.has("who") || !m.has("spurt") || !m.has("text")) return null
            return Transcript(
                m.optInt("who"), m.optInt("spurt"), m.optString("text").trim(),
                // isNull, as optString gives "null" for a JSON null.
                name = if (m.isNull("name")) null else m.optString("name").ifEmpty { null },
                at = m.optLong("at", 0).takeIf { it > 0 }, // none, or not a time
            )
        }
    }
}
