package nz.chrisbarlow.popsradio

import org.json.JSONObject

/**
 * The Members off the service's `joined` and `member`, and the sender id in `who` (#384,
 * docs/protocol.md). Plain Kotlin, so the JVM tests can check it. Read with `opt`, never
 * `get`: this runs on the main thread, so a throw would crash the app. A `members` entry that
 * isn't `{"id":integer,"name":string}` is skipped; a message missing what it needs is null.
 */
object Members {
    fun joined(m: JSONObject): Map<Int, String> {
        val arr = m.optJSONArray("members") ?: return emptyMap()
        return (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.let(::entry) }.toMap()
    }

    /** A Member coming on the Channel or going off it: the service's `member`. */
    data class Change(val id: Int, val name: String, val present: Boolean)

    /** The `member` message, or null if it lacks an integer `id`, a string `name` or a boolean `present`. */
    fun member(m: JSONObject): Change? {
        val (id, name) = entry(m) ?: return null
        val present = m.opt("present") as? Boolean ?: return null
        return Change(id, name, present)
    }

    /** The sender id in `who` (`talking`, `denied`, `end`), or null if it isn't an integer. */
    fun who(m: JSONObject): Int? = m.opt("who") as? Int

    /** `joined`'s Talker: its sender id, or null for nobody, or for anything that isn't an integer. */
    fun talking(m: JSONObject): Int? = m.opt("talking") as? Int

    private fun entry(o: JSONObject): Pair<Int, String>? {
        val id = o.opt("id") as? Int ?: return null
        val name = o.opt("name") as? String ?: return null
        return id to name
    }
}
