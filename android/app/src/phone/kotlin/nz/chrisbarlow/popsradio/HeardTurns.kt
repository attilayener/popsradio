package nz.chrisbarlow.popsradio

/**
 * Counts each heard Turn's Frames, for one log line at its `end` (#429), which CI reads to see
 * that a scripted Member's Turn arrived whole. Frames come on the client's network thread and a
 * reconnect's [stop] may come from another, so each call takes the lock.
 */
class HeardTurns {
    private class Turn(val spurt: Int, val first: Int) {
        var frames = 0
        var last = first
        val codecs = sortedSetOf<Int>()
    }

    private val turns = mutableMapOf<Int, Turn>()

    @Synchronized fun frame(h: FrameHeader) {
        val t = turns[h.sender]?.takeIf { it.spurt == h.spurt } ?: Turn(h.spurt, h.seq).also { turns[h.sender] = it }
        t.frames++
        t.last = h.seq
        t.codecs += h.codec
    }

    /** The Turn from [who] ended: its line, or null if none of its Frames came. */
    @Synchronized fun ended(who: Int): String? {
        val t = turns.remove(who) ?: return null
        return "Heard a Turn from $who, spurt ${t.spurt}: ${t.frames} Frames, seq ${t.first} to ${t.last}, codec ${t.codecs.joinToString(",")}"
    }

    /** The connection dropped: forget what was being heard. */
    @Synchronized fun stop() = turns.clear()
}
