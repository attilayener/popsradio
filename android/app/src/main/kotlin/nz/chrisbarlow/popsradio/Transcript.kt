package nz.chrisbarlow.popsradio

import org.json.JSONObject

/**
 * The words of [who]'s Turn [spurt], from the service's `transcript` message (#99,
 * docs/protocol.md "Transcripts"). Every Member gets one for every Turn, their own included.
 */
data class Transcript(val who: Int, val spurt: Int, val text: String) {
    /** The Talker's name, from the names known for each sender id. */
    fun name(names: Map<Int, String>): String = names[who] ?: "Someone"

    /** What the radio screen shows: "Pop: Dinner's at six". */
    fun line(names: Map<Int, String>): String = "${name(names)}: ${text.ifEmpty { "(nothing heard)" }}"

    companion object {
        /** The Transcript in a control message, or null if it isn't a whole `transcript`. */
        fun from(m: JSONObject): Transcript? {
            if (m.optString("t") != "transcript") return null
            if (!m.has("who") || !m.has("spurt") || !m.has("text")) return null
            return Transcript(m.optInt("who"), m.optInt("spurt"), m.optString("text").trim())
        }
    }
}
