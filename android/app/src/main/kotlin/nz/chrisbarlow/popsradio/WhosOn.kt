package nz.chrisbarlow.popsradio

/**
 * Who's on the Channel now (#126), for the strip's "N on" and the panel that a tap on it
 * opens. It keeps the Members from `joined` and `member`, and gives one line each: this
 * R1 marked "(you)", the Talker marked "talking". The panel closes after [openMs].
 * Plain Kotlin, so the JVM tests can check it; the caller gives the time.
 */
class WhosOn(private val openMs: Long = 5_000) {
    // By sender id, so the list holds still. Not join order: the service reuses a leaver's id.
    private val members = sortedMapOf<Int, String>()
    private var you = 0
    var talker: Int? = null
    private var openedAt: Long? = null

    val count get() = members.size

    fun joined(you: Int, members: Map<Int, String>, talking: Int?) {
        this.you = you
        this.members.clear(); this.members.putAll(members)
        talker = talking
    }

    fun member(id: Int, name: String, present: Boolean) {
        if (present) members[id] = name else members.remove(id)
    }

    /** Off the Channel: nobody is on, as far as this R1 knows. */
    fun clear() { members.clear(); you = 0; talker = null }

    fun lines(): List<String> = members.map { (id, name) ->
        name + (if (id == you) " (you)" else "") + (if (id == talker) " · talking" else "")
    }

    fun open(now: Long) { openedAt = now }

    fun close() { openedAt = null }

    fun isOpen(now: Long) = openedAt?.let { now - it < openMs } ?: false
}
