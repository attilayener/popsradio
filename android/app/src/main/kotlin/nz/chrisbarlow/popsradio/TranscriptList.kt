package nz.chrisbarlow.popsradio

/**
 * The Channel's Transcripts the radio screen scrolls back through (#116): newest first, at
 * most [MAX], like talk.html. It belongs to one Channel, and isn't kept across app restarts.
 */
class TranscriptList {
    private val list = ArrayDeque<Transcript>()
    private var belongsTo: String? = null

    /** Newest first. */
    val items: List<Transcript> get() = list.toList()

    /**
     * The radio is on [channel] now: another Channel's Transcripts don't belong on it.
     * Says whether that was a change of Channel, and so cleared the list.
     */
    fun channel(channel: String): Boolean {
        val changed = channel != belongsTo
        if (changed) list.clear()
        belongsTo = channel
        return changed
    }

    /** A new Transcript goes on top; the oldest falls off past [MAX]. */
    fun add(t: Transcript) {
        list.addFirst(t)
        while (list.size > MAX) list.removeLast()
    }

    /**
     * The Channel's recent Transcripts, [oldestFirst], as the service sends them on each join
     * (#120). They replace the list, so a rejoin after a drop shows no Transcript twice.
     */
    fun replace(oldestFirst: List<Transcript>) {
        list.clear()
        oldestFirst.forEach(::add)
    }

    companion object {
        const val MAX = 20
    }
}
