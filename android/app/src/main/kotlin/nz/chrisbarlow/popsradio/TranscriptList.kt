package nz.chrisbarlow.popsradio

/**
 * The Channel's Transcripts the radio screen scrolls back through (#116): newest first, at
 * most [MAX], like talk.html. It belongs to one Channel, and isn't kept across app restarts.
 */
class TranscriptList {
    private val list = ArrayDeque<Transcript>()
    private var on: String? = null

    /** Newest first. */
    val items: List<Transcript> get() = list.toList()

    /** The radio is on [channel] now: another Channel's Transcripts don't belong on it. */
    fun channel(channel: String) {
        if (channel != on) list.clear()
        on = channel
    }

    /** A new Transcript goes on top; the oldest falls off past [MAX]. */
    fun add(t: Transcript) {
        list.addFirst(t)
        while (list.size > MAX) list.removeLast()
    }

    companion object {
        const val MAX = 20
    }
}
